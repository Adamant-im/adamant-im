/**
 * How many rows every next page requests again.
 *
 * Each request may be answered by another node. A node that lags by a block does not have the
 * newest rows yet, so all its rows are shifted, and a plain offset would skip rows at the border
 * of two pages.
 */
export const OFFSET_OVERLAP = 5

/**
 * Lists are sorted by the time of signing, but transactions get into blocks later and in another
 * order. Refreshing reads a bit past the newest known one not to miss those that came in between
 */
export const LATE_TRANSACTION_MARGIN_S = 15

/**
 * How many times the walk looks farther back before it accepts a page after a gap. Rows that
 * failed verification look like a gap too, and the walk must not get stuck on them
 */
const MAX_GAPS = 5
/** The same for pages without a single verified row: they cannot prove anything */
const MAX_UNVERIFIED_GAPS = 2

/** A node that keeps returning only known rows makes no progress, whatever offset is requested */
const MAX_PAGES_WITHOUT_NEW_ROWS = 3

export type OffsetRow = {
  id: string
  /** Signed time of the transaction. The list is sorted by it, newest first */
  timestamp: number
}

export type OffsetPage = {
  /** Verified rows, in the order of the list */
  rows: OffsetRow[]
  /** Number of rows returned by the node, including the ones that failed verification */
  fetchedCount: number
  /** Requested page size: a shorter page is the last one */
  limit: number
}

export type OffsetPagePosition = {
  /** Number of rows from the start of the list that have been read, including this page */
  covered: number
  /** Whether the list ends with this page */
  isLast: boolean
  /** Whether the page has been accepted although some rows before it may be missing */
  hasGap: boolean
}

export type OffsetPageResult = {
  /** Ends the walk */
  stop?: boolean
  /** Goes on from a farther position, if the rows up to it are known as well */
  covered?: number
  /** Time of the oldest known row at that position */
  oldestTimestamp?: number
}

export type OffsetWalkOptions<P extends OffsetPage> = {
  /** Number of rows from the start of the list that are already known */
  startOffset?: number
  /**
   * Time of the oldest known row at `startOffset`. Without it the first page is accepted as is
   */
  oldestTimestamp?: number
  maxPages: number
  /** Resolves to `null` when the walk has to be abandoned, for example after a logout */
  fetchPage: (offset: number) => Promise<P | null>
  /** Whether the row belongs to the known rows before the page */
  isKnown: (id: string) => boolean
  /** Handles a page that continues the known rows */
  onPage: (page: P, position: OffsetPagePosition) => OffsetPageResult | void
}

/** Time of the oldest row, `Infinity` for an empty list */
export function getOldestTimestamp(rows: OffsetRow[]): number {
  return rows.reduce((oldest, { timestamp }) => Math.min(oldest, timestamp), Infinity)
}

/** Time of the newest row, `-Infinity` for an empty list */
export function getNewestTimestamp(rows: OffsetRow[]): number {
  return rows.reduce((newest, { timestamp }) => Math.max(newest, timestamp), -Infinity)
}

/**
 * Reads a newest-first list page by page and makes sure that no row is skipped between pages,
 * even if the nodes do not agree on the newest rows or new rows arrive during the walk.
 *
 * Nodes return rows with the same timestamp in any order, so a known row at the start of a page
 * proves nothing: another row with its timestamp may have moved to the previous page. A page
 * continues the known rows only if it starts with a row that is newer than the oldest known one.
 * Then all rows that are not known yet are on this page or after it. The only exception is a group
 * of rows with the same timestamp that is longer than a page.
 *
 * The end of the list proves nothing either if it comes before the known rows: either the offset
 * was too far, or the node does not have these rows yet.
 *
 * A failed request rejects the walk. Pages passed to `onPage` before it stay valid.
 *
 * @returns `true` if the walk reached the end of the list or was stopped by `onPage`, `false` if
 *   there is more to read or the nodes have not returned the rows after the known ones
 */
export async function walkOffsetPages<P extends OffsetPage>({
  startOffset = 0,
  oldestTimestamp = -Infinity,
  maxPages,
  fetchPage,
  isKnown,
  onPage
}: OffsetWalkOptions<P>): Promise<boolean> {
  let covered = startOffset
  let oldestKnown = oldestTimestamp
  let overlap = OFFSET_OVERLAP
  let gaps = 0
  let pagesWithoutNewRows = 0
  /** Known number of rows with the time of the oldest known row */
  let tiedRows = 0

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const offset = Math.max(0, covered - overlap)
    const page = await fetchPage(offset)
    if (!page) return false

    // Rows before the page may have been skipped: look farther back. It does not help if a page
    // is too short for all the rows with the same time
    const tiedOnPage = page.rows.filter(({ timestamp }) => timestamp === oldestKnown).length
    tiedRows = Math.max(tiedRows, tiedOnPage)
    const isLast = page.fetchedCount < page.limit
    const isDetached =
      oldestKnown !== -Infinity &&
      !page.rows.some(({ timestamp }) => timestamp > oldestKnown) &&
      !(tiedOnPage > 0 && tiedRows >= page.limit - 1)
    const endsBeforeKnown = isDetached && isLast && offset + page.fetchedCount < covered
    // The node does not have the known rows, so it may lack the ones that follow them as well
    const isBehind = offset === 0 && isDetached && page.rows.length > 0 && tiedOnPage === 0
    if (isBehind || (endsBeforeKnown && offset === 0)) return false

    const hasGap = isDetached && offset > 0
    const maxGaps = page.rows.length > 0 ? MAX_GAPS : MAX_UNVERIFIED_GAPS
    if (endsBeforeKnown || (hasGap && gaps < maxGaps)) {
      if (!endsBeforeKnown) gaps += 1
      overlap *= 2
      continue
    }

    const hasNewRows = page.rows.some(({ id }) => !isKnown(id))
    if (hasNewRows) gaps = 0
    // Keep the longer overlap, as the lagging node may answer again, but leave room for new rows
    overlap = Math.min(overlap, Math.floor(page.limit / 2))

    covered = offset + page.fetchedCount
    if (page.rows.length > 0) {
      const oldestOnPage = getOldestTimestamp(page.rows)
      if (oldestKnown === -Infinity || oldestOnPage < oldestKnown) {
        oldestKnown = oldestOnPage
        tiedRows = 0
      }
      tiedRows += page.rows.filter(
        ({ id, timestamp }) => timestamp === oldestKnown && !isKnown(id)
      ).length
    }

    const next = onPage(page, { covered, isLast, hasGap })
    if (next?.stop || isLast) return true
    if (next?.covered !== undefined) covered = Math.max(covered, next.covered)
    if (next?.oldestTimestamp !== undefined && next.oldestTimestamp !== oldestKnown) {
      oldestKnown = next.oldestTimestamp
      tiedRows = 0
    }

    pagesWithoutNewRows = hasNewRows || page.rows.length === 0 ? 0 : pagesWithoutNewRows + 1
    if (pagesWithoutNewRows >= MAX_PAGES_WITHOUT_NEW_ROWS) return false
  }

  return false
}
