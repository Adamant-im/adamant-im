/**
 * How many rows every next page requests again.
 *
 * Each request may be answered by another node. A node that lags by a block does not have the
 * newest rows yet, so all its rows are shifted, and a plain offset would skip rows at the border
 * of two pages. Rows that are already known prove that the next page continues the previous one.
 */
export const OFFSET_OVERLAP = 5

/**
 * How many times the walk looks farther back before it accepts a page after a gap. Rows that
 * failed verification look like a gap too, and the walk must not get stuck on them
 */
const MAX_GAPS = 5
/** The same for pages without a single verified row: they cannot prove anything */
const MAX_UNVERIFIED_GAPS = 2

/** A node that keeps returning only known rows makes no progress, whatever offset is requested */
const MAX_PAGES_WITHOUT_NEW_ROWS = 3

export type OffsetPage = {
  /** IDs of the verified rows, in the order of the list */
  ids: string[]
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
}

export type OffsetWalkOptions<P extends OffsetPage> = {
  /** Number of rows from the start of the list that are already known */
  startOffset?: number
  maxPages: number
  /** Resolves to `null` when the walk has to be abandoned, for example after a logout */
  fetchPage: (offset: number) => Promise<P | null>
  /** Whether the row belongs to the known rows before the page */
  isKnown: (id: string) => boolean
  /**
   * Handles a page that continues the known rows. Return `stop` to end the walk, or `covered`
   * to go on from a farther position whose rows are known as well.
   */
  onPage: (page: P, position: OffsetPagePosition) => { stop?: boolean; covered?: number } | void
}

/**
 * Reads a newest-first list page by page and makes sure that no row is skipped between pages,
 * even if the nodes do not agree on the newest rows or new rows arrive during the walk.
 *
 * A failed request rejects the walk. Pages passed to `onPage` before it stay valid.
 *
 * @returns `true` if the walk reached the end of the list or was stopped by `onPage`
 */
export async function walkOffsetPages<P extends OffsetPage>({
  startOffset = 0,
  maxPages,
  fetchPage,
  isKnown,
  onPage
}: OffsetWalkOptions<P>): Promise<boolean> {
  let covered = startOffset
  let overlap = OFFSET_OVERLAP
  let gaps = 0
  let pagesWithoutNewRows = 0

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const offset = Math.max(0, covered - overlap)
    const page = await fetchPage(offset)
    if (!page) return false

    // Without a known row in the page, the rows before it may have been skipped: look farther back
    const hasGap = offset > 0 && !page.ids.some(isKnown)
    if (hasGap && gaps < (page.ids.length > 0 ? MAX_GAPS : MAX_UNVERIFIED_GAPS)) {
      gaps += 1
      overlap *= 2
      continue
    }

    const hasNewRows = page.ids.some((id) => !isKnown(id))
    if (hasNewRows) gaps = 0
    // Keep the longer overlap, as the lagging node may answer again, but leave room for new rows
    overlap = Math.min(overlap, Math.floor(page.limit / 2))

    const isLast = page.fetchedCount < page.limit
    covered = offset + page.fetchedCount

    const next = onPage(page, { covered, isLast })
    if (next?.stop || isLast) return true
    if (next?.covered !== undefined) covered = Math.max(covered, next.covered)

    pagesWithoutNewRows = hasNewRows || page.ids.length === 0 ? 0 : pagesWithoutNewRows + 1
    if (pagesWithoutNewRows >= MAX_PAGES_WITHOUT_NEW_ROWS) return false
  }

  return false
}
