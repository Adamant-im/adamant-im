import { describe, expect, it, vi } from 'vitest'
import * as bitcoin from 'bitcoinjs-lib'
import { Cryptos, CryptosInfo, TransactionStatus } from '@/lib/constants'
import { normalizeEthTransaction, normalizeErc20Transaction } from '@/lib/nodes/eth/utils'
import { normalizeTransaction as normalizeEthIndexerTx } from '@/lib/nodes/eth-indexer/utils'
import { AdmNode, parseValidWsPort } from '@/lib/nodes/adm/AdmNode'
import { buildSafeSocketUrl } from '@/lib/sockets'
import { filterSyncedNodes } from '@/lib/nodes/utils/filterSyncedNodes'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { getSafeChatsRedirect, getSafeInternalRedirect } from '@/router/safeRedirect'
import { parseURIasAIP } from '@/lib/uri'
import btcGetters, { MAX_BTC_FEE_RATE_SAT_PER_VBYTE } from '@/store/modules/btc/btc-getters'
import BtcBaseApi from '@/lib/bitcoin/btc-base-api'
import DogeApi from '@/lib/bitcoin/doge-api'

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const SENDER = '0x1111111111111111111111111111111111111111'
const RECIPIENT = '0x2222222222222222222222222222222222222222'
const BLOCK_HASH = `0x${'b2'.repeat(32)}`
const FAKE_CONTRACT = '0x9999999999999999999999999999999999999999'

function padTopicAddress(addr: string) {
  return `0x${addr.replace(/^0x/, '').toLowerCase().padStart(64, '0')}`
}

function encodeTransferInput(to: string, rawAmount: bigint) {
  const selector = '0xa9059cbb'
  const toWord = to.replace(/^0x/, '').toLowerCase().padStart(64, '0')
  const amountWord = rawAmount.toString(16).padStart(64, '0')
  return `${selector}${toWord}${amountWord}`
}

function makePrevTxHex(outputValueSats: bigint) {
  const tx = new bitcoin.Transaction()
  tx.addInput(new Uint8Array(32).fill(1), 0)
  tx.addOutput(
    Uint8Array.from(Buffer.from('76a914' + '11'.repeat(20) + '88ac', 'hex')),
    outputValueSats
  )
  return { hex: tx.toHex(), txid: tx.getId() }
}

