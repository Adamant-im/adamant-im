import * as admApi from '@/lib/adamant-api'

export const MAX_GET_CHATS_PAGES = 50

/**
 * Retrieve the chat messages for the current account.
 * @param {number} startHeight
 * @param {number} startOffset
 * @param {boolean} recursive
 * @param {'asc' | 'desc'} orderBy
 * @returns {Promise<{messages: Message[], lastMessageHeight: number, nodeTimestamp?: number, fetchedCount: number}>}
 */
export function getChats(startHeight = 0, startOffset = 0, recursive = true, orderBy = 'asc') {
  let allTransactions = []
  let lastMessageHeight = 0
  let totalFetchedCount = 0
  const seenIds = new Set()

  function loadMessages(height = 0, offset = 0, page = 0) {
    if (page >= MAX_GET_CHATS_PAGES) {
      return Promise.resolve({ transactions: allTransactions, nodeTimestamp: undefined })
    }

    return admApi.getChats(height, offset, orderBy).then((result) => {
      const { transactions, nodeTimestamp } = result
      const safeTransactions = Array.isArray(transactions) ? transactions : []
      const length = safeTransactions.length
      const fetchedCount = result.fetchedCount ?? length
      totalFetchedCount += fetchedCount

      // if no more messages
      if (fetchedCount <= 0) {
        return { transactions: allTransactions, nodeTimestamp }
      }

      const freshTransactions = safeTransactions.filter((tx) => {
        if (!tx?.id) return true
        if (seenIds.has(tx.id)) return false
        seenIds.add(tx.id)
        return true
      })

      // Stop if a malicious node repeats already-seen transactions without advancing
      if (length > 0 && freshTransactions.length === 0) {
        return { transactions: allTransactions, nodeTimestamp }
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

      // recursive
      if (recursive && page + 1 < MAX_GET_CHATS_PAGES) {
        return loadMessages(height, offset + fetchedCount, page + 1)
      } else {
        return { transactions: allTransactions, nodeTimestamp }
      }
    })
  }

  return loadMessages(startHeight, startOffset, 0).then(({ transactions, nodeTimestamp }) => ({
    messages: transactions,
    lastMessageHeight: lastMessageHeight,
    nodeTimestamp,
    fetchedCount: totalFetchedCount
  }))
}
