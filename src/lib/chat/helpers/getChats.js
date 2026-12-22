import * as admApi from '@/lib/adamant-api'

export const MAX_GET_CHATS_PAGES = 50
const DEFAULT_CHAT_PAGE_SIZE = 25

/**
 * Retrieve the chat messages for the current account.
 * @param {number} startHeight
 * @param {number} startOffset
 * @param {boolean} recursive
 * @param {'asc' | 'desc'} orderBy
 * @param {{ stopAtIds?: Set<string>, pageSize?: number, maxPages?: number, includeSyncMeta?: boolean }} [options]
 * @returns {Promise<{messages: Message[], lastMessageHeight: number, nodeTimestamp?: number, fetchedCount: number, isComplete?: boolean, verifiedIds?: string[]}>}
 */
export function getChats(
  startHeight = 0,
  startOffset = 0,
  recursive = true,
  orderBy = 'asc',
  options = undefined
) {
  const stopAtIds = options?.stopAtIds
  const pageSize = options?.pageSize ?? DEFAULT_CHAT_PAGE_SIZE
  const maxPages = options?.maxPages ?? MAX_GET_CHATS_PAGES
  const includeSyncMeta = Boolean(options?.includeSyncMeta)

  let allTransactions = []
  let lastMessageHeight = 0
  let totalFetchedCount = 0
  const seenIds = new Set()
  const seenVerifiedIds = new Set()
  const allVerifiedIds = []

  function loadMessages(height = 0, offset = 0, page = 0) {
    if (page >= maxPages) {
      return Promise.resolve({
        transactions: allTransactions,
        nodeTimestamp: undefined,
        isComplete: false
      })
    }

    const requestPromise =
      orderBy === 'desc' && lastMessageHeight > 0
        ? admApi.getChats(height, offset, orderBy, { corroborateWatermark: false })
        : admApi.getChats(height, offset, orderBy)

    return requestPromise.then((result) => {
      const { transactions, nodeTimestamp } = result
      const safeTransactions = Array.isArray(transactions) ? transactions : []
      const length = safeTransactions.length
      const fetchedCount = result.fetchedCount ?? length
      totalFetchedCount += fetchedCount

      // if no more messages
      if (fetchedCount <= 0) {
        return { transactions: allTransactions, nodeTimestamp, isComplete: true }
      }

      const rawVerifiedIds = Array.isArray(result.verifiedIds)
        ? result.verifiedIds.map(String)
        : safeTransactions
            .map((tx) => (tx?.id !== undefined && tx?.id !== null ? String(tx.id) : ''))
            .filter(Boolean)

      const freshTransactions = safeTransactions.filter((tx) => {
        if (!tx?.id) return true
        const idKey = String(tx.id)
        if (seenIds.has(idKey)) return false
        seenIds.add(idKey)
        return true
      })

      let addedFreshVerifiedId = false
      for (const id of rawVerifiedIds) {
        if (!seenVerifiedIds.has(id)) {
          seenVerifiedIds.add(id)
          allVerifiedIds.push(id)
          addedFreshVerifiedId = true
        }
      }

      // Stop if a malicious node repeats already-seen transactions without advancing
      if (
        (length > 0 && freshTransactions.length === 0) ||
        (length === 0 && rawVerifiedIds.length > 0 && !addedFreshVerifiedId)
      ) {
        return { transactions: allTransactions, nodeTimestamp, isComplete: false }
      }

      allTransactions = [...allTransactions, ...freshTransactions]

      // Advance past hidden protocol messages as well, without letting a trailing page of
      // rejected records (height 0) erase progress from earlier pages.
      const pageHeight = Number(
        result.lastProcessedHeight ?? safeTransactions[length - 1]?.height ?? 0
      )
      if (Number.isSafeInteger(pageHeight) && pageHeight > lastMessageHeight) {
        lastMessageHeight = pageHeight
      }

      // Stop descending catch-up as soon as it overlaps the previous completed poll's verified IDs.
      const overlappedKnown = Boolean(
        stopAtIds && stopAtIds.size > 0 && rawVerifiedIds.some((id) => stopAtIds.has(id))
      )
      if (overlappedKnown) {
        return { transactions: allTransactions, nodeTimestamp, isComplete: true }
      }

      // On descending pagination, a short page proves there are no older rows beyond this page.
      if (orderBy === 'desc' && fetchedCount < pageSize) {
        return { transactions: allTransactions, nodeTimestamp, isComplete: true }
      }

      // recursive
      if (recursive && page + 1 < maxPages) {
        return loadMessages(height, offset + fetchedCount, page + 1)
      } else {
        return {
          transactions: allTransactions,
          nodeTimestamp,
          isComplete: !recursive ? fetchedCount < pageSize : false
        }
      }
    })
  }

  return loadMessages(startHeight, startOffset, 0).then(
    ({ transactions, nodeTimestamp, isComplete }) => {
      const baseResult = {
        messages: transactions,
        lastMessageHeight: lastMessageHeight,
        nodeTimestamp,
        fetchedCount: totalFetchedCount
      }

      if (includeSyncMeta) {
        return {
          ...baseResult,
          isComplete,
          verifiedIds: allVerifiedIds
        }
      }

      return baseResult
    }
  )
}
