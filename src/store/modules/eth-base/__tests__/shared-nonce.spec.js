import { beforeEach, describe, expect, it, vi } from 'vitest'

const { ethMock, sentHash } = vi.hoisted(() => ({
  ethMock: {
    assertAnyNodeOnline: vi.fn(() => Promise.resolve()),
    getNonce: vi.fn(() => Promise.resolve(7n)),
    isTransactionFinalized: vi.fn(() => Promise.resolve(false)),
    isTransactionKnown: vi.fn(() => Promise.resolve(false)),
    sendSignedTransaction: vi.fn()
  },
  sentHash: `0x${'ab'.repeat(32)}`
}))

vi.mock('@/lib/nodes/eth', () => ({ eth: ethMock, default: ethMock }))
vi.mock('@/lib/nodes/eth-indexer', () => ({ ethIndexer: {}, default: {} }))
vi.mock('@/lib/nodes/adm', () => {
  const adm = { assertAnyNodeOnline: () => Promise.resolve() }
  return { adm, default: adm }
})
vi.mock('web3-eth-accounts', () => ({
  signTransaction: vi.fn(() =>
    Promise.resolve({ transactionHash: sentHash, rawTransaction: '0xraw' })
  ),
  TransactionFactory: { fromTxData: vi.fn((value) => value) }
}))
vi.mock('web3-eth-contract', () => ({ default: class EthContractStub {} }))
// Breaks the transitive import cycle: this module imports `@/store`
vi.mock('@/lib/store-crypto-address', () => ({
  storeCryptoAddress: vi.fn(),
  validateStoredCryptoAddresses: vi.fn(),
  flushCryptoAddresses: vi.fn()
}))

import createActions from '../eth-base-actions'
import { setEthAccountSecrets } from '../eth-key-vault'
import { signTransaction } from 'web3-eth-accounts'
import { startNewSession } from '@/lib/accountSession'
import { PendingTxStore } from '@/lib/pending-transactions'

const SENDER = '0x7e0Bd3F27EC0997A3B17045023097372b4c563B3'
const RECIPIENT = '0x000000000000000000000000000000000000dEaD'

const { sendTokens } = createActions({
  initTransaction: async (_api, _context, _address, _amount, nonce) => ({
    from: SENDER,
    nonce,
    gasLimit: 65_000n,
    gasPrice: 1_000_000_000n
  }),
  createSpecificActions: () => ({})
})

const createContext = (crypto) => ({
  state: { crypto, address: SENDER, privateKey: '', transactions: {} },
  getters: {},
  commit: vi.fn(),
  dispatch: vi.fn(() => Promise.resolve(true))
})

const send = (crypto, { context = createContext(crypto), admAddress = '' } = {}) =>
  sendTokens(context, { amount: 50, address: RECIPIENT, admAddress, comments: '' })

function deferred() {
  let resolve
  const promise = new Promise((onResolve) => {
    resolve = onResolve
  })
  return { promise, resolve }
}

const flush = () => new Promise((resolve) => setTimeout(resolve))

describe('shared nonce of ETH and ERC-20 transfers', () => {
  beforeEach(() => {
    PendingTxStore.clear()
    setEthAccountSecrets(SENDER, { privateKey: '0x01' })
    ethMock.sendSignedTransaction.mockReset().mockResolvedValue(sentHash)
    ethMock.getNonce.mockReset().mockResolvedValue(7n)
    ethMock.isTransactionKnown.mockReset().mockResolvedValue(false)
    signTransaction.mockClear()
  })

  it('does not record a token transfer as an ETH payment', async () => {
    await send('USDT')

    expect(PendingTxStore.get('USDT')).toMatchObject({ hash: sentHash, amount: 50 })
    // Restored after a reload, it would be shown as a payment of 50 ETH
    expect(PendingTxStore.get('ETH')).toBeNull()
  })

  it.each([
    ['USDT', 'ETH'],
    ['ETH', 'USDT'],
    ['USDT', 'USDC']
  ])('blocks a transfer while a %s one with the same nonce is pending: %s', async (first, next) => {
    await send(first)

    await expect(send(next)).rejects.toMatchObject({
      name: 'PendingTransactionError',
      // The coin the user has to wait for, and not the internal name of the lock
      crypto: first
    })
    expect(ethMock.sendSignedTransaction).toHaveBeenCalledTimes(1)
  })

  it('releases the nonce when the broadcast fails', async () => {
    ethMock.sendSignedTransaction.mockRejectedValueOnce(new Error('insufficient funds'))
    await expect(send('USDT')).rejects.toThrow('insufficient funds')

    expect(PendingTxStore.get('USDT')).toBeNull()
    await expect(send('ETH')).resolves.toBe(sentHash)
  })

  it('forgets every pending transfer after a logout', async () => {
    await send('USDT')
    PendingTxStore.clear()

    expect(PendingTxStore.get('USDT')).toBeNull()
    await expect(send('ETH')).resolves.toBe(sentHash)
  })

  it('signs only one of two transfers started at the same time', async () => {
    const eth = createContext('ETH')
    const usdt = createContext('USDT')
    const results = await Promise.allSettled([
      send('ETH', { context: eth, admAddress: 'U1' }),
      send('USDT', { context: usdt, admAddress: 'U2' })
    ])

    expect(results[0]).toMatchObject({ status: 'fulfilled', value: sentHash })
    expect(results[1]).toMatchObject({
      status: 'rejected',
      reason: { name: 'PendingTransactionError', crypto: 'ETH' }
    })
    expect(signTransaction).toHaveBeenCalledTimes(1)
    // Nobody is told about a payment that cannot be made
    expect(eth.dispatch).toHaveBeenCalledTimes(1)
    expect(usdt.dispatch).not.toHaveBeenCalled()
  })

  it('lets the next transfer through when the ADM notification fails', async () => {
    const context = createContext('ETH')
    context.dispatch.mockResolvedValueOnce(false)

    await expect(send('ETH', { context, admAddress: 'U1' })).rejects.toThrow('adm_message')
    expect(ethMock.sendSignedTransaction).not.toHaveBeenCalled()
    await expect(send('USDT')).resolves.toBe(sentHash)
  })

  it('keeps the nonce when only the answer to the broadcast is lost', async () => {
    const context = createContext('ETH')
    ethMock.sendSignedTransaction.mockRejectedValueOnce(new Error('timeout'))
    ethMock.isTransactionKnown.mockResolvedValueOnce(true)

    await expect(send('ETH', { context })).resolves.toBe(sentHash)

    expect(ethMock.isTransactionKnown).toHaveBeenCalledWith(sentHash)
    expect(PendingTxStore.get('ETH')).toMatchObject({ hash: sentHash })
    expect(context.commit).not.toHaveBeenCalledWith('transactions', [
      expect.objectContaining({ status: 'REJECTED' })
    ])
    await expect(send('USDT')).rejects.toMatchObject({ name: 'PendingTransactionError' })
  })
})

