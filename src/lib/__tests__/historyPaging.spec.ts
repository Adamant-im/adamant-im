import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'vuex'

const { admMocks, rootStoreMock } = vi.hoisted(() => ({
  admMocks: {
    get: vi.fn(),
    getSyncedHeight: vi.fn(() => 10_000),
    getTransactionWithCorroboration: vi.fn()
  },
  rootStoreMock: {
    state: { address: '', publicKeys: {} as Record<string, string> },
    getters: { publicKey: (address: string) => rootStoreMock.state.publicKeys[address] },
    commit: vi.fn()
  } as any
}))

vi.mock('@/store', () => ({ default: rootStoreMock }))
vi.mock('@/lib/nodes/adm', () => ({ default: admMocks }))
vi.mock('@/lib/nodes/ipfs/index', () => ({ ipfs: {} }))

import adamant from '@/lib/adamant'
import * as admApi from '@/lib/adamant-api'
import { startNewSession } from '@/lib/accountSession'
import { Transactions } from '@/lib/constants'
import { getRealTimestamp } from '@/lib/chat/helpers/utils/getRealTimestamp'
import chatModule from '@/store/modules/chat'
import admActions from '@/store/modules/adm/adm-actions'
import admMutations from '@/store/modules/adm/adm-mutations'
import getAdmState from '@/store/modules/adm/adm-state'

function deriveAccount(passphrase: string) {
  const keypair = adamant.makeKeypair(adamant.createPassphraseHash(passphrase)) as {
    publicKey: Buffer
    privateKey: Buffer
  }
  return {
    passphrase,
    keypair,
    publicKeyHex: keypair.publicKey.toString('hex'),
    address: adamant.getAddressFromPublicKey(keypair.publicKey)
  }
}

const alice = deriveAccount(
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
)
const bob = deriveAccount(
  'legal winner thank year wave sausage worth useful legal winner thank yellow'
)
const aliceSecond = deriveAccount('zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong')

function sign(tx: Record<string, any>, secondKeypair?: typeof alice.keypair) {
  const signed: Record<string, any> = {
    senderId: alice.address,
    senderPublicKey: alice.publicKeyHex,
    ...tx
  }
  signed.signature = adamant.transactionSign(signed, alice.keypair)
  if (secondKeypair) {
    const hash = (adamant as any).getHash(signed, false, true)
    signed.signSignature = (adamant as any).sign(hash, secondKeypair).toString('hex')
  }
  signed.id = adamant.getTransactionId(signed)
  return signed
}

/** Payments from Alice to Bob, newest first. Their number is also the timestamp and the height */
const paymentsCache = new Map<number, Record<string, any>>()
function payment(index: number) {
  if (!paymentsCache.has(index)) {
    paymentsCache.set(index, {
      ...sign({
        type: Transactions.SEND,
        amount: 100_000_000,
        timestamp: 1_000 + index,
        recipientId: bob.address,
        asset: {}
      }),
      height: index,
      blockId: `block-${index}`,
      confirmations: 3
    })
  }
  return paymentsCache.get(index)!
}
const payments = (newest: number, oldest = 1) =>
  Array.from({ length: newest - oldest + 1 }, (_, i) => payment(newest - i))

type Request = { url: string; params: Record<string, any>; index: number }

/** A network with one list of transactions. `answer` replaces the response of a request */
function createNetwork(initialRows: Record<string, any>[]) {
  const network = {
    rows: initialRows,
    requests: [] as Request[],
    /** Number of the newest rows that the node answering this request does not have yet */
    lag: (_request: Request) => 0,
    answer: (_request: Request): any => undefined
  }

  admMocks.get.mockImplementation(async (url: string, params: Record<string, any>) => {
    const request = { url, params, index: network.requests.length }
    network.requests.push(request)

    const answer = await network.answer(request)
    if (answer) return answer

    const { fromHeight = 0, offset = 0, limit = 100 } = params
    const rows = network.rows
      .slice(network.lag(request))
      .filter(({ height }) => height > fromHeight)
      .slice(offset, offset + limit)
    return { success: true, transactions: rows, nodeTimestamp: 5_000 }
  })

  return network
}

function confirmHeights() {
  admMocks.getTransactionWithCorroboration.mockImplementation(async (id: string) => ({
    transaction: [...paymentsCache.values()].find((tx) => tx.id === id) ?? null,
    isInclusionCorroborated: true
  }))
}

beforeEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  startNewSession()
  admApi.lock()
  admApi.unlock(bob.passphrase)
  rootStoreMock.state.address = bob.address
  rootStoreMock.state.publicKeys = {}
  // A single node: heights are never confirmed
  admMocks.getTransactionWithCorroboration.mockResolvedValue({
    transaction: null,
    isInclusionCorroborated: false
  })
})

