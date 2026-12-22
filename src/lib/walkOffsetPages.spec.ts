import { describe, expect, it, vi } from 'vitest'
import { walkOffsetPages } from './walkOffsetPages'

const LIMIT = 25

const toRow = (row: number) => ({ id: String(row), timestamp: -row })

/** Rows are numbered from the newest one, `-1` stands for a row that failed verification */
function createWalk(
  rows: number[],
  { startOffset = 0, lag = (_request: number): number => 0 } = {}
) {
  const known = new Set(rows.slice(0, startOffset).map(String))
  const offsets: number[] = []

  const fetchPage = vi.fn(async (offset: number) => {
    const page = rows.slice(lag(offsets.length)).slice(offset, offset + LIMIT)
    offsets.push(offset)
    return {
      rows: page.filter((row) => row >= 0).map(toRow),
      fetchedCount: page.length,
      limit: LIMIT
    }
  })
  const run = (maxPages = 20) =>
    walkOffsetPages({
      startOffset,
      oldestTimestamp: known.size > 0 ? Math.max(...[...known].map(Number)) * -1 : undefined,
      maxPages,
      isKnown: (id) => known.has(id),
      fetchPage,
      onPage: ({ rows }) => rows.forEach(({ id }) => known.add(id))
    })
  const missing = () => rows.filter((row) => row >= 0 && !known.has(String(row)))

  return { run, missing, offsets, known }
}
const range = (length: number) => Array.from({ length }, (_, i) => i)

describe('walkOffsetPages', () => {
  it('reads the whole list with a small overlap between pages', async () => {
    const walk = createWalk(range(60))

    await expect(walk.run()).resolves.toBe(true)
    expect(walk.offsets).toEqual([0, 20, 40])
    expect(walk.missing()).toEqual([])
  })

  it.each([1, 5, 8, 19])('skips nothing if some nodes lag by %i rows', async (rowsBehind) => {
    const walk = createWalk(range(200), { lag: (request) => (request % 3 ? rowsBehind : 0) })

    await expect(walk.run(60)).resolves.toBe(true)
    expect(walk.missing()).toEqual([])
  })

  it.each([0, 1, 5, 9])(
    'skips nothing if rows with the same time change places and some nodes lag by %i rows',
    async (rowsBehind) => {
      // Groups of one to seven payments made at the same time cross every page border
      const list = range(130).map((row) => ({ id: String(row), timestamp: -Math.floor(row / 7) }))
      const known = new Set<string>()
      let requests = 0

      const isComplete = await walkOffsetPages({
        maxPages: 40,
        isKnown: (id) => known.has(id),
        fetchPage: async (offset) => {
          const isOther = requests % 2 === 1
          requests += 1
          const rows = list
            .slice(isOther ? rowsBehind : 0)
            .sort(
              (left, right) =>
                right.timestamp - left.timestamp ||
                (isOther ? Number(right.id) - Number(left.id) : Number(left.id) - Number(right.id))
            )
            .slice(offset, offset + LIMIT)
          return { rows, fetchedCount: rows.length, limit: LIMIT }
        },
        onPage: ({ rows }) => rows.forEach(({ id }) => known.add(id))
      })

      expect(isComplete).toBe(true)
      expect(known.size).toBe(130)
    }
  )

  it('gets through more rows with the same time than a page can hold', async () => {
    const known = new Set<string>()
    const fetchPage = vi.fn(async (offset: number) => {
      const rows = range(90)
        .map((row) => ({ id: String(row), timestamp: 1 }))
        .slice(offset, offset + LIMIT)
      return { rows, fetchedCount: rows.length, limit: LIMIT }
    })

    const isComplete = await walkOffsetPages({
      maxPages: 40,
      isKnown: (id) => known.has(id),
      fetchPage,
      onPage: ({ rows }) => rows.forEach(({ id }) => known.add(id))
    })

    expect(isComplete).toBe(true)
    expect(known.size).toBe(90)
  })

  it.each([5, 30, 100])('finds the known rows if the offset is too far by %i', async (excess) => {
    const walk = createWalk(range(300), { startOffset: 120 })
    range(excess).forEach((i) => walk.known.delete(String(119 - i)))

    await expect(walk.run(40)).resolves.toBe(true)
    expect(walk.missing()).toEqual([])
  })

  it.each([10, 45, 100, 119])(
    'finds the end of the list if the offset is %i rows past it',
    async (excess) => {
      const onPage = vi.fn()
      const rows = range(120)
      const isComplete = await walkOffsetPages({
        startOffset: 120 + excess,
        oldestTimestamp: -100,
        maxPages: 20,
        isKnown: (id) => Number(id) <= 100,
        fetchPage: async (offset) => {
          const page = rows.slice(offset, offset + LIMIT)
          return { rows: page.map(toRow), fetchedCount: page.length, limit: LIMIT }
        },
        onPage
      })

      expect(isComplete).toBe(true)
      const readIds = onPage.mock.calls.flatMap(([{ rows }]) => rows.map(({ id }: any) => id))
      expect(readIds).toEqual(expect.arrayContaining(range(120).slice(101).map(String)))
    }
  )

  it.each([25, 30, 60])(
    'is not complete if the next nodes do not have the %i rows of the first page',
    async (lag) => {
      const walk = createWalk(range(60), { lag: (request) => (request > 0 ? lag : 0) })

      await expect(walk.run()).resolves.toBe(false)
      expect(walk.missing()).toHaveLength(35)
    }
  )

  it('tells that rows may be missing before a page', async () => {
    const positions: boolean[] = []
    const read = async (rows: number[]) => {
      positions.length = 0
      const known = new Set<string>()
      await walkOffsetPages({
        maxPages: 40,
        isKnown: (id) => known.has(id),
        fetchPage: async (offset) => {
          const page = rows.slice(offset, offset + LIMIT)
          return {
            rows: page.filter((row) => row >= 0).map(toRow),
            fetchedCount: page.length,
            limit: LIMIT
          }
        },
        onPage: ({ rows }, { hasGap }) => {
          rows.forEach(({ id }) => known.add(id))
          positions.push(hasGap)
        }
      })
    }

    await read(range(100))
    expect(positions).not.toContain(true)
    // Nothing is known about the rows that failed verification
    await read([...range(10), ...Array(40).fill(-1), ...range(60).slice(10)])
    expect(positions).toContain(true)
  })

  it('goes past rows that failed verification', async () => {
    const walk = createWalk([...range(10), ...Array(40).fill(-1), ...range(60).slice(10)])

    await expect(walk.run(40)).resolves.toBe(true)
    expect(walk.missing()).toEqual([])
  })

  it('stops asking a node that ignores the offset', async () => {
    const fetchPage = vi.fn(async () => ({
      rows: range(LIMIT).map(toRow),
      fetchedCount: LIMIT,
      limit: LIMIT
    }))
    const known = new Set<string>()

    const isComplete = await walkOffsetPages({
      maxPages: 50,
      isKnown: (id) => known.has(id),
      fetchPage,
      onPage: ({ rows }) => rows.forEach(({ id }) => known.add(id))
    })

    expect(isComplete).toBe(false)
    expect(fetchPage).toHaveBeenCalledTimes(4)
  })

  it('is not complete if the walk is abandoned or the page limit is reached', async () => {
    const onPage = vi.fn()
    const options = { maxPages: 2, isKnown: () => false, onPage }

    await expect(walkOffsetPages({ ...options, fetchPage: async () => null })).resolves.toBe(false)
    expect(onPage).not.toHaveBeenCalled()
    await expect(createWalk(range(200)).run(2)).resolves.toBe(false)
  })
})
