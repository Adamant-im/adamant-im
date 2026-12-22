import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'vuex'
import { defineComponent, h } from 'vue'
import { shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'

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
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ replace: vi.fn() })
}))

import adamant from '@/lib/adamant'
import * as admApi from '@/lib/adamant-api'
import { startNewSession } from '@/lib/accountSession'
import { Transactions } from '@/lib/constants'
import { getRealTimestamp } from '@/lib/chat/helpers/utils/getRealTimestamp'
import Chat from '@/components/Chat/Chat.vue'
import chatModule from '@/store/modules/chat'
import admActions from '@/store/modules/adm/adm-actions'
import admMutations from '@/store/modules/adm/adm-mutations'
import getAdmState from '@/store/modules/adm/adm-state'

// The tests sign and verify hundreds of real transactions, which takes long on a slow machine
vi.setConfig({ testTimeout: 30_000 })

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

const signedTransfer = (
  index: number,
  secondKeypair?: typeof alice.keypair,
  tx = {}
): Record<string, any> => ({
  ...sign(
    {
      type: Transactions.SEND,
      amount: 100_000_000 + index,
      timestamp: 1_000 + index,
      recipientId: bob.address,
      asset: {},
      ...tx
    },
    secondKeypair
  ),
  height: index
})

/** Payments of which every four have the same timestamp */
const equalTimeCache = new Map<number, Record<string, any>>()
function paymentWithEqualTime(index: number) {
  if (!equalTimeCache.has(index)) {
    const timestamp = 1_000 + Math.ceil(index / 4)
    equalTimeCache.set(index, signedTransfer(index, undefined, { timestamp }))
  }
  return equalTimeCache.get(index)!
}

const secondKeyRegistration = sign({
  type: Transactions.SIGNATURE,
  amount: 0,
  timestamp: 1,
  asset: { signature: { publicKey: aliceSecond.publicKeyHex } }
})

type Account = typeof alice
function encryptedMessage(sender: Account, recipient: Account, text: string, index: number) {
  const { message, nonce } = adamant.encodeMessage(
    text,
    recipient.publicKeyHex,
    sender.keypair.privateKey
  ) as any
  const transaction: Record<string, any> = {
    type: Transactions.CHAT_MESSAGE,
    amount: 0,
    timestamp: 1_000 + index,
    senderId: sender.address,
    senderPublicKey: sender.publicKeyHex,
    recipientId: recipient.address,
    asset: { chat: { message, own_message: nonce, type: 1 } }
  }
  transaction.signature = adamant.transactionSign(transaction, sender.keypair)
  transaction.id = adamant.getTransactionId(transaction)
  return transaction
}

/** Answers requests for the second public key of Alice. They fail until it becomes available */
function createSecondKeyAnswer() {
  const secondKey = {
    isAvailable: false,
    answer: ({ params }: Request) => {
      if (params['and:type'] !== Transactions.SIGNATURE) return undefined
      if (!secondKey.isAvailable) throw new Error('Request timed out')
      return { success: true, transactions: [secondKeyRegistration] }
    }
  }
  return secondKey
}

type Request = { url: string; params: Record<string, any>; index: number }

/** A network with one list of transactions. `answer` replaces the response of a request */
function createNetwork(initialRows: Record<string, any>[]) {
  const network = {
    rows: initialRows,
    requests: [] as Request[],
    /** In which order the node returns rows with the same timestamp */
    order: (_request: Request): 'direct' | 'reversed' => 'direct',
    /** Number of the newest rows that the node answering this request does not have yet */
    lag: (_request: Request) => 0,
    /** IDs of other rows that this node does not have yet */
    lacks: (_request: Request): string[] => [],
    answer: (_request: Request): any => undefined
  }

  admMocks.get.mockImplementation(async (url: string, params: Record<string, any>) => {
    const request = { url, params, index: network.requests.length }
    network.requests.push(request)

    const answer = await network.answer(request)
    if (answer) return answer

    const { fromHeight = 0, offset = 0, limit = 100 } = params
    const direction = network.order(request) === 'direct' ? 1 : -1
    const list = network.rows
      .slice(network.lag(request))
      .filter(({ id, height }) => height > fromHeight && !network.lacks(request).includes(id))
      .sort((a, b) => b.timestamp - a.timestamp || (b.height - a.height) * direction)
    const rows = list.slice(offset, offset + limit)
    const field = url.startsWith('/api/chatrooms/') ? 'messages' : 'transactions'
    return { success: true, count: list.length, [field]: rows, nodeTimestamp: 5_000 }
  })

  return network
}

