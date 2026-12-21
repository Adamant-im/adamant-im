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
   * Retrieves new transactions by walking descending offset pages until overlapping already-loaded
   * history. Never uses a single node's unsigned `height` as a `fromHeight` skip cursor, so an
   * inflated height claim cannot jump past intervening payments.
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
      context.commit('bottom', false)
    }

    const knownIds = new Set(Object.keys(context.state.transactions))
    const seenIds = new Set()

    context.commit('areRecentLoading', true)

    try {
      for (let page = 0; page < MAX_ADM_HISTORY_PAGES; page++) {
        const options = {
          minAmount: 1,
          orderBy: 'timestamp:desc'
        }
        if (page > 0) {
          options.offset = page * admApi.TX_CHUNK_SIZE
        }

        const response = await admApi.getTransactions(options)
        if (!session.isActive()) return

        if (!response) break

        const verifiedTransactions = Array.isArray(response.transactions)
          ? response.transactions
          : []

        context.commit('transactions', {
          transactions: verifiedTransactions,
          minHeight: response.minHeight,
          maxHeight: response.maxHeight,
          updateTimestamps: true
        })

        // Initial load fetches one newest page (older pages load on scroll via getOldTransactions)
        if (knownIds.size === 0) break

        // Short page means no newer unread records remain
        if ((response.fetchedCount ?? verifiedTransactions.length) < admApi.TX_CHUNK_SIZE) break

        // Stop as soon as we overlap an already-known transaction ID
        if (verifiedTransactions.some((tx) => knownIds.has(tx.id))) break

        // Guard against a misbehaving node repeating the exact same verified IDs
        let addedFreshId = false
        for (const tx of verifiedTransactions) {
          if (tx?.id && !seenIds.has(tx.id)) {
            seenIds.add(tx.id)
            addedFreshId = true
          }
        }
        if (verifiedTransactions.length > 0 && !addedFreshId) break
      }
    } finally {
      if (session.isActive()) {
        context.commit('areRecentLoading', false)
      }
    }
  },

  /**
   * Retrieves old transactions: those that preceded the oldest among the retrieved ones.
   * @param {any} context Vuex action context
   */
  async getOldTransactions(context) {
    // If we already have the most old transaction for this address, no need to request anything
    if (context.state.bottomReached) return Promise.resolve()

    const session = createSessionGuard()
    const options = {}
    options.minAmount = 1
    if (context.state.minHeight < Infinity) {
      options.toHeight = context.state.minHeight - 1
    }
    if (context.state.oldOffset > 0) {
      options.offset = context.state.oldOffset
    }
    options.orderBy = 'timestamp:desc'

    context.commit('areOlderLoading', true)

    try {
      const previousMinHeight = context.state.minHeight
      const response = await admApi.getTransactions(options)
      if (!session.isActive()) return

      if (response) {
        const hasResult = response.fetchedCount > 0
        if (hasResult) {
          context.commit('transactions', {
            transactions: response.transactions,
            minHeight: response.minHeight,
            maxHeight: response.maxHeight,
            updateTimestamps: true
          })

          // When an entire page fails verification (`minHeight` does not advance), paginate by
          // offset instead of collapsing `minHeight` from untrusted rows or repeating page 0.
          if (context.state.minHeight === previousMinHeight) {
            context.commit('setOldOffset', (context.state.oldOffset || 0) + response.fetchedCount)
          }
        }
        // Successful but empty response means, that the oldest transaction for the current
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
