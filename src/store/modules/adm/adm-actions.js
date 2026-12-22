import * as admApi from '@/lib/adamant-api'
import { createSessionGuard } from '@/lib/accountSession'
import adm from '../../../lib/nodes/adm'

const MAX_ADM_HISTORY_PAGES = 20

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
   * Retrieves new transactions by walking descending offset pages until overlapping the last
   * completed history sync boundary.
   *
   * Never uses a single node's unsigned `height` as a `fromHeight` skip cursor, and never uses
   * locally pending outgoing transfers or partial pages from an unfinished catch-up walk as the
   * continuity boundary. If a walk fails mid-way or reaches `MAX_ADM_HISTORY_PAGES`, its offset
   * and collected IDs are persisted in `newTxCatchUp` and resumed on the next refresh until
   * continuity with `syncedIds` (or the end of history) is proven.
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

    const pendingWalk = context.state.newTxCatchUp
    const targetIds = new Set(
      Array.isArray(pendingWalk?.targetIds) && pendingWalk.targetIds.length > 0
        ? pendingWalk.targetIds.map(String)
        : Object.keys(context.state.syncedIds || {})
    )
    let walkOffset =
      pendingWalk && Number.isSafeInteger(pendingWalk.offset) ? pendingWalk.offset : 0
    const collectedIds = new Set(
      Array.isArray(pendingWalk?.collectedIds) ? pendingWalk.collectedIds.map(String) : []
    )
    const seenInThisRun = new Set()

    context.commit('areRecentLoading', true)

    try {
      let walkCompleted = false

      for (let page = 0; page < MAX_ADM_HISTORY_PAGES; page++) {
        const options = {
          minAmount: 1,
          orderBy: 'timestamp:desc'
        }
        if (walkOffset > 0) {
          options.offset = walkOffset
        }

        const response = await admApi.getTransactions(options)
        if (!session.isActive()) return

        if (!response) break

        const verifiedTransactions = Array.isArray(response.transactions)
          ? response.transactions
          : []
        const fetchedCount = response.fetchedCount ?? verifiedTransactions.length

        context.commit('transactions', {
          transactions: verifiedTransactions,
          minHeight: response.minHeight,
          maxHeight: response.maxHeight,
          updateTimestamps: true
        })

        for (const tx of verifiedTransactions) {
          if (tx?.id !== undefined && tx?.id !== null && tx?.id !== '') {
            collectedIds.add(String(tx.id))
          }
        }

        // Initial load fetches one newest page (older pages load on scroll via getOldTransactions)
        if (targetIds.size === 0) {
          const initialOffset = Math.max(context.state.oldOffset || 0, fetchedCount)
          context.commit('setOldOffset', initialOffset)
          context.commit('markSyncedIds', Array.from(collectedIds))
          context.commit('setNewTxCatchUp', null)
          walkCompleted = true
          break
        }

        const isShortPage = fetchedCount < admApi.TX_CHUNK_SIZE
        const overlappedTarget = verifiedTransactions.some((tx) => targetIds.has(String(tx?.id)))

        if (isShortPage || overlappedTarget) {
          let newlyAddedSyncedCount = 0
          for (const id of collectedIds) {
            if (!targetIds.has(id)) {
              newlyAddedSyncedCount += 1
            }
          }

          const nextOldOffset = Math.max(
            (context.state.oldOffset || 0) + newlyAddedSyncedCount,
            isShortPage ? walkOffset + fetchedCount : 0
          )
          context.commit('setOldOffset', nextOldOffset)
          context.commit('markSyncedIds', Array.from(collectedIds))
          context.commit('setNewTxCatchUp', null)
          walkCompleted = true
          break
        }

        // Guard against a misbehaving node repeating the exact same verified IDs
        let addedFreshId = false
        for (const tx of verifiedTransactions) {
          const id = tx?.id !== undefined && tx?.id !== null ? String(tx.id) : ''
          if (id && !seenInThisRun.has(id)) {
            seenInThisRun.add(id)
            addedFreshId = true
          }
        }
        if (verifiedTransactions.length > 0 && !addedFreshId) break

        walkOffset += fetchedCount
        context.commit('setNewTxCatchUp', {
          targetIds: Array.from(targetIds),
          offset: walkOffset,
          collectedIds: Array.from(collectedIds)
        })
      }

      if (!walkCompleted && targetIds.size > 0 && walkOffset > 0) {
        context.commit('setNewTxCatchUp', {
          targetIds: Array.from(targetIds),
          offset: walkOffset,
          collectedIds: Array.from(collectedIds)
        })
      }
    } finally {
      if (session.isActive()) {
        context.commit('areRecentLoading', false)
      }
    }
  },

  /**
   * Retrieves old transactions using pure descending offset pagination.
   *
   * Never derives an `and:toHeight` cursor from unsigned node `height` metadata, so neither a
   * deflated `height` claim nor multiple payments sharing a block across a page boundary can skip
   * older transactions or latch `bottomReached` early.
   * @param {any} context Vuex action context
   */
  async getOldTransactions(context) {
    // If we already have the most old transaction for this address, no need to request anything
    if (context.state.bottomReached) return Promise.resolve()

    const session = createSessionGuard()
    const options = {
      minAmount: 1,
      orderBy: 'timestamp:desc'
    }
    if (context.state.oldOffset > 0) {
      options.offset = context.state.oldOffset
    }

    context.commit('areOlderLoading', true)

    try {
      const response = await admApi.getTransactions(options)
      if (!session.isActive()) return

      if (response) {
        const verifiedTransactions = Array.isArray(response.transactions)
          ? response.transactions
          : []
        const fetchedCount = response.fetchedCount ?? verifiedTransactions.length
        const hasResult = fetchedCount > 0

        if (hasResult) {
          context.commit('transactions', {
            transactions: verifiedTransactions,
            minHeight: response.minHeight,
            maxHeight: response.maxHeight,
            updateTimestamps: true
          })

          context.commit('setOldOffset', (context.state.oldOffset || 0) + fetchedCount)
          context.commit('markSyncedIds', verifiedTransactions.map((tx) => tx?.id).filter(Boolean))
        }
        // Successful but empty response means that the oldest transaction for the current
        // address has been received already
        if (response.success && !hasResult) {
          context.commit('bottom', true)
        }
      }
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
