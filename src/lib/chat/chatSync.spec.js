import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/adamant-api', () => ({ getChats: vi.fn(), confirmChatHeight: vi.fn() }))

import * as admApi from '@/lib/adamant-api'
import { ChatSync, CHAT_PAGE_SIZE, MAX_CHAT_POLL_PAGES } from './chatSync'

/** The ID of a message is its height */
const message = (height) => ({ id: String(height), height, timestamp: height })

describe('ChatSync', () => {
  let newestHeight
  let requests
  let failingRequest

  beforeEach(() => {
    newestHeight = 0
    requests = []
    failingRequest = -1

    vi.mocked(admApi.getChats).mockImplementation(async (from, offset, orderBy, options) => {
      requests.push({ from, offset, limit: options.limit })
      if (requests.length - 1 === failingRequest) throw new Error('Request timed out')

      const rows = []
      for (let height = newestHeight - offset; height > from; height -= 1) {
        if (rows.length === options.limit) break
        rows.push(message(height))
      }
      return {
        transactions: rows.filter(({ id }) => !options.isProcessed(id)),
        fetchedCount: rows.length,
        verifiedIds: rows.map(({ id }) => id),
        highestTransaction: rows[0] ?? null,
        hasPostponed: false,
        nodeTimestamp: 1
      }
    })
  })

  const createPolling = (fromHeight, isActive = () => true) => {
    const sync = new ChatSync({})
    const received = []
    const onMessages = vi.fn((messages) => received.push(...messages.map(({ height }) => height)))
    const poll = () => sync.poll({ fromHeight, isActive, onMessages })
    return { poll, received, onMessages, sync }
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
