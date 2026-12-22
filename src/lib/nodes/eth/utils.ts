import Web3Eth from 'web3-eth'
import type { TransactionReceipt } from 'web3-types'
import { CryptosInfo, CryptoSymbol, TransactionStatus } from '@/lib/constants'
import { EthTransaction, Erc20Transaction } from '@/lib/nodes/types/transaction'
import * as ethUtils from '@/lib/eth-utils'
import Erc20 from '@/store/modules/erc20/erc20.abi.json'
import { AbiDecoder } from '@/lib/abi/abi-decoder'
import { isStringEqualCI } from '@/lib/textHelpers'

const abiDecoder = new AbiDecoder(Erc20 as any)

/** keccak256("Transfer(address,address,uint256)") */
const ERC20_TRANSFER_EVENT_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

type Params = {
  transaction: Awaited<ReturnType<Web3Eth['getTransaction']>>
  receipt?: TransactionReceipt
}

function isMinedBlockNumber(blockNumber: unknown): boolean {
  return blockNumber !== undefined && blockNumber !== null
}

type ReceiptOutcome = 'success' | 'reverted' | 'unknown'

/**
 * Only an explicit status counts. A receipt without one, or with a value that is not defined by
 * EIP-658, says nothing about the outcome.
 */
function getReceiptOutcome(receipt: TransactionReceipt): ReceiptOutcome {
  const status = receipt.status as unknown

  if (typeof status === 'boolean') return status ? 'success' : 'reverted'
  if (typeof status !== 'bigint' && typeof status !== 'number' && typeof status !== 'string') {
    return 'unknown'
  }
  if (status === '') return 'unknown'

  const value = Number(status)
  if (value === 1) return 'success'

  return value === 0 ? 'reverted' : 'unknown'
}

const HEX_32_BYTE_PATTERN = /^0x[0-9a-fA-F]{64}$/
const INDEXED_ADDRESS_TOPIC_PATTERN = /^0x0{24}[0-9a-fA-F]{40}$/

/**
 * Returns the receipt only if it belongs to this very transaction in this very block. The two come
 * from separate requests, so a faulty node or a chain reorganization can make them disagree.
 */
function getMatchingReceipt({ transaction, receipt }: Params): TransactionReceipt | undefined {
  if (!receipt) return undefined

  const isSameHash = (a: unknown, b: unknown) =>
    typeof a === 'string' &&
    typeof b === 'string' &&
    HEX_32_BYTE_PATTERN.test(a) &&
    HEX_32_BYTE_PATTERN.test(b) &&
    isStringEqualCI(a, b)

  return isSameHash(receipt.transactionHash, transaction.hash) &&
    isSameHash(receipt.blockHash, transaction.blockHash)
    ? receipt
    : undefined
}

function computeConfirmations(
  receipt?: TransactionReceipt,
  currentBlockNumber?: number | bigint
): number {
  if (!receipt || !isMinedBlockNumber(receipt.blockNumber)) {
    return 0
  }

  if (currentBlockNumber !== undefined && currentBlockNumber !== null) {
    return Math.max(1, Number(currentBlockNumber) - Number(receipt.blockNumber) + 1)
  }

  return 1
}

function extractIndexedAddress(topic: unknown): string {
  if (typeof topic !== 'string' || !INDEXED_ADDRESS_TOPIC_PATTERN.test(topic)) {
    return ''
  }

  return `0x${topic.slice(-40)}`
}

function hasMatchingTransferLog(
  receipt: TransactionReceipt | undefined,
  contractId: string,
  expectedFrom: string,
  expectedTo: string,
  expectedRawValue: string
): boolean {
  if (!receipt || !Array.isArray(receipt.logs) || !expectedTo || !expectedRawValue) {
    return false
  }

  let expectedBigIntValue: bigint
  try {
    expectedBigIntValue = BigInt(expectedRawValue)
  } catch {
    return false
  }

  return receipt.logs.some((log) => {
    if (!log || typeof log !== 'object') return false
    if ((log as { removed?: boolean }).removed === true) return false
    if (typeof log.address !== 'string' || !isStringEqualCI(log.address, contractId)) return false
    if (!Array.isArray(log.topics) || log.topics.length !== 3) return false
    if (
      typeof log.topics[0] !== 'string' ||
      !isStringEqualCI(log.topics[0], ERC20_TRANSFER_EVENT_TOPIC)
    ) {
      return false
    }

    const logFrom = extractIndexedAddress(log.topics[1])
    const logTo = extractIndexedAddress(log.topics[2])
    if (!isStringEqualCI(logFrom, expectedFrom) || !isStringEqualCI(logTo, expectedTo)) {
      return false
    }

    if (typeof log.data !== 'string' || !HEX_32_BYTE_PATTERN.test(log.data)) {
      return false
    }

    try {
      return BigInt(log.data) === expectedBigIntValue
    } catch {
      return false
    }
  })
}

/**
 * Normalize ETH transaction
 * @param params ETH transaction
 * @param address Owner's ETH address
 * @param blockTimestamp Block timestamp in seconds. Omitted if the transaction is not included in a block yet
 * @param currentBlockNumber Latest chain block number for confirmation count calculation
 */
