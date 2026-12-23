import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'vuex'

const { stores, getChats, retryPostponedChats, confirmChatHeight, rootStoreMock } = vi.hoisted(
  () => ({
    stores: {
      chatList: new Map<string, any>(),
      common: new Map<string, any>(),
      security: new Map<string, any>()
    } as Record<string, Map<string, any>>,
    getChats: vi.fn(),
    retryPostponedChats: vi.fn(),
    confirmChatHeight: vi.fn(),
    rootStoreMock: { state: { password: 'ab'.repeat(32) } }
  })
)

vi.mock('@/store', () => ({ default: rootStoreMock }))
vi.mock('@/router', () => ({ router: { push: vi.fn() } }))
vi.mock('@/lib/idb/passwordKdf', () => ({ loadPasswordKdfDescriptor: () => ({ v: 1 }) }))
vi.mock('@/lib/idb/db', () => ({
  default: Promise.resolve({
    transaction: (storeName: string) => ({
      objectStore: () => ({
        getAll: async () => [...stores[storeName].values()],
        put: (record: any) => stores[storeName].set(record.name, record),
        delete: (key: string) => stores[storeName].delete(key),
        clear: () => stores[storeName].clear()
      }),
      done: Promise.resolve()
    })
  })
}))
vi.mock('@/lib/adamant-api', () => ({
  getChats,
  retryPostponedChats,
  confirmChatHeight
}))

vi.unmock('@/lib/idb')
vi.unmock('@/lib/idb/state')
vi.unmock('@/lib/idb/crypto')
vi.unmock('@/lib/idb/stores/Chats')
vi.unmock('@/lib/idb/stores/Modules')
vi.unmock('@/lib/idb/stores/Security')

import { Chats, Modules } from '@/lib/idb'
import { readPersistedState, saveState } from '@/lib/idb/state'
import { startNewSession } from '@/lib/accountSession'
import { getRealTimestamp } from '@/lib/chat/helpers/utils/getRealTimestamp'
import chatModule from '@/store/modules/chat'
import { generateAdamantChats } from '@/store/modules/chat/utils/generateAdamantChats'
import indexedDbPlugin from './indexedDb'

const ALICE = 'U1000000000000000001'
const BOB = 'U1000000000000000002'

const message = (height: number) => ({
  id: String(height),
  type: 0,
  senderId: ALICE,
  recipientId: BOB,
  amount: 100_000_000,
  // The first hundred is much older than the rest
  timestamp: height < 100 ? height : 1_000 + height,
  height,
  confirmations: 3
})
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

/** Account with messages numbered up to `newest` */
function createServer(newest: number) {
  const server = { newest, requests: 0, failingRequest: -1, withoutKey: new Set<string>() }
  const hasKey = ({ id }: { id: string }) => !server.withoutKey.has(id)
  confirmChatHeight.mockResolvedValue(0)
  retryPostponedChats.mockImplementation(async (rows) => ({
    transactions: rows.filter(hasKey),
    postponed: rows.filter((row: any) => !hasKey(row))
  }))
  getChats.mockImplementation(async (fromHeight, offset, _orderBy, { limit, isProcessed }) => {
    server.requests += 1
    if (server.requests === server.failingRequest) throw new Error('Request timed out')

    const page = range(fromHeight + 1, server.newest)
      .reverse()
      .slice(offset, offset + limit)
      .map(message)
    const unprocessed = page.filter(({ id }) => !isProcessed(id))
    return {
      transactions: unprocessed.filter(hasKey),
      rows: page.map(({ id, timestamp, height }) => ({ id, timestamp, height })),
      highestTransaction: page[0] ?? null,
      postponed: unprocessed.filter((row) => !hasKey(row)),
      fetchedCount: page.length,
      count: Math.max(0, server.newest - fromHeight),
      nodeTimestamp: 5_000
    }
  })
  return server
}

/** Logs in with the password: restores the saved state and starts saving the changes */
async function startSession() {
  startNewSession()
  const persisted: any = await readPersistedState()
  const store = createStore<any>({
    state: { address: BOB, isOnline: true, password: '', IDBReady: false },
    getters: { 'options/isLoginViaPassword': () => true, isLogged: () => false },
    mutations: {
      ready(state) {
        state.password = rootStoreMock.state.password
        state.IDBReady = true
      }
    },
    modules: {
      chat: chatModule as any,
      options: { state: { useSocketConnection: true } },
      botCommands: { namespaced: true, actions: { reInitCommands() {} } }
    },
    plugins: [indexedDbPlugin]
  })
  Object.assign(store.state.chat, persisted.chat, { isFulfilled: true })
  store.commit('ready')
  return store
}

const receivedHeights = (store: Awaited<ReturnType<typeof startSession>>) =>
  store.getters['chat/messages'](ALICE)
    .map(({ height }: any) => height)
    .sort((a: number, b: number) => a - b)