describe('account change while a transfer is being prepared', () => {
  beforeEach(() => {
    PendingTxStore.clear()
    setEthAccountSecrets(SENDER, { privateKey: '0x01' })
    ethMock.sendSignedTransaction.mockReset().mockResolvedValue(sentHash)
    ethMock.getNonce.mockReset().mockResolvedValue(7n)
    signTransaction.mockClear()
  })

  /** Another account is opened in the same store */
  function switchAccount(context) {
    startNewSession()
    PendingTxStore.clear()
    context.state.address = RECIPIENT
    context.state.privateKey = '0x02'
    context.commit.mockClear()
  }

  it('never signs the payment with the key of another account', async () => {
    const context = createContext('ETH')
    const nonce = deferred()
    ethMock.getNonce.mockReturnValueOnce(nonce.promise)

    const sending = send('ETH', { context, admAddress: 'U1' })
    await flush()
    expect(ethMock.getNonce).toHaveBeenCalledWith(SENDER)
    switchAccount(context)
    nonce.resolve(7n)

    await expect(sending).rejects.toMatchObject({ name: 'SessionChangedError' })
    expect(signTransaction).not.toHaveBeenCalled()
    expect(context.dispatch).not.toHaveBeenCalled()
    expect(ethMock.sendSignedTransaction).not.toHaveBeenCalled()
    expect(context.commit).not.toHaveBeenCalled()
    expect(PendingTxStore.get('ETH')).toBeNull()
  })

  it('does not notify or broadcast when it happens during signing', async () => {
    const context = createContext('ETH')
    const signature = deferred()
    signTransaction.mockReturnValueOnce(signature.promise)

    const sending = send('ETH', { context, admAddress: 'U1' })
    await flush()
    switchAccount(context)
    signature.resolve({ transactionHash: sentHash, rawTransaction: '0xraw' })

    await expect(sending).rejects.toMatchObject({ name: 'SessionChangedError' })
    expect(context.dispatch).not.toHaveBeenCalled()
    expect(ethMock.sendSignedTransaction).not.toHaveBeenCalled()
  })

  it('does not broadcast when it happens during the ADM notification', async () => {
    const context = createContext('ETH')
    const notification = deferred()
    context.dispatch.mockReturnValueOnce(notification.promise)

    const sending = send('ETH', { context, admAddress: 'U1' })
    await flush()
    switchAccount(context)
    notification.resolve(true)

    await expect(sending).rejects.toMatchObject({ name: 'SessionChangedError' })
    expect(ethMock.sendSignedTransaction).not.toHaveBeenCalled()
    expect(PendingTxStore.get('ETH')).toBeNull()
  })

  it('does not add a sent payment to the list of another account', async () => {
    const context = createContext('ETH')
    const broadcast = deferred()
    ethMock.sendSignedTransaction.mockReturnValueOnce(broadcast.promise)

    const sending = send('ETH', { context })
    await flush()
    switchAccount(context)
    broadcast.resolve(sentHash)

    await expect(sending).resolves.toBe(sentHash)
    expect(context.commit).not.toHaveBeenCalled()
  })
})
