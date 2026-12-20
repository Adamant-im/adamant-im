import { describe, expect, it } from 'vitest'
import { Cryptos, CryptosInfo, TransactionStatus } from '@/lib/constants'
import { normalizeErc20Transaction, normalizeEthTransaction } from './utils'

const SENDER = '0x1111111111111111111111111111111111111111'
const RECIPIENT = '0x2222222222222222222222222222222222222222'
const TX_HASH = `0x${'a1'.repeat(32)}`
const BLOCK_HASH = `0x${'b2'.repeat(32)}`
const OTHER_HASH = `0x${'c3'.repeat(32)}`
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const USDT_CONTRACT = (CryptosInfo[Cryptos.USDT] as { contractId?: string }).contractId!
const RAW_AMOUNT = 50_000_000n

const word = (value: string) => value.replace(/^0x/, '').toLowerCase().padStart(64, '0')
const amountWord = word(RAW_AMOUNT.toString(16))

const common = {
  hash: TX_HASH,
  blockHash: BLOCK_HASH,
  blockNumber: 100n,
  from: SENDER,
  gas: 60_000n,
  gasPrice: 20_000_000_000n
}
const receiptFields = {
  transactionHash: TX_HASH,
  blockHash: BLOCK_HASH,
  blockNumber: 100n,
  gasUsed: 50_000n
}

const getEthStatus = (receipt?: object, transaction: object = {}) =>
  normalizeEthTransaction(
    {
      transaction: {
        ...common,
        to: RECIPIENT,
        value: '1000000000000000000',
        ...transaction
      } as any,
      receipt: receipt && ({ ...receiptFields, logs: [], ...receipt } as any)
    },
    RECIPIENT,
    1_700_000_000,
    105n
  ).status

const getUsdtStatus = (receipt?: object, transaction: object = {}) =>
  normalizeErc20Transaction(
    Cryptos.USDT,
    {
      transaction: {
        ...common,
        to: USDT_CONTRACT,
        input: `0xa9059cbb${word(RECIPIENT)}${amountWord}`,
        ...transaction
      } as any,
      receipt:
        receipt &&
        ({
          ...receiptFields,
          logs: [
            {
              address: USDT_CONTRACT,
              topics: [TRANSFER_TOPIC, `0x${word(SENDER)}`, `0x${word(RECIPIENT)}`],
              data: `0x${amountWord}`
            }
          ],
          ...receipt
        } as any)
    },
    RECIPIENT,
    1_700_000_000,
    105n
  ).status

describe.each([
  ['native', getEthStatus],
  ['token', getUsdtStatus]
])('status of a mined %s transfer', (_type, getStatus) => {
  it.each([[1n], [1], ['0x1'], ['1'], [true]])(
    'is confirmed by the receipt status %s',
    (status) => {
      expect(getStatus({ status })).toBe(TransactionStatus.CONFIRMED)
    }
  )

  it.each([[0n], [0], ['0x0'], ['0'], [false]])(
    'is rejected by the receipt status %s',
    (status) => {
      expect(getStatus({ status })).toBe(TransactionStatus.REJECTED)
    }
  )

  it.each([[undefined], [null], [''], [2n], ['0x2'], ['success'], [{}]])(
    'stays provisional with the receipt status %s',
    (status) => {
      expect(getStatus({ status })).toBe(TransactionStatus.REGISTERED)
    }
  )

  it('stays provisional without a receipt', () => {
    expect(getStatus()).toBe(TransactionStatus.REGISTERED)
  })

  it.each([
    ['another transaction', { transactionHash: OTHER_HASH }],
    ['an unnamed transaction', { transactionHash: undefined }],
    ['another block', { blockHash: OTHER_HASH }],
    ['an unnamed block', { blockHash: undefined }]
  ])('ignores the receipt of %s', (_name, hashes) => {
    expect(getStatus({ status: 1n, ...hashes })).toBe(TransactionStatus.REGISTERED)
    expect(getStatus({ status: 0n, ...hashes })).toBe(TransactionStatus.REGISTERED)
  })

  it('ignores the letter case of the hashes', () => {
    const upper = (hash: string) => `0x${hash.slice(2).toUpperCase()}`

    expect(
      getStatus({
        status: 1n,
        transactionHash: upper(TX_HASH),
        blockHash: upper(BLOCK_HASH)
      })
    ).toBe(TransactionStatus.CONFIRMED)
  })
})

describe('token transfer without a matching event', () => {
  it('is rejected only when the receipt is complete', () => {
    expect(getUsdtStatus({ status: 1n, logs: [] })).toBe(TransactionStatus.REJECTED)
    expect(getUsdtStatus({ status: undefined, logs: [] })).toBe(TransactionStatus.REGISTERED)
  })
})