function confirmHeights(getRows: () => Record<string, any>[] = () => [...paymentsCache.values()]) {
  admMocks.getTransactionWithCorroboration.mockImplementation(async (id: string) => ({
    transaction: getRows().find((tx) => tx.id === id) ?? null,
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

  it('loads payments that arrive while a refresh is interrupted', async () => {
    const network = createNetwork(payments(10))
    const context = createContext()
    await admActions.getNewTransactions(context)

    network.rows = payments(60)
    network.requests.length = 0
    network.answer = ({ index }) => (index === 1 ? { success: false, error: 'Error' } : undefined)
    await expect(admActions.getNewTransactions(context)).rejects.toThrow()

    network.rows = payments(80)
    await admActions.getNewTransactions(context)
    expect(loadedIds(context)).toEqual(idsOf(payments(80)))
  })

  it.each([1, 5, 8])(
    'loads all payments if some nodes are %i payments behind and order equal times differently',
    async (lag) => {
      const rows = (newest: number) =>
        Array.from({ length: newest }, (_, i) => paymentWithEqualTime(newest - i))
      const network = createNetwork(rows(75))
      network.lag = ({ index }) => (index % 2 ? lag : 0)
      network.order = ({ index }) => (index % 2 ? 'reversed' : 'direct')
      const context = createContext()

      await admActions.getNewTransactions(context)
      await admActions.getOldTransactions(context)
      network.rows = rows(110)
      await admActions.getNewTransactions(context)
      await scrollToBottom(context)
      network.lag = () => 0
      await admActions.getNewTransactions(context)

      expect(loadedIds(context)).toEqual(idsOf(rows(110)))
    }
  )

  it.each([
    [65, 30],
    [65, 35],
    [400, 300]
  ])(
    'finds the end of %i payments if %i new ones arrive before scrolling and are then refreshed',
    async (known, added) => {
      const network = createNetwork(payments(known))
      const context = createContext()
      await admActions.getNewTransactions(context)
      await admActions.getOldTransactions(context)

      network.rows = payments(known + added)
      await admActions.getOldTransactions(context)
      await admActions.getNewTransactions(context)
      for (let i = 0; i < 40 && !context.state.bottomReached; i += 1) {
        await admActions.getOldTransactions(context)
      }

      expect(loadedIds(context)).toEqual(idsOf(payments(known + added)))
    }
  )

  it.each([
    [60, 45],
    [60, 50],
    [60, 60],
    [100, 100]
  ])(
    'leaves no hole after %i payments if %i new ones arrive before the first scroll',
    async (known, added) => {
      const network = createNetwork(payments(known))
      const context = createContext()
      await admActions.getNewTransactions(context)

      network.rows = payments(known + added)
      await admActions.getOldTransactions(context)
      await admActions.getNewTransactions(context)
      await scrollToBottom(context)

      expect(loadedIds(context)).toEqual(idsOf(payments(known + added)))
    }
  )

  it('does not take the list of a lagging node for the whole history', async () => {
    const network = createNetwork(payments(10))
    const context = createContext()
    await admActions.getNewTransactions(context)

    network.rows = payments(40)
    network.requests.length = 0
    network.lag = ({ index }) => (index > 0 ? 30 : 0)
    await admActions.getNewTransactions(context)
    await admActions.getOldTransactions(context)
    expect(context.state.bottomReached).toBe(false)

    network.lag = () => 0
    await admActions.getNewTransactions(context)
    await scrollToBottom(context)
    expect(loadedIds(context)).toEqual(idsOf(payments(40)))
  })

  it.each([22, 23, 24, 43])(
    'loads a payment that got into a block late if %i newer ones follow it',
    async (added) => {
      const late: Record<string, any> = {
        ...signedTransfer(48, undefined, { timestamp: 1_047 }),
        height: 50
      }
      const known = payments(49)
      const network = createNetwork(known)
      const context = createContext()
      await admActions.getNewTransactions(context)
      await scrollToBottom(context)

      network.rows = [...payments(50 + added, 51), late, ...known]
      await admActions.getNewTransactions(context)

      expect(loadedIds(context)).toEqual(idsOf(network.rows))
    }
  )

  it('reads new payments again if a page came from a node without the last block', async () => {
    const late: Record<string, any> = {
      ...signedTransfer(53, undefined, { timestamp: 1_053 }),
      height: 110
    }
    const network = createNetwork(payments(50))
    const context = createContext()
    await admActions.getNewTransactions(context)
    await scrollToBottom(context)

    network.rows = [...payments(109, 54), late, ...payments(52)]
    network.requests.length = 0
    network.lacks = ({ index }) => (index > 0 ? [late.id, payment(109).id] : [])
    await admActions.getNewTransactions(context)
    expect(loadedIds(context)).not.toContain(late.id)
    expect(loadedIds(context)).toContain(payment(109).id)

    network.lacks = () => []
    await admActions.getNewTransactions(context)
    expect(loadedIds(context)).toEqual(idsOf(network.rows))
  })

  it('shows a payment after its second public key becomes available', async () => {
    const secondKey = createSecondKeyAnswer()
    const secondSigned = signedTransfer(31, aliceSecond.keypair)
    const forged = signedTransfer(32, bob.keypair)
    const network = createNetwork([...payments(70, 33), forged, secondSigned, ...payments(30)])
    network.answer = secondKey.answer
    const context = createContext()

    await admActions.getNewTransactions(context)
    await scrollToBottom(context)
    // The other payments do not wait for it
    expect(loadedIds(context)).toEqual(idsOf([...payments(70, 33), ...payments(30)]))

    secondKey.isAvailable = true
    await admActions.getNewTransactions(context)
    expect(loadedIds(context)).toEqual(idsOf([...payments(70, 33), secondSigned, ...payments(30)]))
    expect(context.state.postponedTransactions).toEqual([])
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

function createChatStore(restored?: Partial<ReturnType<typeof chatModule.state>>) {
  const store = createStore<any>({
    state: { address: bob.address, isOnline: true, options: { useSocketConnection: true } },
    modules: {
      chat: chatModule as any,
      nodes: { namespaced: true, getters: { adm: () => [] } },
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

/** State saved by the previous session and restored after a login with a password */
const restoredState = (rows: Record<string, any>[]): any => ({
  syncedTimestamp: getRealTimestamp(Math.max(...rows.map(({ timestamp }) => timestamp))),
  chats: {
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
  }
})

describe('Chat polling', () => {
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
        ...restoredState(payments(100, 90))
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
      ...restoredState(payments(57, 40))
    })

    await store.dispatch('chat/getNewMessages')

    expect(receivedHeights(store)).toEqual(range(1, 60))
    expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(3)
  })

  it.each([0, 57])(
    'marks offline messages as unread once when previews are loaded first, saved height %i',
    async (lastMessageHeight) => {
      const network = createNetwork(payments(60))
      network.answer = ({ url }) =>
        url.startsWith('/api/chatrooms/')
          ? {
              success: true,
              count: 1,
              chats: [{ lastTransaction: { ...payment(60), signature: undefined } }]
            }
          : undefined
      const store = createChatStore({
        lastMessageHeight,
        ...restoredState(payments(57, 40))
      })

      await store.dispatch('chat/loadChats')
      await store.dispatch('chat/getNewMessages')

      expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(3)
    }
  )

  it('shows the received pages and continues after an error on the next page', async () => {
    const network = createNetwork(payments(350))
    confirmHeights()
    const store = createChatStore({
      lastMessageHeight: 100,
      ...restoredState(payments(100))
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
      ...restoredState(payments(100))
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
    const secondKey = createSecondKeyAnswer()
    const secondSigned = signedTransfer(101, aliceSecond.keypair)
    const forged = signedTransfer(99, bob.keypair)
    const network = createNetwork([payment(102), secondSigned, payment(100), forged])
    network.answer = secondKey.answer
    confirmHeights()
    const store = createChatStore({ lastMessageHeight: 98, ...restoredState([payment(98)]) })

    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toEqual([98, 100, 102])
    // The other ones do not wait for it
    expect(store.state.chat.lastMessageHeight).toBe(102)
    expect(store.state.chat.syncedTimestamp).toBe(getRealTimestamp(1_102))
    // The forged one cannot be told from it without the key
    expect(store.state.chat.postponedMessages).toHaveLength(2)

    secondKey.isAvailable = true
    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toEqual([98, 100, 101, 102])
    expect(store.state.chat.postponedMessages).toEqual([])
    expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(3)
  })

  it.each([
    ['an error in a normal response', () => ({ success: false, error: 'Internal error' })],
    ['a failed request', () => Promise.reject(new Error('Request timed out'))],
    ['a key of another account', () => ({ success: true, publicKey: aliceSecond.publicKeyHex })]
  ])('does not lose an outgoing message if the key request returns %s', async (_name, failure) => {
    const outgoing = {
      ...encryptedMessage(bob, alice, 'sent from another device', 101),
      height: 101
    }
    const network = createNetwork([payment(102), outgoing])
    let isKeyAvailable = false
    network.answer = ({ url }) => {
      if (url !== '/api/accounts/getPublicKey') return undefined
      return isKeyAvailable ? { success: true, publicKey: alice.publicKeyHex } : failure()
    }
    confirmHeights()
    const store = createChatStore({ lastMessageHeight: 100, ...restoredState([payment(100)]) })

    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toEqual([100, 102])
    expect(store.state.chat.postponedMessages).toHaveLength(1)

    isKeyAvailable = true
    await store.dispatch('chat/getNewMessages')
    const messages = store.getters['chat/messages'](alice.address)
    expect(messages.map(({ height }: any) => height)).toEqual([100, 101, 102])
    expect(messages[1].message).toBe('sent from another device')
    expect(store.state.chat.postponedMessages).toEqual([])
  })

  it('does not mark older messages as unread if polling reads past the received page', async () => {
    // All of them are signed within 12 seconds
    const rows = Array.from({ length: 140 }, (_, i) => 140 - i).map((index) =>
      signedTransfer(index, undefined, { timestamp: 1_000 + Math.floor((index * 12) / 140) })
    )
    const network = createNetwork(rows)
    const store = createChatStore({
      chats: { [alice.address]: { ...restoredState([rows[0]]).chats[alice.address] } }
    })
    store.state.chat.chats[alice.address].messages[0].isSignatureVerified = false

    await store.dispatch('chat/getNewMessages')
    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toHaveLength(140)
    expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(0)

    network.rows = [signedTransfer(141), ...rows]
    await store.dispatch('chat/getNewMessages')
    expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(1)
  })

  it.each([
    ['an empty list', 140],
    ['a list without the received messages', 130]
  ])('does not mark older messages as unread after %s from a lagging node', async (_name, lag) => {
    // The newest 25 are signed within 12 seconds, so that polling reads past them
    const rows = Array.from({ length: 140 }, (_, i) => 140 - i).map((index) =>
      signedTransfer(index, undefined, {
        timestamp: index > 115 ? 5_000 + Math.floor((index - 116) / 3) : 1_000 + index
      })
    )
    const network = createNetwork(rows)
    const store = createChatStore({
      chats: { [alice.address]: { ...restoredState([rows[0]]).chats[alice.address] } }
    })
    store.state.chat.chats[alice.address].messages[0].isSignatureVerified = false
    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toHaveLength(100)

    network.lag = () => lag
    await store.dispatch('chat/getNewMessages')
    network.lag = () => 0
    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store).length).toBeGreaterThan(100)
    expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(0)

    network.rows = [{ ...signedTransfer(141, undefined, { timestamp: 6_000 }) }, ...rows]
    await store.dispatch('chat/getNewMessages')
    expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(1)
  })

  describe('with nodes that lag by a block', () => {
    /** Signs messages with the numbers `from` to `to` that got into the block `height` */
    const block = (height: number, from: number, to: number): Record<string, any>[] =>
      range(from, to)
        .reverse()
        .map((index) => ({ ...payment(index), height }))
    const receivedIds = (store: ReturnType<typeof createChatStore>) =>
      store.getters['chat/messages'](alice.address)
        .map(({ id }: any) => id)
        .sort()
    const idsOf = (rows: Record<string, any>[]) => rows.map(({ id }) => id).sort()

    /** A session that has already received everything up to the height 100 */
    async function startPolling(rows = payments(100)) {
      const network = createNetwork(rows)
      confirmHeights(() => network.rows)
      const height = Math.max(...rows.map((row) => row.height))
      const store = createChatStore({ lastMessageHeight: height, ...restoredState(rows) })
      await store.dispatch('chat/getNewMessages')
      network.requests.length = 0
      return { network, store, poll: () => store.dispatch('chat/getNewMessages') }
    }

    it('receives the previous block if the next page comes from a node without the last one', async () => {
      const { network, store, poll } = await startPolling()
      network.rows = [...block(102, 103, 127), ...block(101, 101, 102), ...payments(100)]
      network.lag = ({ index }) => (index > 0 ? 25 : 0)

      await poll()
      await poll()
      expect(store.state.chat.lastMessageHeight).toBe(100)

      network.lag = () => 0
      await poll()
      expect(store.state.chat.lastMessageHeight).toBe(102)
      expect(receivedIds(store)).toEqual(idsOf(network.rows))
    })

    it('keeps an unfinished poll if the next answer is an empty list', async () => {
      const { network, store, poll } = await startPolling()
      network.rows = [...block(102, 121, 140), ...block(101, 101, 120), ...payments(100)]
      network.answer = ({ index }) => (index === 1 ? { success: false, error: 'Error' } : undefined)

      await expect(poll()).rejects.toThrow()
      network.lag = () => 40
      await poll()
      expect(store.state.chat.lastMessageHeight).toBe(100)

      network.lag = () => 0
      await poll()
      expect(store.state.chat.lastMessageHeight).toBe(102)
      expect(receivedIds(store)).toEqual(idsOf(network.rows))
      expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(40)
    })

    it.each([22, 30, 60, 100, 250])(
      'does not raise the height above a message that a page lacks, %i new messages',
      async (added) => {
        const { network, store, poll } = await startPolling(payments(50))
        // Signed early, but got into the last block
        const newest = 50 + added
        const late: Record<string, any> = { ...payment(53), height: newest }
        network.rows = [...payments(newest, 54), late, ...payments(52)]
        const lastBlock = [late.id, payment(newest).id, payment(newest - 1).id]
        network.lacks = ({ index }) => (index > 0 ? lastBlock : [])

        await poll()
        const isOnePage = added < 25
        expect(store.state.chat.lastMessageHeight).toBe(isOnePage ? newest : 50)
        expect(receivedIds(store).includes(late.id)).toBe(isOnePage)

        network.lacks = () => []
        await poll()
        expect(store.state.chat.lastMessageHeight).toBe(newest)
        expect(receivedIds(store)).toEqual(idsOf(network.rows))
      }
    )

    it('raises the height at once if only late messages are in the last block', async () => {
      const { network, store, poll } = await startPolling(payments(50))
      network.rows = [...block(151, 61, 150), ...block(152, 51, 60), ...payments(50)]

      await poll()
      expect(store.state.chat.lastMessageHeight).toBe(151)
      expect(receivedIds(store)).toEqual(idsOf(network.rows))
      await poll()
      expect(store.state.chat.lastMessageHeight).toBe(152)
    })

    it('receives a late message after a restart without a saved height', async () => {
      const late: Record<string, any> = { ...payment(53), height: 250 }
      const network = createNetwork([...payments(250, 54), late, ...payments(52)])
      network.lacks = ({ index }) => (index > 0 ? [late.id, payment(250).id] : [])
      confirmHeights()
      const store = createChatStore({ lastMessageHeight: 0, ...restoredState(payments(50)) })

      await store.dispatch('chat/getNewMessages')
      expect(store.state.chat.lastMessageHeight).toBe(0)
      expect(store.state.chat.syncedTimestamp).toBe(getRealTimestamp(1_050))

      network.lacks = () => []
      await store.dispatch('chat/getNewMessages')
      expect(store.state.chat.lastMessageHeight).toBe(250)
      expect(receivedIds(store)).toEqual(idsOf(network.rows))
      expect(store.getters['chat/numOfNewMessages'](alice.address)).toBe(200)
    })
  })

  it('receives messages past the limit of one poll while the second public key is unavailable', async () => {
    const secondKey = createSecondKeyAnswer()
    const network = createNetwork([
      ...payments(1_050, 1_041),
      signedTransfer(1_040, aliceSecond.keypair),
      ...payments(1_039)
    ])
    network.answer = secondKey.answer
    const store = createChatStore({ lastMessageHeight: 1, ...restoredState([payment(1)]) })

    for (let poll = 0; poll < 3; poll += 1) await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toHaveLength(1_049)
    expect(receivedHeights(store)).not.toContain(1_040)

    secondKey.isAvailable = true
    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toHaveLength(1_050)
  })

  it('keeps a chat in the list if the second signature of its last message cannot be checked', async () => {
    const secondKey = createSecondKeyAnswer()
    const secondSigned = signedTransfer(7, aliceSecond.keypair)
    const network = createNetwork([secondSigned])
    network.answer = (request) =>
      request.url === `/api/chatrooms/${bob.address}`
        ? { success: true, count: 1, chats: [{ lastTransaction: secondSigned }] }
        : secondKey.answer(request)
    const store = createChatStore({ isFulfilled: false })

    await store.dispatch('chat/loadChats')
    const preview = store.getters['chat/messages'](alice.address)[0]
    // Not a payment until it is verified
    expect(preview).toMatchObject({ id: secondSigned.id, isSignatureVerified: false, amount: 0 })

    secondKey.isAvailable = true
    await store.dispatch('chat/getNewMessages')
    const messages = store.getters['chat/messages'](alice.address)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ type: 'ADM', amount: secondSigned.amount })
  })

  it('loads the chat list again after an error in a normal response', async () => {
    vi.useFakeTimers()
    const network = createNetwork([])
    network.answer = ({ index }) =>
      index === 0
        ? { success: false, error: 'Internal error' }
        : { success: true, count: 1, chats: [{ lastTransaction: payment(5) }] }
    const store = createChatStore({ isFulfilled: false })

    await store.dispatch('chat/loadChats')
    expect(store.state.chat.isFulfilled).toBe(false)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(store.state.chat.isFulfilled).toBe(true)
    expect(receivedHeights(store)).toEqual([5])
  })
})

describe('Chat history', () => {
  /** Opens the chat and scrolls to its start. Failed requests are repeated like in Chat.vue */
  async function openChat(store: ReturnType<typeof createChatStore>, maxErrors = 0) {
    let errors = 0
    for (let i = 0; i < 20; i += 1) {
      if (store.getters['chat/chatOffset'](alice.address) === -1) return
      try {
        await store.dispatch('chat/getChatRoomMessages', { contactId: alice.address })
      } catch (error) {
        errors += 1
        if (errors > maxErrors) throw error
      }
    }
  }
  const createStoreWithChat = () => {
    const store = createChatStore()
    store.commit('chat/createEmptyChat', alice.address)
    return store
  }

  it.each([
    ['an error in a normal response', () => ({ success: false, error: 'Internal error' })],
    ['a response without messages', () => ({ success: true })],
    ['a failed request', () => Promise.reject(new Error('Request timed out'))]
  ])('does not take %s for the start of the chat', async (_name, failure) => {
    const network = createNetwork(payments(70))
    let failingRequest = 0
    network.answer = ({ index }) => (index === failingRequest ? failure() : undefined)
    const store = createStoreWithChat()

    await expect(openChat(store)).rejects.toThrow()
    expect(store.getters['chat/chatOffset'](alice.address)).toBe(0)

    // The next request succeeds, and the one after it fails: received messages are kept
    failingRequest = 2
    await expect(openChat(store)).rejects.toThrow()
    expect(receivedHeights(store)).toEqual(range(46, 70))

    failingRequest = -1
    await openChat(store)
    expect(receivedHeights(store)).toEqual(range(1, 70))
  })

  it('requests a message again if its second signature could not be checked', async () => {
    const secondKey = createSecondKeyAnswer()
    const network = createNetwork([
      signedTransfer(4, bob.keypair),
      payment(3),
      signedTransfer(2, aliceSecond.keypair),
      payment(1)
    ])
    network.answer = secondKey.answer
    const store = createStoreWithChat()

    await expect(openChat(store)).rejects.toThrow()
    expect(receivedHeights(store)).toEqual([1, 3])
    expect(store.getters['chat/chatOffset'](alice.address)).toBe(0)

    secondKey.isAvailable = true
    await openChat(store)
    // The one with a wrong second signature is dropped
    expect(receivedHeights(store).sort()).toEqual([1, 2, 3])
    expect(store.getters['chat/chatOffset'](alice.address)).toBe(-1)
  })

  it.each([1, 5, 8])(
    'loads the whole chat if some nodes are %i messages behind and order equal times differently',
    async (lag) => {
      const rows = Array.from({ length: 90 }, (_, i) => 90 - i).map((index) =>
        signedTransfer(index, undefined, { timestamp: 1_000 + Math.ceil(index / 3) })
      )
      const network = createNetwork(rows)
      network.lag = ({ index }) => (index % 2 ? lag : 0)
      network.order = ({ index }) => (index % 2 ? 'reversed' : 'direct')
      const store = createStoreWithChat()

      await openChat(store)

      expect(receivedHeights(store).sort((a: number, b: number) => a - b)).toEqual(range(1, 90))
    }
  )
})

describe('Room history', () => {
  it('does not take the short list of a lagging node for the start of the chat', async () => {
    const network = createNetwork(payments(40))
    const first = await admApi.getChatRoomMessages(alice.address, bob.address)
    const next = () =>
      admApi.getChatRoomMessages(alice.address, bob.address, { offset: first.lastOffset }, false, {
        oldestTimestamp: first.oldestTimestamp
      })

    network.lag = () => 30
    await expect(next()).rejects.toThrow()

    network.lag = () => 0
    const { messages } = await next()
    expect(messages.map(({ height }: any) => height)).toEqual(expect.arrayContaining(range(1, 15)))
  })
})

describe('Chat view', () => {
  const AChatStub = defineComponent({
    props: ['messages', 'loading'],
    emits: ['scroll:top', 'scroll:bottom', 'scroll'],
    setup(_props, { expose }) {
      expose({
        maintainScrollPosition() {},
        scrollToBottom() {},
        isScrolledToBottom: () => true
      })
      return () => h('div')
    }
  })

  /** Opens the chat with Alice. The first page is requested at once */
  async function openChatView(isNodeOnline = true) {
    const nodes = { adm: [{ status: isNodeOnline ? 'online' : 'offline' }] }
    const store = createStore<any>({
      state: {
        address: bob.address,
        isOnline: true,
        balance: 1,
        options: { useSocketConnection: true, sendMessageOnEnter: true },
        notification: { desktopActivateClickCount: 0 },
        publicKeys: { [alice.address]: alice.publicKeyHex }
      },
      getters: { isAccountNew: () => () => false },
      modules: {
        chat: chatModule as any,
        nodes: {
          namespaced: true,
          state: () => nodes,
          getters: { adm: (state) => state.adm },
          mutations: {
            setStatus(state, status) {
              state.adm = [{ status }]
            }
          }
        },
        partners: { namespaced: true, getters: { displayName: () => () => '' } },
        draftMessage: {
          namespaced: true,
          getters: { draftMessage: () => () => '', draftReplyTold: () => () => '' }
        },
        botCommands: { namespaced: true, actions: { reInitCommands() {} } }
      }
    })
    store.commit('chat/createEmptyChat', alice.address)
    store.commit('chat/setFulfilled', true)

    const pinia = createPinia()
    setActivePinia(pinia)
    const wrapper = shallowMount(Chat, {
      props: { partnerId: alice.address },
      global: {
        plugins: [store, pinia, createI18n({ legacy: false, locale: 'en', missingWarn: false })],
        stubs: { AChat: AChatStub, VCard: { template: '<div><slot /></div>' } }
      }
    })
    const chat = wrapper.findComponent(AChatStub)
    const scrollToTop = async () => {
      chat.vm.$emit('scroll:top')
      await vi.advanceTimersByTimeAsync(0)
    }
    await vi.advanceTimersByTimeAsync(0)
    return { wrapper, store, chat, scrollToTop }
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  it.each([
    ['an error in a normal response', () => ({ success: false, error: 'Internal error' })],
    ['a failed request', () => Promise.reject(new Error('Request timed out'))]
  ])('loads the rest of the history after %s on a later page', async (_name, failure) => {
    const network = createNetwork(payments(115))
    const { wrapper, store, chat, scrollToTop } = await openChatView()
    await scrollToTop()
    const shownCount = receivedHeights(store).length
    expect(shownCount).toBeGreaterThan(25)
    expect(chat.props('loading')).toBe(false)

    let failures = 0
    network.answer = () => (failures++ < 2 ? failure() : undefined)
    await scrollToTop()
    // Scrolling does not repeat the request while the retry is scheduled
    await scrollToTop()
    expect(failures).toBe(1)
    expect(chat.props('loading')).toBe(true)

    // The first retry fails as well
    await vi.advanceTimersByTimeAsync(5_000)
    expect(failures).toBe(2)
    expect(chat.props('loading')).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(receivedHeights(store).length).toBeGreaterThan(shownCount)
    expect(chat.props('loading')).toBe(false)

    for (let i = 0; i < 5; i += 1) await scrollToTop()
    expect(receivedHeights(store)).toEqual(range(1, 115))

    const requestCount = network.requests.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(network.requests).toHaveLength(requestCount)
    wrapper.unmount()
  })

  it('loads the rest of the history when the nodes are online again', async () => {
    const network = createNetwork(payments(115))
    const { wrapper, store, chat, scrollToTop } = await openChatView()

    store.commit('nodes/setStatus', 'offline')
    network.answer = () => Promise.reject(new Error('Network Error'))
    await scrollToTop()
    const shownCount = receivedHeights(store).length
    expect(chat.props('loading')).toBe(true)

    network.answer = () => undefined
    store.commit('nodes/setStatus', 'online')
    await vi.advanceTimersByTimeAsync(0)
    expect(receivedHeights(store).length).toBeGreaterThan(shownCount)
    expect(chat.props('loading')).toBe(false)
    wrapper.unmount()
  })

  it.each(['before', 'after'])(
    'does not repeat a failed request in a closed chat: closed %s the failure',
    async (moment) => {
      const network = createNetwork(payments(115))
      const { wrapper, scrollToTop } = await openChatView()
      let fail = (_error: Error) => {}
      network.answer = () => new Promise((_resolve, reject) => (fail = reject))
      await scrollToTop()

      if (moment === 'before') wrapper.unmount()
      fail(new Error('Request timed out'))
      await vi.advanceTimersByTimeAsync(0)
      if (moment === 'after') wrapper.unmount()

      const requestCount = network.requests.length
      await vi.advanceTimersByTimeAsync(60_000)
      expect(network.requests).toHaveLength(requestCount)
    }
  )
})
