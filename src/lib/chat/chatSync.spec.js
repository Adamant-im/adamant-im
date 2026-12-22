import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/adamant-api', () => ({
  getChats: vi.fn(),
  retryPostponedChats: vi.fn(),
  confirmChatHeight: vi.fn()
}))

import * as admApi from '@/lib/adamant-api'
import { EPOCH } from '@/lib/constants'
import { getRealTimestamp } from '@/lib/chat/helpers/utils/getRealTimestamp'
import { generateAdamantChats } from '@/store/modules/chat/utils/generateAdamantChats'
import {
  ChatSync,
  CHAT_PAGE_SIZE,
  MAX_CHAT_POLL_PAGES,
  MAX_POSTPONED_ATTEMPTS,
  MAX_UNPROVEN_POLLS
} from './chatSync'

/** The ID of a message is its height */
const message = (height) => ({ id: String(height), height, timestamp: height })

describe('ChatSync', () => {
  let newestHeight
  let requests
  let failingRequest
  /** Heights of the messages whose public key cannot be fetched */
  let withoutKey
  /** Number of messages that the node counts, but does not return */
  let getHiddenCount

  const process = (rows) => ({
    transactions: rows.filter(({ height }) => !withoutKey.has(height)),
    rows: rows.map(({ id, timestamp, height }) => ({ id, timestamp, height })),
    highestTransaction: rows[0] ?? null,
    postponed: rows.filter(({ height }) => withoutKey.has(height))
  })

  beforeEach(() => {
    newestHeight = 0
    requests = []
    failingRequest = -1
    withoutKey = new Set()
    getHiddenCount = () => 0

    vi.mocked(admApi.getChats).mockImplementation(async (from, offset, orderBy, options) => {
      requests.push({ from, offset, limit: options.limit })
      if (requests.length - 1 === failingRequest) throw new Error('Request timed out')

      const rows = []
      for (let height = newestHeight - offset; height > from; height -= 1) {
        if (rows.length === options.limit) break
        rows.push(message(height))
      }
      return {
        ...process(rows),
        ...process(rows.filter(({ id }) => !options.isProcessed(id))),
        rows: process(rows).rows,
        highestTransaction: rows[0] ?? null,
        fetchedCount: rows.length,
        count: Math.max(0, newestHeight - from) + getHiddenCount(),
        nodeTimestamp: 1
      }
    })
    vi.mocked(admApi.retryPostponedChats)
      .mockReset()
      .mockImplementation(async (rows) => process(rows))
  })

  const createPolling = (fromHeight, isActive = () => true, state = {}) => {
    const sync = new ChatSync(state)
    const received = []
    const markedAsNew = []
    const onMessages = vi.fn(({ newMessages, history }) => {
      received.push(...[...history, ...newMessages].map(({ height }) => height))
      markedAsNew.push(...newMessages.map(({ height }) => height))
    })
    const poll = () => sync.poll({ fromHeight, isActive, onMessages })
    return { poll, received, markedAsNew, onMessages, sync }
  }
  const expectAllOnce = (received, from, to) => {
    expect(received.slice().sort((a, b) => a - b)).toEqual(
      Array.from({ length: to - from }, (_, i) => from + 1 + i)
    )
  }

  it('receives a backlog larger than the limit of one poll without starting over', async () => {
    newestHeight = 2_600
    const { poll, received } = createPolling(100)

    const first = await poll()
    expect(first).toMatchObject({ isComplete: false, highestTransaction: null })
    expect(requests).toHaveLength(MAX_CHAT_POLL_PAGES)

    let polls = 1
    let result = first
    while (!result.isComplete && polls < 10) {
      newestHeight += 3
      result = await poll()
      polls += 1
    }

    expect(polls).toBe(3)
    expect(result.highestTransaction).toMatchObject({ height: newestHeight })
    expectAllOnce(received, 100, newestHeight)

    requests.length = 0
    await poll()
    expect(requests).toEqual([{ from: 100, offset: 0, limit: 25 }])
    expectAllOnce(received, 100, newestHeight)
  })

  it('keeps the unfinished part if the next poll fails before reaching it', async () => {
    newestHeight = 700
    const { poll, received } = createPolling(100)

    failingRequest = 3
    await expect(poll()).rejects.toThrow('Request timed out')

    // More new messages than one page, and the second page fails as well
    newestHeight += CHAT_PAGE_SIZE + 50
    failingRequest = 5
    await expect(poll()).rejects.toThrow('Request timed out')

    failingRequest = -1
    await expect(poll()).resolves.toMatchObject({ isComplete: true })
    expectAllOnce(received, 100, newestHeight)
  })

  it('shares one poll between simultaneous calls', async () => {
    newestHeight = 10
    const { poll, onMessages } = createPolling(0)

    await Promise.all([poll(), poll()])

    expect(requests).toHaveLength(1)
    expect(onMessages).toHaveBeenCalledTimes(1)
  })

  it('receives everything past the page limit while one message waits for its public key', async () => {
    newestHeight = 1_050
    withoutKey.add(1_040)
    const { poll, received } = createPolling(1)

    let result = await poll()
    expect(result.isComplete).toBe(false)
    expect(result.postponedMessages).toEqual([{ transaction: message(1_040), isNew: true }])
    for (let polls = 1; !result.isComplete && polls < 5; polls += 1) result = await poll()

    expect(result).toMatchObject({
      isComplete: true,
      highestTransaction: { height: 1_050 },
      syncedTimestamp: getRealTimestamp(1_050)
    })
    expect(received).toHaveLength(1_048)
    expect(received).not.toContain(1_040)

    // It does not start over because of the missing message
    requests.length = 0
    expect((await poll()).postponedMessages).toBeUndefined()
    expect(requests).toHaveLength(1)

    withoutKey.clear()
    result = await poll()
    expectAllOnce(received, 1, 1_050)
    expect(result.postponedMessages).toEqual([])
  })

  it('processes a message less often if its public key does not become available', async () => {
    vi.useFakeTimers()
    newestHeight = 60
    withoutKey.add(55)
    const { poll, received } = createPolling(0)

    for (let polls = 0; polls < MAX_POSTPONED_ATTEMPTS + 5; polls += 1) await poll()
    expect(admApi.retryPostponedChats).toHaveBeenCalledTimes(MAX_POSTPONED_ATTEMPTS)

    withoutKey.clear()
    await poll()
    expect(received).not.toContain(55)
    vi.advanceTimersByTime(60_000)
    await poll()
    expect(received).toContain(55)
    vi.useRealTimers()
  })

  it('reads down to the last completed poll of the previous session, not to the known messages', async () => {
    newestHeight = 400
    // The previous session was interrupted: it has received 100, and then only 300 to 350
    const messages = [100, ...Array.from({ length: 51 }, (_, i) => 300 + i)].map((height) => ({
      ...message(height),
      timestamp: getRealTimestamp(height)
    }))
    const { poll, received, markedAsNew } = createPolling(0, undefined, {
      chats: { U1: { messages } },
      syncedTimestamp: getRealTimestamp(100)
    })

    const result = await poll()

    expect(result.isComplete).toBe(true)
    expect(received).toEqual(expect.arrayContaining(Array.from({ length: 300 }, (_, i) => 101 + i)))
    expect(markedAsNew).toEqual(expect.arrayContaining([101, 299, 351, 400]))
    expect(markedAsNew).not.toContain(100)
    expect(markedAsNew).not.toContain(320)
    expect(result.syncedTimestamp).toBe(getRealTimestamp(400))
  })

  it('processes the messages postponed by the previous session again', async () => {
    newestHeight = 60
    withoutKey.add(55)
    const state = {
      chats: { U1: { messages: [{ ...message(54), timestamp: getRealTimestamp(54) }] } },
      postponedMessages: [54, 55, 56].map((height) => ({
        transaction: message(height),
        isNew: height !== 56
      }))
    }
    const { poll, received, markedAsNew } = createPolling(57, undefined, state)

    // 54 has been received before the app was closed, but the list was not saved after that
    expect((await poll()).postponedMessages).toEqual([{ transaction: message(55), isNew: true }])
    expect(received).toEqual([58, 59, 60, 56])

    withoutKey.clear()
    expect((await poll()).postponedMessages).toEqual([])
    expect(received).toEqual([58, 59, 60, 56, 55])
    expect(markedAsNew).toEqual([58, 59, 60, 55])
  })

  it('receives everything after a restart if the account had no messages before', async () => {
    const chats = generateAdamantChats()
    const first = createPolling(0, undefined, { chats })
    const { syncedTimestamp } = await first.poll()
    expect(syncedTimestamp).toBe(EPOCH)

    newestHeight = 1_250
    const { poll, received, markedAsNew } = createPolling(0, undefined, {
      chats,
      syncedTimestamp
    })
    expect((await poll()).isComplete).toBe(false)
    expect((await poll()).isComplete).toBe(true)
    expectAllOnce(received, 0, 1_250)
    expect(markedAsNew).toHaveLength(1_250)
  })

  it('learns nothing from an empty list if the account has messages', async () => {
    const chats = {
      U1: {
        messages: [{ id: '300', timestamp: getRealTimestamp(300), isSignatureVerified: false }]
      }
    }
    const { poll, received, markedAsNew } = createPolling(0, undefined, { chats })

    // The node is not synced yet
    expect((await poll()).syncedTimestamp).toBe(0)

    newestHeight = 302
    expect((await poll()).syncedTimestamp).toBe(getRealTimestamp(302))
    expectAllOnce(received, 202, 302)
    expect(markedAsNew).toEqual([301, 302])
  })

  it('tells new messages from the older history below the received page', async () => {
    newestHeight = 140
    // All messages are signed within 12 seconds, less than polling goes back for the late ones
    const { getMockImplementation } = vi.mocked(admApi.getChats)
    const answer = getMockImplementation.call(admApi.getChats)
    const extra = []
    const toTime = (height) => 5_000 + Math.floor((height * 12) / 140)
    vi.mocked(admApi.getChats).mockImplementation(async (from, offset, orderBy, options) => {
      const page = await answer(from, offset, orderBy, options)
      const added = offset === 0 ? extra : []
      const setTime = (row) => ({ ...row, timestamp: toTime(Number(row.id)) })
      return {
        ...page,
        rows: [...added, ...page.rows.map(setTime)],
        transactions: [
          ...added.filter(({ id }) => !options.isProcessed(id)),
          ...page.transactions.map(setTime)
        ]
      }
    })
    const { poll, received, markedAsNew } = createPolling(0)

    await poll()
    await poll()
    expect(received).toEqual(expect.arrayContaining([21, 40, 41, 140]))
    expect(markedAsNew).toEqual([])

    // One is newer than all the others, and one got into a block later than it was signed
    newestHeight = 141
    extra.push({ id: 'late', height: 142, timestamp: toTime(120) })
    await poll()
    expect(markedAsNew.sort()).toEqual([141, 142])
  })

  it('waits for a node that has the saved chats before it learns where the history ends', async () => {
    const chats = {
      U1: {
        messages: [{ id: '90', timestamp: getRealTimestamp(90), isSignatureVerified: false }]
      }
    }
    const { poll, received, markedAsNew } = createPolling(0, undefined, { chats })

    newestHeight = 10
    expect(await poll()).toMatchObject({ isComplete: false, syncedTimestamp: 0 })

    newestHeight = 90
    expect((await poll()).isComplete).toBe(true)
    newestHeight = 91
    await poll()
    expectAllOnce(received, 0, 91)
    expect(markedAsNew).toEqual([91])
  })

  it('stops repeating the poll if the nodes never agree on the number of messages', async () => {
    newestHeight = 160
    getHiddenCount = () => requests.length % 2
    const { poll, received } = createPolling(10)

    for (let polls = 0; polls < MAX_UNPROVEN_POLLS; polls += 1) {
      expect(await poll()).toMatchObject({ isComplete: false, highestTransaction: null })
    }
    expect(await poll()).toMatchObject({ isComplete: true, highestTransaction: { height: 160 } })
    expectAllOnce(received, 10, 160)

    // The height may stay unconfirmed, but the next polls are short again
    requests.length = 0
    expect((await poll()).isComplete).toBe(true)
    expect(requests).toEqual([{ from: 10, offset: 0, limit: 25 }])
  })

  it('goes on if the nodes do not return a received message any more', async () => {
    newestHeight = 130
    const { poll, received } = createPolling(100)
    await expect(poll()).resolves.toMatchObject({ isComplete: true })
    newestHeight = 170
    failingRequest = 2
    await expect(poll()).rejects.toThrow('Request timed out')

    // The messages were in blocks that have been replaced
    failingRequest = -1
    newestHeight = 130
    let polls = 0
    while (!(await poll()).isComplete) polls += 1
    expect(polls).toBe(MAX_UNPROVEN_POLLS)

    newestHeight = 172
    expect((await poll()).isComplete).toBe(true)
    expectAllOnce(received, 100, 172)
  })

  it('never moves the height past a missing message, whatever nodes answer', async () => {
    for (let seed = 1; seed <= 150; seed += 1) {
      let state = seed
      const random = (max) => {
        state = (state * 48_271) % 2_147_483_647
        return state % max
      }
      const messages = []
      let lastBlock = 0
      const addBlock = (size) => {
        lastBlock += 1
        for (let i = 0; i < size; i += 1) {
          // Every tenth message is signed long before it gets into a block
          const delay = random(10) === 0 ? random(90) : random(5)
          const timestamp = 1_000 + lastBlock * 5 - delay
          messages.push({ id: String(messages.length), height: lastBlock, timestamp })
        }
      }
      vi.mocked(admApi.confirmChatHeight).mockImplementation(async ({ height }) => height)
      vi.mocked(admApi.getChats).mockImplementation(async (from, offset, orderBy, options) => {
        if (random(10) === 0) throw new Error('Request timed out')
        // Nodes may be some blocks behind and order equal times differently
        const nodeHeight = lastBlock - Math.max(0, random(5) - 2)
        const direction = random(2) ? 1 : -1
        const list = messages
          .filter(({ height }) => height > from && height <= nodeHeight)
          .sort((a, b) => b.timestamp - a.timestamp || (a.id - b.id) * direction)
        const page = list.slice(offset, offset + options.limit)
        const [highestTransaction = null] = [...page].sort((a, b) => b.height - a.height)
        return {
          rows: page,
          transactions: page.filter(({ id }) => !options.isProcessed(id)),
          postponed: [],
          highestTransaction,
          fetchedCount: page.length,
          count: list.length,
          nodeTimestamp: 1
        }
      })

      const sync = new ChatSync({})
      const received = new Set()
      let fromHeight = 1
      addBlock(0)
      for (let polls = 0; polls < 40; polls += 1) {
        if (random(2)) addBlock(random(5) ? random(4) : random(150))
        try {
          const { highestTransaction } = await sync.poll({
            fromHeight,
            isActive: () => true,
            onMessages: ({ newMessages }) => newMessages.forEach(({ id }) => received.add(id))
          })
          fromHeight = await sync.confirmHeight(highestTransaction, fromHeight)
        } catch (error) {
          expect(error.message).toBe('Request timed out')
        }

        const missing = messages.filter(
          ({ id, height }) => height <= fromHeight && !received.has(id)
        )
        expect(missing, `seed ${seed}, poll ${polls}`).toEqual([])
      }
      expect(fromHeight, `seed ${seed}`).toBeGreaterThan(1)
    }
  })

  it('does not trust a message from the future as the time of the last poll', async () => {
    const { poll } = createPolling(0)
    newestHeight = 2_000_000_000

    expect((await poll()).syncedTimestamp).toBeLessThanOrEqual(Date.now())
  })

  it('finds a new message that was signed at the same time as the newest known one', async () => {
    newestHeight = 200
    const { poll, received } = createPolling(0)
    await poll()

    const { getMockImplementation } = vi.mocked(admApi.getChats)
    const answer = getMockImplementation.call(admApi.getChats)
    const late = { ...message(200), id: 'late', height: 201 }
    vi.mocked(admApi.getChats).mockImplementation(async (from, offset, orderBy, options) => {
      const page = await answer(from, offset, orderBy, options)
      if (offset > 0) return page
      const isNewForClient = !options.isProcessed('late')
      return {
        ...page,
        rows: [page.rows[0], { id: 'late', timestamp: 200 }, ...page.rows.slice(1, -1)],
        transactions: isNewForClient ? [...page.transactions, late] : page.transactions
      }
    })
    await poll()

    expect(received.filter((height) => height === 201)).toHaveLength(1)
  })

  it('ignores a page that arrives after the end of the session', async () => {
    newestHeight = 10
    const { poll, onMessages } = createPolling(0, () => false)

    await expect(poll()).resolves.toMatchObject({ isComplete: false, highestTransaction: null })
    expect(onMessages).not.toHaveBeenCalled()
  })

  it('checks an unconfirmed height again only after a while or for a newer message', async () => {
    vi.useFakeTimers()
    vi.mocked(admApi.confirmChatHeight).mockReset().mockResolvedValue(0)
    const { sync } = createPolling(0)

    await expect(sync.confirmHeight(message(10), 5)).resolves.toBe(5)
    await expect(sync.confirmHeight(message(10), 5)).resolves.toBe(5)
    expect(admApi.confirmChatHeight).toHaveBeenCalledTimes(1)

    vi.mocked(admApi.confirmChatHeight).mockResolvedValue(11)
    await expect(sync.confirmHeight(message(11), 5)).resolves.toBe(11)
    vi.advanceTimersByTime(60_000)
    await sync.confirmHeight(message(10), 5)
    expect(admApi.confirmChatHeight).toHaveBeenCalledTimes(3)
    vi.useRealTimers()
  })
})
