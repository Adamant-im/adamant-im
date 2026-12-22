import { beforeEach, describe, expect, it, vi } from 'vitest'

import utils from '@/lib/adamant'
import socketClient from '@/lib/sockets'

const handlers = {}
const getPublicKey = vi.fn()
const cacheVerifiedPublicKey = vi.fn()
const isTransactionSignatureValid = vi.fn(() => true)
const decodeChat = vi.fn((transaction) => ({ ...transaction, decoded: true }))
const mutationSubscribers = []
let chatFulfilledWatcher

vi.mock('@/lib/sockets', () => ({
  default: {
    subscribe: (event, callback) => {
      handlers[event] = callback
    },
    setSocketEnabled: vi.fn(),
    setNodes: vi.fn(),
    setUseFastest: vi.fn(),
    init: vi.fn(),
    destroy: vi.fn()
  }
}))

vi.mock('@/lib/adamant-api', () => ({
  cacheVerifiedPublicKey: (...args) => cacheVerifiedPublicKey(...args),
  decodeChat: (...args) => decodeChat(...args),
  getPublicKey: (...args) => getPublicKey(...args),
  isTransactionSignatureValid: (...args) => isTransactionSignatureValid(...args),
  omitLocalTransactionFields: ({
    status: _status,
    isInclusionCorroborated: _isInclusionCorroborated,
    ...transaction
  }) => transaction
}))

const { default: socketsPlugin } = await import('../socketsPlugin')

const OWN_KEY = 'ab'.repeat(32)
const PARTNER_KEY = 'cd'.repeat(32)
const OWN_ADDRESS = utils.getAddressFromPublicKey(OWN_KEY)
const PARTNER_ADDRESS = utils.getAddressFromPublicKey(PARTNER_KEY)

function createStore() {
  return {
    state: {
      address: OWN_ADDRESS,
      options: { useSocketConnection: true },
      chat: { isFulfilled: false },
      nodes: { useFastestAdmNode: true }
    },
    getters: { 'nodes/adm': [] },
    dispatch: vi.fn(() => Promise.resolve()),
    watch: vi.fn((source, callback) => {
      chatFulfilledWatcher = callback
    }),
    subscribe: vi.fn((callback) => {
      mutationSubscribers.push(callback)
    })
  }
}

function incoming(overrides = {}) {
  return {
    type: 8,
    id: '1',
    senderId: PARTNER_ADDRESS,
    recipientId: OWN_ADDRESS,
    senderPublicKey: PARTNER_KEY,
    recipientPublicKey: OWN_KEY,
    asset: { chat: { type: 1, message: 'ff', own_message: 'ee' } },
    ...overrides
  }
}

function outgoing(overrides = {}) {
  return incoming({
    senderId: OWN_ADDRESS,
    recipientId: PARTNER_ADDRESS,
    senderPublicKey: OWN_KEY,
    recipientPublicKey: PARTNER_KEY,
    ...overrides
  })
}

let store