describe('ADM payment history', () => {
  function createContext() {
    const state: any = { ...getAdmState(), address: bob.address }
    return {
      state,
      commit: (name: string, payload?: any) => (admMutations as any)[name](state, payload)
    }
  }
  type Context = ReturnType<typeof createContext>

  const loadedIds = ({ state }: Context) => Object.keys(state.transactions).sort()
  const idsOf = (rows: Record<string, any>[]) => rows.map(({ id }) => id).sort()

  async function scrollToBottom(context: Context) {
    for (let i = 0; i < 20 && !context.state.bottomReached; i += 1) {
      await admActions.getOldTransactions(context)
    }
    expect(context.state.bottomReached).toBe(true)
  }

  it.each(['scroll first', 'refresh first'])(
    'loads all payments when new ones arrive between pages: %s',
    async (order) => {
      const network = createNetwork(payments(75))
      const context = createContext()
      await admActions.getNewTransactions(context)

      network.rows = payments(80)
      if (order === 'scroll first') await admActions.getOldTransactions(context)
      await admActions.getNewTransactions(context)
      await scrollToBottom(context)

      expect(loadedIds(context)).toEqual(idsOf(payments(80)))
    }
  )

  it.each([1, 8])(
    'loads all payments when every other page comes from a node that is %i payments behind',
    async (lag) => {
      const network = createNetwork(payments(80))
      network.lag = ({ index }) => (index % 2 ? lag : 0)
      const context = createContext()

      await admActions.getNewTransactions(context)
      await scrollToBottom(context)

      expect(loadedIds(context)).toEqual(idsOf(payments(80)))
    }
  )

  it('does not skip a payment on refresh when the second page comes from a lagging node', async () => {
    const network = createNetwork(payments(30))
    const context = createContext()
    await admActions.getNewTransactions(context)
    await scrollToBottom(context)

    network.rows = payments(90)
    network.requests.length = 0
    network.lag = ({ index }) => (index === 1 ? 1 : 0)
    await admActions.getNewTransactions(context)

    expect(loadedIds(context)).toEqual(idsOf(payments(90)))
  })

  it.each([
    ['an error in a normal response', () => ({ success: false, error: 'Internal error' })],
    ['a response without transactions', () => ({ success: true })],
    ['a failed request', () => Promise.reject(new Error('Request timed out'))]
  ])('continues an unfinished refresh after %s', async (_name, failure) => {
    const network = createNetwork(payments(1))
    const context = createContext()
    await admActions.getNewTransactions(context)
    await scrollToBottom(context)

    network.rows = payments(31)
    network.requests.length = 0
    network.answer = ({ index }) => (index === 1 ? failure() : undefined)
    await expect(admActions.getNewTransactions(context)).rejects.toThrow()
    expect(context.state.areRecentLoading).toBe(false)
    expect(context.state.newTxCatchUp).not.toBeNull()

    await admActions.getNewTransactions(context)
    expect(loadedIds(context)).toEqual(idsOf(payments(31)))
    expect(context.state.newTxCatchUp).toBeNull()
  })

  it('does not take an error on scroll for the end of the history', async () => {
    const network = createNetwork(payments(40))
    const context = createContext()
    await admActions.getNewTransactions(context)

    network.answer = ({ index }) => (index === 1 ? { success: false, error: 'Error' } : undefined)
    await expect(admActions.getOldTransactions(context)).rejects.toThrow()
    expect(context.state.bottomReached).toBe(false)

    await scrollToBottom(context)
    expect(loadedIds(context)).toEqual(idsOf(payments(40)))
  })
})

