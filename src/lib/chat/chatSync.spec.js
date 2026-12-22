import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/adamant-api', () => ({
  getChats: vi.fn(),
  retryPostponedChats: vi.fn(),
  confirmChatHeight: vi.fn()
}))

import * as admApi from '@/lib/adamant-api'
import { getRealTimestamp } from '@/lib/chat/helpers/utils/getRealTimestamp'
import { ChatSync, CHAT_PAGE_SIZE, MAX_CHAT_POLL_PAGES, MAX_POSTPONED_ATTEMPTS } from './chatSync'

/** The ID of a message is its height */
const message = (height) => ({ id: String(height), height, timestamp: height })

describe('ChatSync', () => {
  let newestHeight
  let requests
  let failingRequest
  /** Heights of the messages whose public key cannot be fetched */
  let withoutKey

  const process = (rows) => ({
    transactions: rows.filter(({ height }) => !withoutKey.has(height)),
    rows: rows.map(({ id, timestamp }) => ({ id, timestamp })),
    highestTransaction: rows[0] ?? null,
    postponed: rows.filter(({ height }) => withoutKey.has(height))
  })

  beforeEach(() => {
    newestHeight = 0
    requests = []
    failingRequest = -1
    withoutKey = new Set()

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
    for (let polls = 1; !result.isComplete && polls < 5; polls += 1) result = await poll()

    expect(result).toMatchObject({
      isComplete: true,
      highestTransaction: null,
      syncedTimestamp: 0
    })
    expect(received).toHaveLength(1_048)
    expect(received).not.toContain(1_040)

    // It does not start over because of the missing message
    requests.length = 0
    await poll()
    expect(requests).toHaveLength(1)

    withoutKey.clear()
    result = await poll()
    expectAllOnce(received, 1, 1_050)
    expect(result.highestTransaction).toMatchObject({ height: 1_050 })
    expect(result.syncedTimestamp).toBe(getRealTimestamp(1_050))
  })

  it('does not hold up the height for ever if a public key never becomes available', async () => {
    vi.useFakeTimers()
    newestHeight = 60
    withoutKey.add(55)
    const { poll, received } = createPolling(0)

    for (let polls = 0; polls < MAX_POSTPONED_ATTEMPTS; polls += 1) {
      expect((await poll()).highestTransaction).toBeNull()
    }
    expect((await poll()).highestTransaction).toMatchObject({ height: 60 })

    // The message is still processed again from time to time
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