describe('Chats restored after a login with a password', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    Object.values(stores).forEach((store) => store.clear())
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** What an older version has saved: one message and no time of the last completed poll */
  async function saveOldState() {
    await Chats.saveAll([
      {
        name: ALICE,
        value: {
          messages: [
            {
              id: '100',
              type: 'ADM',
              senderId: ALICE,
              recipientId: BOB,
              amount: 100_000_000,
              timestamp: getRealTimestamp(1_100),
              height: 100,
              status: 'REGISTERED'
            }
          ],
          numOfNewMessages: 0,
          offset: 0,
          page: 0
        }
      }
    ])
    await Modules.saveAll([
      { name: 'chat', value: { lastMessageHeight: 0, lastMessageHeightVersion: 2 } }
    ])
  }

  it.each([500, 60_000])(
    'receives all messages if polling was interrupted and the app closed after %i ms',
    async (delay) => {
      await saveOldState()
      const server = createServer(250)
      server.failingRequest = 2

      const first = await startSession()
      await expect(first.dispatch('chat/getNewMessages')).rejects.toThrow('Request timed out')
      expect(receivedHeights(first)).toEqual([100, ...range(151, 250)])
      await vi.advanceTimersByTimeAsync(delay)
      // The app is closed: nothing is written after this
      vi.clearAllTimers()

      const second = await startSession()
      await second.dispatch('chat/getNewMessages')

      expect(receivedHeights(second)).toEqual(expect.arrayContaining(range(100, 250)))
      expect(second.getters['chat/numOfNewMessages'](ALICE)).toBe(150)
    }
  )

  it('does not save the time of a poll before the messages of this poll', async () => {
    await saveOldState()
    const server = createServer(130)
    const first = await startSession()
    // The module is saved every 30 seconds, the chat every 10 seconds, not at the same time
    first.commit('chat/setHeight', 0)
    await vi.advanceTimersByTimeAsync(5_000)
    await first.dispatch('chat/getNewMessages')
    await vi.advanceTimersByTimeAsync(22_000)

    server.newest = 400
    await first.dispatch('chat/getNewMessages')
    // The module has been saved again, and the app is closed before it is the turn of the chat
    await vi.advanceTimersByTimeAsync(5_000)
    vi.clearAllTimers()

    server.newest = 600
    const second = await startSession()
    expect(second.state.chat.syncedTimestamp).toBe(getRealTimestamp(1_400))
    await second.dispatch('chat/getNewMessages')
    expect(receivedHeights(second)).toEqual(expect.arrayContaining(range(100, 600)))
  })

  it.each([500, 60_000])(
    'receives all messages of a previously empty account if the app was closed after %i ms',
    async (delay) => {
      const server = createServer(0)
      const first = await startSession()
      // Every account has these chats with built-in messages
      first.commit('chat/createAdamantChats')
      await first.dispatch('chat/getNewMessages')
      await vi.advanceTimersByTimeAsync(delay)
      vi.clearAllTimers()

      server.newest = 150
      const second = await startSession()
      await second.dispatch('chat/getNewMessages')
      await second.dispatch('chat/getNewMessages')

      expect(receivedHeights(second)).toEqual(range(1, 150))
      expect(second.getters['chat/numOfNewMessages'](ALICE)).toBe(150)
    }
  )

  it.each([
    ['an older version', undefined],
    ['a session closed before the first poll', 0]
  ])('receives all messages of an account that was empty in %s', async (_, syncedTimestamp) => {
    const value = { lastMessageHeight: 0, lastMessageHeightVersion: 2, isFulfilled: true }
    await Modules.saveAll([{ name: 'chat', value: { ...value, syncedTimestamp } }])
    await Chats.saveAll(
      Object.entries(generateAdamantChats()).map(([name, chat]) => ({ name, value: chat }))
    )
    createServer(150)

    const store = await startSession()
    await store.dispatch('chat/getNewMessages')
    expect(receivedHeights(store)).toEqual(range(1, 150))
  })

  it.each([
    ['the height is confirmed', 102],
    ['there is only one node', 0]
  ])(
    'retries a message after a restart when its key becomes available and %s',
    async (_, height) => {
      await saveOldState()
      const server = createServer(102)
      confirmChatHeight.mockResolvedValue(height)
      server.withoutKey.add('101')

      const first = await startSession()
      for (let i = 0; i < 30; i += 1) {
        await first.dispatch('chat/getNewMessages')
        await vi.advanceTimersByTimeAsync(3_000)
      }
      expect(receivedHeights(first)).not.toContain(101)
      expect(first.state.chat.lastMessageHeight).toBe(height)
      await vi.advanceTimersByTimeAsync(60_000)
      vi.clearAllTimers()

      server.newest = 400
      const second = await startSession()
      await second.dispatch('chat/getNewMessages')
      expect(receivedHeights(second)).not.toContain(101)
      await vi.advanceTimersByTimeAsync(60_000)
      vi.clearAllTimers()

      // The key becomes available only in the third session
      server.withoutKey.clear()
      const third = await startSession()
      third.commit('chat/markAsRead', ALICE)
      await third.dispatch('chat/getNewMessages')
      expect(receivedHeights(third)).toEqual(expect.arrayContaining(range(100, 400)))
      expect(third.getters['chat/numOfNewMessages'](ALICE)).toBe(1)
      await vi.advanceTimersByTimeAsync(60_000)
      vi.clearAllTimers()

      // It is not kept for ever
      expect(((await readPersistedState()) as any).chat.postponedMessages).toEqual([])
    }
  )

  it('saves the chats after a preview has been replaced with the signed message', async () => {
    createServer(3)
    const store = await startSession()
    await store.dispatch('chat/pushMessages', [
      { ...message(2), isSignatureVerified: false },
      { ...message(3), isSignatureVerified: false },
      { ...message(1), id: 'other', senderId: 'U1000000000000000003', isSignatureVerified: false }
    ])
    await store.dispatch('chat/getNewMessages')

    // This is what happens when the user sets a password
    const security = { passphrase: 'test', balance: 0, publicKeys: {} }
    await saveState({ state: { ...store.state, ...security }, commit: vi.fn() })

    const restored: any = await readPersistedState()
    expect(restored.chat.chats[ALICE].messages.map(({ id }: any) => id).sort()).toEqual([
      '1',
      '2',
      '3'
    ])
  })
})