describe('Security hardening: wallets, ETH/ERC-20, UTXO, fee bounds & transport', () => {
  it('verifies ERC-20 contract address and Transfer log in receipt and rejects reverted ETH/ERC-20 receipts', () => {
    const usdtContract = (CryptosInfo[Cryptos.USDT] as { contractId?: string }).contractId!
    const rawValue = 50_000_000n // 50 USDT (6 decimals)
    const validInput = encodeTransferInput(RECIPIENT, rawValue)

    // 1. Reverted ETH receipt -> REJECTED
    const revertedEth = normalizeEthTransaction(
      {
        transaction: {
          hash: `0x${'1'.repeat(64)}`,
          from: SENDER,
          to: RECIPIENT,
          value: '1000000000000000000',
          gas: 21000n,
          gasPrice: 20000000000n,
          blockNumber: 100n,
          blockHash: BLOCK_HASH
        } as any,
        receipt: {
          transactionHash: `0x${'1'.repeat(64)}`,
          blockHash: BLOCK_HASH,
          status: 0n,
          blockNumber: 100n,
          gasUsed: 21000n,
          logs: []
        } as any
      },
      RECIPIENT,
      1700000000,
      105n
    )
    expect(revertedEth.status).toBe(TransactionStatus.REJECTED)
    expect(revertedEth.confirmations).toBe(6)

    // 2. Spoofed ERC-20 contract address -> REJECTED with zeroed amount/recipient
    const spoofedContract = normalizeErc20Transaction(
      Cryptos.USDT,
      {
        transaction: {
          hash: `0x${'2'.repeat(64)}`,
          from: SENDER,
          to: FAKE_CONTRACT,
          input: validInput,
          gasPrice: 20000000000n,
          blockNumber: 100n,
          blockHash: BLOCK_HASH
        } as any,
        receipt: {
          transactionHash: `0x${'2'.repeat(64)}`,
          blockHash: BLOCK_HASH,
          status: 1n,
          blockNumber: 100n,
          gasUsed: 50000n,
          logs: [
            {
              address: FAKE_CONTRACT,
              topics: [TRANSFER_TOPIC, padTopicAddress(SENDER), padTopicAddress(RECIPIENT)],
              data: `0x${rawValue.toString(16).padStart(64, '0')}`
            }
          ]
        } as any
      },
      RECIPIENT,
      1700000000,
      102n
    )
    expect(spoofedContract.status).toBe(TransactionStatus.REJECTED)
    expect(spoofedContract.amount).toBe(0)
    expect(spoofedContract.recipientId).toBe('')

    // 3. Correct contract, but missing Transfer log -> REJECTED
    const missingLog = normalizeErc20Transaction(
      Cryptos.USDT,
      {
        transaction: {
          hash: `0x${'3'.repeat(64)}`,
          from: SENDER,
          to: usdtContract,
          input: validInput,
          gasPrice: 20000000000n,
          blockNumber: 100n,
          blockHash: BLOCK_HASH
        } as any,
        receipt: {
          transactionHash: `0x${'3'.repeat(64)}`,
          blockHash: BLOCK_HASH,
          status: 1n,
          blockNumber: 100n,
          gasUsed: 50000n,
          logs: []
        } as any
      },
      RECIPIENT,
      1700000000,
      102n
    )
    expect(missingLog.status).toBe(TransactionStatus.REJECTED)

    // 4. Correct contract + matching Transfer log + status 1 -> CONFIRMED
    const validErc20 = normalizeErc20Transaction(
      Cryptos.USDT,
      {
        transaction: {
          hash: `0x${'4'.repeat(64)}`,
          from: SENDER,
          to: usdtContract,
          input: validInput,
          gasPrice: 20000000000n,
          blockNumber: 100n,
          blockHash: BLOCK_HASH
        } as any,
        receipt: {
          transactionHash: `0x${'4'.repeat(64)}`,
          blockHash: BLOCK_HASH,
          status: 1n,
          blockNumber: 100n,
          gasUsed: 50000n,
          logs: [
            {
              address: usdtContract,
              topics: [TRANSFER_TOPIC, padTopicAddress(SENDER), padTopicAddress(RECIPIENT)],
              data: `0x${rawValue.toString(16).padStart(64, '0')}`
            }
          ]
        } as any
      },
      RECIPIENT,
      1700000000,
      105n
    )
    expect(validErc20.status).toBe(TransactionStatus.CONFIRMED)
    expect(validErc20.amount).toBe(50)
    expect(validErc20.confirmations).toBe(6)

    // 5. eth-indexer status=false -> REJECTED and large hex contract_value parsed safely via BigInt
    const indexerReverted = normalizeEthIndexerTx(
      {
        txhash: '0xidx1',
        txfrom: SENDER,
        txto: usdtContract,
        value: 0,
        gas: 50000,
        gasprice: 1000000000,
        time: 1700000000,
        block: 100,
        status: false,
        contract_to: padTopicAddress(RECIPIENT).slice(2),
        contract_value: '0x152d02c7e14af6800000' // 100,000 * 1e18 (exceeds Number.MAX_SAFE_INTEGER)
      } as any,
      RECIPIENT,
      18
    )
    expect(indexerReverted.status).toBe(TransactionStatus.REJECTED)
    expect(indexerReverted.amount).toBe(100000)
  })

  it('verifies UTXO amounts from nonWitnessUtxo txHex instead of trusting indexer tx.amount and bounds DOGE max fee rate', () => {
    // 1. Mismatched txid in nonWitnessUtxo must throw
    const prev = makePrevTxHex(100_000n)
    const btcApi = new BtcBaseApi(
      Cryptos.BTC,
      'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
    )

    expect(() =>
      btcApi.buildTransaction(
        btcApi.address!,
        0.0001,
        [{ txid: 'f'.repeat(64), vout: 0, amount: 999_999_999, txHex: prev.hex }],
        0.00001
      )
    ).toThrow(/UTXO txHex hash mismatch/i)

    // 2. Forged indexer tx.amount (claiming 10 BTC when txHex output is 100,000 sats):
    //    must compute change from verified 100,000 sats and refuse when target+fee > 100,000 sats!
    expect(() =>
      btcApi.buildTransaction(
        btcApi.address!,
        0.5, // 50,000,000 sats > real 100,000 sats
        [{ txid: prev.txid, vout: 0, amount: 1_000_000_000, txHex: prev.hex }],
        0.0001
      )
    ).toThrow(/Insufficient verified UTXO balance/i)

    // 3. DOGE fee-rate guard does not pass total satoshis as sat/vB ceiling
    const setMaxFeeRateSpy = vi.spyOn(bitcoin.Psbt.prototype, 'setMaximumFeeRate')
    const dogeApi = new DogeApi(
      'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
    )
    const dogePrev = makePrevTxHex(500_000_000n) // 5 DOGE
    // Override prev output script to match dogeApi.address so signing succeeds
    const validDogePrevTx = new bitcoin.Transaction()
    validDogePrevTx.addInput(new Uint8Array(32).fill(2), 0)
    validDogePrevTx.addOutput(
      Uint8Array.from(bitcoin.address.toOutputScript(dogeApi.address!, dogeApi._network)),
      500_000_000n
    )
    dogeApi.buildTransaction(
      dogeApi.address!,
      1, // 1 DOGE
      [
        {
          txid: validDogePrevTx.getId(),
          vout: 0,
          amount: 500_000_000,
          txHex: validDogePrevTx.toHex()
        }
      ],
      0.5 // 50,000,000 satoshis total fee
    )
    expect(setMaxFeeRateSpy).toHaveBeenCalledTimes(1)
    const passedFeeRate = setMaxFeeRateSpy.mock.calls[0][0]
    // Must be bounded sat/vB (~330k sat/vB), NOT raw 50,000,000 satoshis!
    expect(passedFeeRate).toBeLessThan(1_000_000)
    expect(dogePrev.txid).toHaveLength(64)
  })

  it('clamps maliciously high BTC feeRate in btc-getters', () => {
    const utxo = [{ amount: 50_000_000 }]
    const normalFee = btcGetters.fee({ utxo, feeRate: MAX_BTC_FEE_RATE_SAT_PER_VBYTE })(0.01)
    const absurdFee = btcGetters.fee({ utxo, feeRate: 999_999_999 })(0.01)
    expect(absurdFee.toString()).toBe(normalFee.toString())
    expect(btcGetters.fee({ utxo, feeRate: -5 })(0.01)).toBe(0)
  })

  it('validates wsClient.port strictly, builds safe socket URLs, and protects 1-vs-1 sync ties', async () => {
    expect(parseValidWsPort(36668)).toBe('36668')
    expect(parseValidWsPort('443@evil.com')).toBeNull()
    expect(parseValidWsPort('0')).toBeNull()
    expect(parseValidWsPort('65536')).toBeNull()
    expect(parseValidWsPort('36668/path')).toBeNull()

    const node = new AdmNode({ url: 'https://bid.adamant.im' })
    vi.spyOn(node, 'request').mockResolvedValueOnce({
      success: true,
      version: { version: '0.10.0' },
      network: { height: 100 },
      wsClient: { enabled: true, port: '443@attacker.example' }
    })
    await node.startHealthcheck()
    clearTimeout(node.timer)
    expect(node.socketSupport).toBe(false)
    expect(node.wsPort).toBe('')

    expect(
      buildSafeSocketUrl({
        wsProtocol: 'ws:',
        hostname: '159.69.31.136',
        wsPortNeeded: true,
        wsPort: '36668'
      })
    ).toBe('ws://159.69.31.136:36668')
    expect(
      buildSafeSocketUrl({
        wsProtocol: 'ws:',
        hostname: '159.69.31.136',
        wsPortNeeded: true,
        wsPort: '80@evil.com'
      })
    ).toBeNull()

    // 1-vs-1 height tie must keep both nodes in sync so 1 malicious node cannot eclipse 1 honest node
    const tieResult = filterSyncedNodes([{ height: 100 }, { height: 999_999 }], NODE_LABELS.AdmNode)
    expect(tieResult.nodes).toHaveLength(2)
  })

  it('leaves out a node stuck on an old block when there is no majority', () => {
    const now = Math.floor(Date.now() / 1000)
    const stuck = { height: 900_000, tipTime: now - 30 * 24 * 3600 }
    const healthy = { height: 980_955, tipTime: now - 2400 }

    const sync = (nodes: { height: number; tipTime?: number }[]) =>
      filterSyncedNodes(nodes, NODE_LABELS.BtcNode).nodes

    expect(sync([stuck, healthy])).toEqual([healthy])
    // A made-up height does not push the honest node out
    const liar = { height: 99_999_999, tipTime: now }
    expect(sync([healthy, liar])).toEqual([healthy, liar])
    // All of them look stuck: the device clock is wrong, not the nodes
    expect(sync([stuck, { ...healthy, tipTime: now - 7 * 3600 }])).toHaveLength(2)
    // Unknown time is not a reason to drop a node
    expect(sync([{ height: 900_000 }, healthy])).toHaveLength(2)
  })

  it('enforces internal redirect allowlists and handles malformed URI query parameters safely', () => {
    expect(getSafeInternalRedirect('/chats/U1234567890')).toBe('/chats/U1234567890')
    expect(getSafeInternalRedirect('/home')).toBe('/home')
    expect(getSafeInternalRedirect('//evil.example/chats')).toBeNull()
    expect(getSafeInternalRedirect('https://evil.example/chats')).toBeNull()
    expect(getSafeInternalRedirect('javascript:alert(1)')).toBeNull()
    expect(getSafeInternalRedirect('/chats/../options')).toBeNull()
    expect(getSafeChatsRedirect('/home')).toBeNull()
    expect(getSafeChatsRedirect('/chats/U1234567890')).toBe('/chats/U1234567890')

    // Malformed percent encoding and prototype keys must not throw or pollute Object.prototype
    const parsed = parseURIasAIP('adm:U1234567890?label=%E0%A4%A&__proto__=polluted')
    expect(parsed.address).toBe('U1234567890')
    expect(Object.getPrototypeOf(parsed.params)).toBeNull()
    expect((parsed.params as any).__proto__).toBeUndefined()
  })
})
