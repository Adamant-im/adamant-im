import { beforeEach, describe, expect, it, vi } from 'vitest'

const { nodeMock, coinApis } = vi.hoisted(() => ({
  nodeMock: { assertAnyNodeOnline: vi.fn(() => Promise.resolve()) },
  coinApis: []
}))

vi.mock('@/lib/nodes', () => ({ nodes: { adm: nodeMock, doge: nodeMock } }))
// Breaks the transitive import cycle: this module imports `@/store`
vi.mock('@/lib/store-crypto-address', () => ({
  storeCryptoAddress: vi.fn(),
  validateStoredCryptoAddresses: vi.fn(),
  flushCryptoAddresses: vi.fn()
}))

import createActions from '../btc-base-actions'
import { startNewSession } from '@/lib/accountSession'
import { PendingTxStore } from '@/lib/pending-transactions'

/** The wallet of one account: it holds the signing key */
class CoinApi {
  constructor(passphrase) {
    this.address = `address of ${passphrase}`
    this.createTransaction = vi.fn(async () => ({ hex: '0xraw', txid: `tx of ${passphrase}` }))
    this.sendTransaction = vi.fn(async () => `tx of ${passphrase}`)
    this.getTransaction = vi.fn(async () => undefined)
    this.destroy = vi.fn()
    coinApis.push(this)
  }
}

const actions = createActions({
  apiCtor: CoinApi,
  getOldTransactions: vi.fn(),
  getNewTransactions: vi.fn(),
  fetchRetryTimeout: 0
})

function deferred() {
  let resolve
  const promise = new Promise((onResolve) => {
    resolve = onResolve
  })
  return { promise, resolve }
}

const flush = () => new Promise((resolve) => setTimeout(resolve))

/** Sends the ADM message about the transfer */
const notify = vi.fn()

function createContext() {
  return {
    state: { crypto: 'DOGE', address: '' },
    commit: vi.fn(),
    dispatch: vi.fn((action) =>
      action === 'sendCryptoTransferMessage' ? notify() : Promise.resolve()
    )
  }
}

function login(context, passphrase) {
  actions.afterLogin.handler(context, passphrase)
  context.state.address = `address of ${passphrase}`
}

const transfer = { amount: 1, admAddress: 'U1', address: 'recipient', comments: '', fee: 0.1 }

describe('btc-base sendTokens', () => {
  let context

  beforeEach(() => {
    coinApis.length = 0
    notify.mockReset().mockResolvedValue(true)
    PendingTxStore.clear()
    context = createContext()
    login(context, 'A')
  })

  it.each([
    ['the previous payment is checked', 'getTransaction', undefined],
    ['the transaction is built', 'createTransaction', { hex: '0xraw', txid: 'tx of A' }]
  ])('is abandoned when the account changes while %s', async (_name, step, result) => {
    const response = deferred()
    coinApis[0][step].mockReturnValueOnce(response.promise)
    if (step === 'getTransaction') {
      PendingTxStore.save('DOGE', { id: 'old', hash: 'old', senderId: context.state.address })
    }

    const sending = actions.sendTokens(context, transfer)
    await flush()
    expect(coinApis[0][step]).toHaveBeenCalledTimes(1)

    startNewSession()
    PendingTxStore.clear()
    login(context, 'B')
    response.resolve(result)

    await expect(sending).rejects.toMatchObject({ name: 'SessionChangedError' })
    expect(notify).not.toHaveBeenCalled()
    expect(coinApis[0].sendTransaction).not.toHaveBeenCalled()
    // The payment of one account must never be signed with the key of another one
    expect(coinApis[1].createTransaction).not.toHaveBeenCalled()
    expect(coinApis[1].sendTransaction).not.toHaveBeenCalled()
    expect(PendingTxStore.get('DOGE', context.state.address)).toBeNull()
  })

  it('does not broadcast when the account changes during the ADM notification', async () => {
    const response = deferred()
    notify.mockReturnValueOnce(response.promise)

    const sending = actions.sendTokens(context, transfer)
    await flush()
    expect(notify).toHaveBeenCalledTimes(1)
    startNewSession()
    login(context, 'B')
    response.resolve(true)

    await expect(sending).rejects.toMatchObject({ name: 'SessionChangedError' })
    expect(coinApis[0].sendTransaction).not.toHaveBeenCalled()
    expect(coinApis[1].sendTransaction).not.toHaveBeenCalled()
    expect(PendingTxStore.get('DOGE', context.state.address)).toBeNull()
  })

  it('does not add a sent payment to the list of another account', async () => {
    const response = deferred()
    coinApis[0].sendTransaction.mockReturnValueOnce(response.promise)

    const sending = actions.sendTokens(context, transfer)
    await flush()
    startNewSession()
    context.commit.mockClear()
    response.resolve('tx of A')

    await expect(sending).resolves.toBe('tx of A')
    expect(context.commit).not.toHaveBeenCalled()
  })

  it('lets only one of two simultaneous payments through', async () => {
    const results = await Promise.allSettled([
      actions.sendTokens(context, transfer),
      actions.sendTokens(context, transfer)
    ])

    expect(results[0]).toMatchObject({ status: 'fulfilled', value: 'tx of A' })
    expect(results[1]).toMatchObject({
      status: 'rejected',
      reason: { name: 'PendingTransactionError' }
    })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(coinApis[0].sendTransaction).toHaveBeenCalledTimes(1)
  })
})