export function normalizeEthTransaction(
  { transaction, receipt: receivedReceipt }: Params,
  address: string,
  blockTimestamp?: number | bigint,
  currentBlockNumber?: number | bigint
): EthTransaction {
  const receipt = getMatchingReceipt({ transaction, receipt: receivedReceipt })
  const gasPrice = 'gasPrice' in transaction ? transaction.gasPrice : '0'
  const gasForFee = receipt?.gasUsed || transaction.gas
  const fee = ethUtils.calculateFee(gasForFee.toString(), gasPrice.toString())
  const amount = 'value' in transaction ? transaction.value : '0'
  const direction = transaction.from.toLowerCase() === address.toLowerCase() ? 'from' : 'to'
  const isMined = isMinedBlockNumber(transaction.blockNumber)
  const confirmations = computeConfirmations(receipt, currentBlockNumber)

  let status: (typeof TransactionStatus)[keyof typeof TransactionStatus] =
    TransactionStatus.REGISTERED
  if (isMined && receipt) {
    const outcome = getReceiptOutcome(receipt)

    if (outcome === 'success') {
      status = TransactionStatus.CONFIRMED
    } else if (outcome === 'reverted') {
      status = TransactionStatus.REJECTED
    }
  }

  return {
    id: transaction.hash,
    hash: transaction.hash,
    fee: Number(fee),
    status,
    time: blockTimestamp ? Number(blockTimestamp) : undefined,
    timestamp: blockTimestamp ? Number(blockTimestamp) * 1000 : undefined,
    blockNumber: isMined ? Number(transaction.blockNumber) : undefined,
    direction,
    senderId: transaction.from,
    recipientId: transaction.to!,
    amount: Number(ethUtils.toEther(amount)),
    confirmations
  }
}

/**
 * Normalize ERC20 transaction
 * @param crypto Crypto symbol
 * @param params ERC20 transaction and receipt
 * @param address Owner's ETH address
 * @param blockTimestamp Block timestamp in seconds. Omitted if the transaction is not included in a block yet
 * @param currentBlockNumber Latest chain block number for confirmation count calculation
 */
export function normalizeErc20Transaction(
  crypto: CryptoSymbol,
  { transaction, receipt: receivedReceipt }: Params,
  address: string,
  blockTimestamp?: number | bigint,
  currentBlockNumber?: number | bigint
): Erc20Transaction {
  const receipt = getMatchingReceipt({ transaction, receipt: receivedReceipt })
  const gasPrice = 'gasPrice' in transaction ? transaction.gasPrice : 0
  const effectiveGasPrice = 'effectiveGasPrice' in transaction ? transaction.effectiveGasPrice : 0
  const gasUsed = receipt && 'gasUsed' in receipt ? receipt.gasUsed : 0

  const fee = ethUtils.calculateFee(gasUsed.toString(), gasPrice.toString())
  const direction = transaction.from.toLowerCase() === address.toLowerCase() ? 'from' : 'to'
  const isMined = isMinedBlockNumber(transaction.blockNumber)
  const confirmations = computeConfirmations(receipt, currentBlockNumber)

  const cryptoInfo = CryptosInfo[crypto] as { contractId?: string; decimals: number } | undefined
  const expectedContractId = cryptoInfo?.contractId
  const isContractMatched = Boolean(
    expectedContractId && transaction.to && isStringEqualCI(transaction.to, expectedContractId)
  )

  let recipientId = ''
  let amount = '0'
  let rawValue = ''

  if (isContractMatched) {
    let decoded
    try {
      decoded = abiDecoder.decodeMethod(transaction.input)
    } catch {
      decoded = undefined
    }
    if (decoded?.name === 'transfer') {
      decoded.params.forEach((x) => {
        if (x.name === '_to') recipientId = x.value as string
        if (x.name === '_value') {
          rawValue = String(x.value)
          amount = ethUtils.toFraction(rawValue, CryptosInfo[crypto].decimals)
        }
      })
    }
  }

  let status: (typeof TransactionStatus)[keyof typeof TransactionStatus] =
    TransactionStatus.REGISTERED

  if (!isContractMatched) {
    status = TransactionStatus.REJECTED
    recipientId = ''
    amount = '0'
  } else if (isMined && receipt) {
    const outcome = getReceiptOutcome(receipt)

    if (outcome === 'reverted') {
      status = TransactionStatus.REJECTED
    } else if (outcome === 'success') {
      status = hasMatchingTransferLog(
        receipt,
        expectedContractId!,
        transaction.from,
        recipientId,
        rawValue
      )
        ? TransactionStatus.CONFIRMED
        : TransactionStatus.REJECTED
    }
  }

  return {
    id: transaction.hash,
    hash: transaction.hash,
    fee: Number(fee),
    status,
    time: blockTimestamp ? Number(blockTimestamp) : undefined,
    timestamp: blockTimestamp ? Number(blockTimestamp) * 1000 : undefined,
    blockNumber: isMined ? Number(transaction.blockNumber) : undefined,
    direction,
    senderId: transaction.from,
    recipientId,
    amount: Number(amount),
    confirmations,
    gasPrice: Number(gasPrice || effectiveGasPrice)
  }
}