beforeEach(() => {
  getPublicKey.mockReset()
  cacheVerifiedPublicKey.mockReset().mockReturnValue(true)
  decodeChat.mockClear()
  socketClient.setSocketEnabled.mockClear()
  socketClient.setNodes.mockClear()
  socketClient.setUseFastest.mockClear()
  socketClient.init.mockClear()
  socketClient.destroy.mockClear()
  mutationSubscribers.length = 0
  chatFulfilledWatcher = undefined
  store = createStore()
  socketsPlugin(store)
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('socketsPlugin request budget', () => {
  it('drops a transaction that is unsigned or has a wrong signature', async () => {
    isTransactionSignatureValid.mockReturnValueOnce(false)
    const transaction = incoming({ type: 0, amount: 10_000_000 })
    handlers.newMessage(transaction)
    await flush()

    expect(isTransactionSignatureValid).toHaveBeenCalledWith(transaction)
    expect(store.dispatch).not.toHaveBeenCalled()
  })

  it.each([0, 8])(
    'does not overwrite a reconciled ADM transfer on a repeated type %s socket event',
    async (type) => {
      store.state.chat.chats = {
        [PARTNER_ADDRESS]: {
          messages: [{ id: '1', type: 'ADM', status: 'CONFIRMED', confirmations: 1 }]
        }
      }
      handlers.newMessage(incoming({ type, amount: 10_000_000 }))
      await flush()
      expect(store.dispatch).not.toHaveBeenCalled()
    }
  )

  it('drops an async socket decode if the active account changes', async () => {
    handlers.newMessage(incoming({ amount: 10_000_000 }))
    store.state.address = 'U333333'
    await flush()
    expect(store.dispatch).not.toHaveBeenCalled()
  })

  it('drops transactions that do not belong to the subscribed account', () => {
    handlers.newMessage(incoming({ type: 0, recipientId: 'U333333', amount: 10_000_000 }))
    expect(store.dispatch).not.toHaveBeenCalled()
  })
  it('initializes the socket with the current ADM nodes and selection strategy', () => {
    expect(socketClient.setNodes).toHaveBeenCalledWith(store.getters['nodes/adm'])
    expect(socketClient.setUseFastest).toHaveBeenCalledWith(true)
    expect(socketClient.setSocketEnabled).toHaveBeenCalledWith(true)
  })

  it('starts the socket for the current account as soon as chats are loaded', () => {
    chatFulfilledWatcher(true)

    expect(socketClient.init).toHaveBeenCalledWith(OWN_ADDRESS)
  })

  it('tracks the ADM fastest-node setting mutation', () => {
    mutationSubscribers.forEach((subscriber) =>
      subscriber({ type: 'nodes/useFastestAdmNode', payload: false })
    )

    expect(socketClient.setUseFastest).toHaveBeenLastCalledWith(false)
  })

  it('makes no request for an incoming message', async () => {
    handlers.newMessage(incoming())
    await flush()

    expect(getPublicKey).not.toHaveBeenCalled()
    expect(cacheVerifiedPublicKey).toHaveBeenCalledWith(PARTNER_ADDRESS, PARTNER_KEY)
    expect(store.dispatch).toHaveBeenCalledWith('chat/pushNewMessages', [expect.anything()])
  })

  it('makes no request for the echo of an outgoing message', async () => {
    // This is the direction that used to call `getPublicKey` on every cache miss
    handlers.newMessage(outgoing())
    await flush()

    expect(getPublicKey).not.toHaveBeenCalled()
    expect(cacheVerifiedPublicKey).toHaveBeenCalledWith(PARTNER_ADDRESS, PARTNER_KEY)
  })

  it('drops the message when the key does not derive the address, without retrying', async () => {
    cacheVerifiedPublicKey.mockReturnValue(false)

    handlers.newMessage(incoming({ senderPublicKey: OWN_KEY }))
    await flush()

    expect(getPublicKey).not.toHaveBeenCalled()
    expect(store.dispatch).not.toHaveBeenCalled()
  })

  it('falls back to the cache-first lookup only when a node omits the key', async () => {
    // Older nodes may not include `recipientPublicKey`; `getPublicKey` answers from cache when
    // it can, so this stays free in the common case
    getPublicKey.mockResolvedValue(PARTNER_KEY)

    handlers.newMessage(outgoing({ recipientPublicKey: undefined }))
    await flush()

    expect(getPublicKey).toHaveBeenCalledWith(PARTNER_ADDRESS)
    expect(store.dispatch).toHaveBeenCalledWith('chat/pushNewMessages', [expect.anything()])
  })

  it('pushes an incoming direct ADM transfer immediately as registered', () => {
    const transfer = incoming({
      type: 0,
      amount: 10_000_000,
      confirmations: 12,
      height: 123,
      status: 'CONFIRMED',
      asset: undefined,
      senderPublicKey: undefined,
      recipientPublicKey: undefined
    })

    handlers.newMessage(transfer)

    expect(getPublicKey).not.toHaveBeenCalled()
    expect(cacheVerifiedPublicKey).not.toHaveBeenCalled()
    expect(decodeChat).not.toHaveBeenCalled()
    expect(store.dispatch).toHaveBeenCalledWith('chat/pushNewMessages', [
      {
        ...transfer,
        confirmations: 0,
        height: 0,
        status: 'REGISTERED'
      }
    ])
  })

  it('pushes an incoming type 8 ADM transfer immediately as registered', async () => {
    const transfer = incoming({
      amount: 10_000_000,
      confirmations: 12,
      height: 123,
      status: 'CONFIRMED'
    })

    handlers.newMessage(transfer)
    await flush()

    expect(store.dispatch).toHaveBeenCalledWith('chat/pushNewMessages', [
      expect.objectContaining({
        id: transfer.id,
        amount: transfer.amount,
        confirmations: 0,
        height: 0,
        status: 'REGISTERED'
      })
    ])
  })

  it.each([0, 8])('pushes an outgoing type %s ADM transfer echo as registered', async (type) => {
    handlers.newMessage(
      outgoing({ type, amount: 10_000_000, confirmations: 12, height: 123, status: 'CONFIRMED' })
    )
    await flush()

    expect(store.dispatch).toHaveBeenCalledWith('chat/pushNewMessages', [
      expect.objectContaining({
        id: '1',
        amount: 10_000_000,
        confirmations: 0,
        height: 0,
        status: 'REGISTERED'
      })
    ])
  })

  it('forces amount === 0 socket messages to provisional status and does not overwrite existing messages', async () => {
    const msg = incoming({
      id: 'zero-amt-1',
      amount: 0,
      confirmations: 50,
      height: 999_999,
      status: 'CONFIRMED'
    })
    handlers.newMessage(msg)
    await flush()

    expect(store.dispatch).toHaveBeenCalledWith('chat/pushNewMessages', [
      expect.objectContaining({
        id: 'zero-amt-1',
        confirmations: 0,
        height: 0,
        status: 'REGISTERED'
      })
    ])

    store.dispatch.mockClear()
    store.state.chat.chats = {
      [PARTNER_ADDRESS]: {
        messages: [{ id: 'zero-amt-1', type: 'message', status: 'CONFIRMED', confirmations: 3 }]
      }
    }
    handlers.newMessage(msg)
    await flush()
    expect(store.dispatch).not.toHaveBeenCalled()
  })

  it('does not push signal messages into the chat', async () => {
    handlers.newMessage(
      incoming({ asset: { chat: { type: 3, message: 'ff', own_message: 'ee' } } })
    )
    await flush()

    expect(store.dispatch).not.toHaveBeenCalled()
    expect(cacheVerifiedPublicKey).not.toHaveBeenCalled()
    expect(getPublicKey).not.toHaveBeenCalled()
    expect(decodeChat).not.toHaveBeenCalled()
  })
})
