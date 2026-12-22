import * as admApi from '@/lib/adamant-api'
import { createSessionGuard } from '@/lib/accountSession'
import {
  getOldestTimestamp,
  LATE_TRANSACTION_MARGIN_S,
  walkOffsetPages
} from '@/lib/walkOffsetPages'
import adm from '../../../lib/nodes/adm'

const MAX_ADM_HISTORY_PAGES = 20
/** Usually one page is enough, the rest is for nodes that do not agree on the newest payments */
const MAX_ADM_OLDER_PAGES = 10

/**
 * Requests a page of the payment history, newest first.
 *
 * Never uses the unsigned `height` of a single node as a cursor, so a wrong height and several
 * payments in one block cannot hide other payments.
 * @param {number} offset
 * @param {{isActive: () => boolean}} session
 * @returns {Promise<object | null>} `null` if the account session has changed
 */
async function fetchHistoryPage(offset, session) {
  const response = await admApi.getTransactions({
    minAmount: 1,
    orderBy: 'timestamp:desc',
    ...(offset > 0 && { offset })
  })
  if (!session.isActive()) return null

  return { ...response, limit: admApi.TX_CHUNK_SIZE }
}

function commitHistoryPage(context, { transactions, minHeight, maxHeight, postponed }) {
  context.commit('transactions', { transactions, minHeight, maxHeight, updateTimestamps: true })
  if (postponed.length > 0) context.commit('postponeTransactions', { postponed })
}

/**
 * Checks the payments again whose second signature could not be checked before. Paging does not
 * wait for them, and the pages they belong to are not requested again.
 * @param {any} context Vuex action context
 * @param {{isActive: () => boolean}} session
 */
async function retryPostponedTransactions(context, session) {
  const checked = context.state.postponedTransactions || []
  if (checked.length === 0) return

  const { transactions, minHeight, maxHeight, postponed } =
    await admApi.verifyPostponedTransactions(checked)
  if (!session.isActive()) return

  context.commit('transactions', { transactions, minHeight, maxHeight, updateTimestamps: true })
  context.commit('postponeTransactions', { checked, postponed })
}

/**
 * Time of the payments with the given IDs.
 * @param {{transactions: object, postponedTransactions: object[]}} state
 * @param {Iterable<string>} ids
 * @returns {number[]}
 */
function getTimestamps(state, ids) {
  const postponed = new Map(
    (state.postponedTransactions || []).map((transaction) => [String(transaction.id), transaction])
  )

  return [...ids]
    .map((id) => Number((state.transactions[id] ?? postponed.get(id))?.timestamp))
    .filter(Number.isFinite)
}

/** Time of the oldest payment with one of the given IDs, `undefined` if there are none */
function getMinTimestamp(state, ids) {
  const timestamps = getTimestamps(state, ids)
  return timestamps.length > 0
    ? timestamps.reduce((oldest, timestamp) => Math.min(oldest, timestamp))
    : undefined
}

/** Time of the newest payment with one of the given IDs, `-Infinity` if there are none */
function getMaxTimestamp(state, ids) {
  return getTimestamps(state, ids).reduce(
    (newest, timestamp) => Math.max(newest, timestamp),
    -Infinity
  )
}

/**
 * Reads new payments down to the ones known from the last completed walk (`syncedIds`).
 *
 * Locally pending transfers and pages of an unfinished walk never count as the known payments.
 * An unfinished walk is kept in `newTxCatchUp` and continues on the next call.
 *
 * If a page comes from a node with a shorter list than the pages before it, this node lacks some
 * new payments, and they may belong to any page. The received ones are shown, but the next call
 * reads all of them again.
 * @param {any} context Vuex action context
 * @param {{isActive: () => boolean}} session
 * @returns {Promise<boolean>} whether there are no missing payments left above the known ones
 */
async function catchUpNewTransactions(context, session) {
  const unfinishedWalk = context.state.newTxCatchUp
  const targetIds = new Set(unfinishedWalk?.targetIds ?? Object.keys(context.state.syncedIds || {}))
  const collectedIds = new Set(unfinishedWalk?.collectedIds)
  const newestTarget = getMaxTimestamp(context.state, targetIds)
  let listLength = unfinishedWalk?.listLength ?? 0
  let isConsistent = unfinishedWalk?.isConsistent ?? true

  // One known payment is not enough: a new one may follow it, if it was signed at the same time or
  // a bit earlier, but got into a block later
  const reachesTarget = ({ rows }) =>
    rows.some(({ id }) => targetIds.has(id)) &&
    (newestTarget === -Infinity ||
      getOldestTimestamp(rows) < newestTarget - LATE_TRANSACTION_MARGIN_S)

  const isComplete = await walkOffsetPages({
    startOffset: unfinishedWalk?.offset ?? 0,
    oldestTimestamp: unfinishedWalk?.oldestTimestamp,
    maxPages: MAX_ADM_HISTORY_PAGES,
    isKnown: (id) => collectedIds.has(id),
    fetchPage: (offset) => fetchHistoryPage(offset, session),
    onPage: (page, { covered, isLast, hasGap }) => {
      commitHistoryPage(context, page)
      page.rows.forEach(({ id }) => collectedIds.add(id))
      if (hasGap || page.count < listLength) isConsistent = false
      listLength = page.count || 0

      // The first load reads only the newest page, older ones are loaded on scroll
      const isFirstLoad = targetIds.size === 0
      if (!isFirstLoad && !isLast && !reachesTarget(page)) {
        context.commit('setNewTxCatchUp', {
          targetIds: [...targetIds],
          offset: covered,
          oldestTimestamp: getMinTimestamp(context.state, collectedIds),
          collectedIds: [...collectedIds],
          listLength,
          isConsistent
        })
        return
      }

      context.commit('setNewTxCatchUp', null)
      if (!isConsistent) return { stop: true }

      context.commit('markSyncedIds', [...collectedIds])
      // Synced payments have no gaps between them, so their number is the position of the older
      // ones. Payments that failed verification are not counted, `getOldTransactions` passes them
      context.commit(
        'setOldOffset',
        isFirstLoad
          ? Math.max(context.state.oldOffset || 0, covered)
          : Object.keys(context.state.syncedIds).length
      )
      if (isFirstLoad && !isLast) context.commit('bottom', false)

      return { stop: true }
    }
  })

  return isComplete && isConsistent
}