describe('Chat polling', () => {
  function createChatStore(restored?: Partial<ReturnType<typeof chatModule.state>>) {
    const store = createStore<any>({
      state: { address: bob.address, isOnline: true, options: { useSocketConnection: true } },
      modules: {
        chat: chatModule as any,
        botCommands: { namespaced: true, actions: { reInitCommands() {} } }
      }
    })
    store.commit('chat/setFulfilled', true)
    Object.assign(store.state.chat, restored)
    return store
  }

  const receivedHeights = (store: ReturnType<typeof createChatStore>) =>
    store.getters['chat/messages'](alice.address).map(({ height }: any) => height)
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i)

  /** Chats saved by the previous session and restored after a login with a password */
  const restoredChats = (rows: Record<string, any>[]) => ({
    [alice.address]: {
      messages: rows.map(({ id, timestamp, height }) => ({
        id,
        type: 'ADM',
        senderId: alice.address,
        recipientId: bob.address,
        amount: 100_000_000,
        timestamp: getRealTimestamp(timestamp),
        height,
        status: 'CONFIRMED'
      })),
      numOfNewMessages: 0,
      offset: 0,
      page: 0
    }
  })

  it('reads one page of a long history after a login with a passphrase', async () => {
    const network = createNetwork(payments(230))
    confirmHeights()
    const store = createChatStore()

    await store.dispatch('chat/getNewMessages')

    expect(network.requests).toHaveLength(1)
    expect(receivedHeights(store)).toEqual(range(131, 230))
    expect(store.state.chat.lastMessageHeight).toBe(230)
    expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(0)

    network.rows = payments(232)
    await store.dispatch('chat/getNewMessages')
    expect(network.requests[1].params.fromHeight).toBe(230)
    expect(receivedHeights(store)).toEqual(range(131, 232))
    expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(2)
  })

  it.each([0, 100])(
    'verifies each message once with a single node and the saved height %i',
    async (lastMessageHeight) => {
      const network = createNetwork(payments(230))
      const store = createChatStore({
        lastMessageHeight,
        chats: restoredChats(payments(100, 90)) as any
      })
      const verify = vi.spyOn(adamant, 'verifyTransaction')

      await store.dispatch('chat/getNewMessages')
      expect(receivedHeights(store)).toEqual(expect.arrayContaining(range(101, 230)))

      verify.mockClear()
      network.requests.length = 0
      await store.dispatch('chat/getNewMessages')
      expect(verify).not.toHaveBeenCalled()
      expect(network.requests).toHaveLength(1)
      expect(network.requests[0].params.limit).toBe(25)

      network.rows = payments(231)
      await store.dispatch('chat/getNewMessages')
      expect(verify).toHaveBeenCalledTimes(1)
      expect(receivedHeights(store)).toContain(231)
      expect(store.state.chat.lastMessageHeight).toBe(lastMessageHeight)
      verify.mockRestore()
    }
  )

  it('marks messages received while the app was closed as unread, but not the older history', async () => {
    createNetwork(payments(60))
    const store = createChatStore({
      lastMessageHeight: 0,
      chats: restoredChats(payments(57, 55)) as any
    })

    await store.dispatch('chat/getNewMessages')

    expect(receivedHeights(store)).toEqual(range(1, 60))
    expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(3)
  })

  it('shows the received pages and continues after an error on the next page', async () => {
    const network = createNetwork(payments(350))
    confirmHeights()
    const store = createChatStore({
      lastMessageHeight: 100,
      chats: restoredChats(payments(100)) as any
    })
    network.answer = ({ index }) => (index === 1 ? { success: false, error: 'Error' } : undefined)

    await expect(store.dispatch('chat/getNewMessages')).rejects.toThrow()
    expect(receivedHeights(store)).toEqual([...range(1, 100), ...range(251, 350)])
    expect(store.state.chat.lastMessageHeight).toBe(100)

    network.rows = payments(352)
    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toEqual(range(1, 352))
    expect(store.state.chat.lastMessageHeight).toBe(352)
    expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(252)
  })

  it('shows messages before the height is confirmed and checks it once per poll', async () => {
    vi.useFakeTimers()
    const network = createNetwork(payments(350))
    admMocks.getTransactionWithCorroboration.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ transaction: null, isInclusionCorroborated: false }), 4_000)
        )
    )
    const store = createChatStore({
      lastMessageHeight: 100,
      chats: restoredChats(payments(100)) as any
    })

    const poll = store.dispatch('chat/getNewMessages')
    await vi.advanceTimersByTimeAsync(0)
    expect(receivedHeights(store)).toEqual(range(1, 350))
    await vi.advanceTimersByTimeAsync(4_000)
    await poll
    expect(admMocks.getTransactionWithCorroboration).toHaveBeenCalledTimes(1)
    expect(network.requests).toHaveLength(3)

    // The same height is not checked by every poll, but it is not forgotten either
    await store.dispatch('chat/getNewMessages')
    expect(admMocks.getTransactionWithCorroboration).toHaveBeenCalledTimes(1)
    confirmHeights()
    await vi.advanceTimersByTimeAsync(60_000)
    await store.dispatch('chat/getNewMessages')
    expect(store.state.chat.lastMessageHeight).toBe(350)
  })

  it('receives a message again when its second public key becomes available', async () => {
    const registration = sign({
      type: Transactions.SIGNATURE,
      amount: 0,
      timestamp: 1,
      asset: { signature: { publicKey: aliceSecond.publicKeyHex } }
    })
    const secondSigned = {
      ...sign(
        {
          type: Transactions.SEND,
          amount: 100_000_000,
          timestamp: 1_101,
          recipientId: bob.address,
          asset: {}
        },
        aliceSecond.keypair
      ),
      height: 101
    }
    const network = createNetwork([payment(102), secondSigned, payment(100)])
    confirmHeights()
    let isRegistrationAvailable = false
    network.answer = ({ url }) => {
      if (url !== '/api/transactions') return undefined
      if (!isRegistrationAvailable) throw new Error('Request timed out')
      return { success: true, transactions: [registration] }
    }
    const store = createChatStore({
      lastMessageHeight: 100,
      chats: restoredChats([payment(100)]) as any
    })

    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toEqual([100, 102])
    expect(store.state.chat.lastMessageHeight).toBe(100)

    isRegistrationAvailable = true
    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toEqual([100, 101, 102])
    expect(store.state.chat.lastMessageHeight).toBe(102)
  })
})
