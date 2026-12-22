import { describe, expect, it, vi } from 'vitest'
import { walkOffsetPages } from './walkOffsetPages'

const LIMIT = 25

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
      ids: page.filter((row) => row >= 0).map(String),
      fetchedCount: page.length,
      limit: LIMIT
    }
  })
  const run = (maxPages = 20) =>
    walkOffsetPages({
      startOffset,
      maxPages,
      isKnown: (id) => known.has(id),
      fetchPage,
      onPage: ({ ids }) => ids.forEach((id) => known.add(id))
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

  it('skips nothing if rows with the same time change places between requests', async () => {
    const known = new Set<string>()
    let requests = 0

    await walkOffsetPages({
      maxPages: 20,
      isKnown: (id) => known.has(id),
      fetchPage: async (offset) => {
        const rows = range(100)
        // Every page border falls inside a group of four rows that has no order of its own
        if (requests % 2) {
          for (let i = 18; i < 98; i += 20) rows.splice(i, 4, ...rows.slice(i, i + 4).reverse())
          for (let i = 23; i < 96; i += 25) rows.splice(i, 4, ...rows.slice(i, i + 4).reverse())
        }
        requests += 1
        const page = rows.slice(offset, offset + LIMIT)
        return { ids: page.map(String), fetchedCount: page.length, limit: LIMIT }
      },
      onPage: ({ ids }) => ids.forEach((id) => known.add(id))
    })

    expect(known.size).toBe(100)
  })

  it.each([5, 30, 100])('finds the known rows if the offset is too far by %i', async (excess) => {
    const walk = createWalk(range(300), { startOffset: 120 })
    range(excess).forEach((i) => walk.known.delete(String(119 - i)))

    await expect(walk.run(40)).resolves.toBe(true)
    expect(walk.missing()).toEqual([])
  })

  it('goes past rows that failed verification', async () => {
    const walk = createWalk([...range(10), ...Array(40).fill(-1), ...range(60).slice(10)])

    await expect(walk.run(40)).resolves.toBe(true)
    expect(walk.missing()).toEqual([])
  })

  it('stops asking a node that ignores the offset', async () => {
    const fetchPage = vi.fn(async () => ({
      ids: range(LIMIT).map(String),
      fetchedCount: LIMIT,
      limit: LIMIT
    }))
    const known = new Set<string>()

    const isComplete = await walkOffsetPages({
      maxPages: 50,
      isKnown: (id) => known.has(id),
      fetchPage,
      onPage: ({ ids }) => ids.forEach((id) => known.add(id))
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