export default {
  /** Starts background sync after login */
  afterLogin: {
    root: true,
    handler(context) {
      const address = context.rootState.address
      context.commit('address', address)
    }
  },

  /** Resets module state */
  reset: {
    root: true,
    handler(context) {
      context.commit('reset')
    }
  },

  /** Handles store rehydratation */
  rehydrate: {
    root: true,
    handler(context) {
      const address = context.rootState.address
      context.commit('address', address)
    }
  },

  /**
   * Retrieves new transactions, from the newest one down to the already known ones
   * @param {any} context Vuex action context
   */
  async getNewTransactions(context) {
    const session = createSessionGuard()
    // Magic here helps to refresh Tx list when browser deletes it
    if (Object.keys(context.state.transactions).length < context.state.transactionsCount) {
      context.state.transactionsCount = 0
      context.state.maxHeight = -1
      context.state.minHeight = Infinity
      context.commit('setOldOffset', 0)
      context.commit('clearSyncedIds')
      context.commit('setNewTxCatchUp', null)
      context.commit('bottom', false)
    }

    context.commit('areRecentLoading', true)

    const catchUp = async () => {
      const isContinued = Boolean(context.state.newTxCatchUp)
      const isCaughtUp = await catchUpNewTransactions(context, session)
      // Other payments may have arrived since the walk was interrupted
      if (isContinued && isCaughtUp) await catchUpNewTransactions(context, session)
    }

    try {
      await Promise.all([catchUp(), retryPostponedTransactions(context, session)])
    } finally {
      if (session.isActive()) {
        context.commit('areRecentLoading', false)
      }
    }
  },

  /**
   * Retrieves the next page of old transactions.
   *
   * `oldOffset` is only an estimate of the position: it depends on the payments that arrived since
   * the last page and on the node that answers. A page is accepted if it continues the known
   * payments, otherwise the walk steps back.
   *
   * Payments newer than the known ones are shown, but not marked as synced: there may be missing
   * payments between them, which `getNewTransactions` has to read.
   * @param {any} context Vuex action context
   */
  async getOldTransactions(context) {
    // If we already have the most old transaction for this address, no need to request anything
    if (context.state.bottomReached) return

    const session = createSessionGuard()
    context.commit('areOlderLoading', true)

    try {
      // Older payments cannot be told from the missing new ones until the gap is closed
      if (context.state.newTxCatchUp) {
        const isCaughtUp = await catchUpNewTransactions(context, session)
        if (!isCaughtUp || !session.isActive()) return
      }

      const isSynced = (id) => Boolean(context.state.syncedIds?.[id])
      const startOffset = context.state.oldOffset || 0
      const syncedIds = Object.keys(context.state.syncedIds || {})
      const newestSynced =
        syncedIds.length > 0 ? getMaxTimestamp(context.state, syncedIds) : Infinity

      await walkOffsetPages({
        startOffset,
        oldestTimestamp: getMinTimestamp(context.state, syncedIds),
        maxPages: MAX_ADM_OLDER_PAGES,
        isKnown: isSynced,
        fetchPage: (offset) => fetchHistoryPage(offset, session),
        onPage: (page, { covered, isLast }) => {
          const joinedIds = page.rows
            .filter(({ id, timestamp }) => isSynced(id) || timestamp <= newestSynced)
            .map(({ id }) => id)
          const hasOlderTransactions = joinedIds.some((id) => !isSynced(id))

          commitHistoryPage(context, page)
          context.commit('setOldOffset', covered)
          context.commit('markSyncedIds', joinedIds)
          if (isLast) context.commit('bottom', true)

          return { stop: hasOlderTransactions || (page.rows.length === 0 && covered > startOffset) }
        }
      })
    } finally {
      if (session.isActive()) {
        context.commit('areOlderLoading', false)
      }
    }
  },

  /**
   * Retrieves transaction info.
   * @param {any} context Vuex action context
   * @param {string} id transaction ID
   */
  getTransaction(context, { hash }) {
    const session = createSessionGuard()
    return admApi.getTransaction(hash).then((transaction) => {
      if (!session.isActive()) return
      context.commit('transactions', [transaction])
    })
  },

  /**
   * Updates the transaction details
   * @param {{ dispatch: function }} param0 Vuex context
   * @param {{hash: string}} payload action payload
   */
  updateTransaction({ dispatch }, payload) {
    return dispatch('getTransaction', payload)
  },

  /**
   * Sends the specified amount of ADM to the specified ADM address
   * @param {any} context Vuex action context
   * @param {{address: string, amount: number}} options send options
   * @returns {Promise<{nodeTimestamp: number, success: boolean, transactionId: string}>}
   */
  async sendTokens(context, options) {
    const session = createSessionGuard()
    const sender = context.state.address

    await adm.assertAnyNodeOnline()
    session.assertActive()

    const result = await admApi.sendTokens(options.address, options.amount)

    if (session.isActive()) {
      context.commit('transactions', [
        {
          id: result.transactionId,
          recipientId: options.address,
          senderId: sender,
          status: 'PENDING'
        }
      ])
    }

    return result
  }
}
