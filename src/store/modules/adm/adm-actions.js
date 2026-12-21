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
   * Retrieves new transactions: those that follow the most recently retrieved one.
   * @param {any} context Vuex action context
   */
  async getNewTransactions(context, { page = 0 } = {}) {
    const session = createSessionGuard()
    const options = {}
    options.minAmount = 1
    // Magic here helps to refresh Tx list when browser deletes it
    if (Object.keys(context.state.transactions).length < context.state.transactionsCount) {
      context.state.transactionsCount = 0
      context.state.maxHeight = -1
      context.state.minHeight = Infinity
      context.commit('bottom', false)
    }
    const previousMaxHeight = context.state.maxHeight
    if (previousMaxHeight > 0) {
      options.fromHeight = previousMaxHeight + 1
      options.orderBy = 'timestamp:asc'
    } else {
      // First time we fetch txs — get newest
      options.orderBy = 'timestamp:desc'
    }

    context.commit('areRecentLoading', true)

    try {
      const response = await admApi.getTransactions(options)
      if (!session.isActive()) return

      if (response) {
        context.commit('transactions', {
          transactions: response.transactions,
          minHeight: response.minHeight,
          maxHeight: response.maxHeight,
          updateTimestamps: true
        })
        const nextMaxHeight = context.state.maxHeight
        const cursorAdvanced =
          Number.isSafeInteger(response.maxHeight) &&
          response.maxHeight >= (options.fromHeight ?? 1) &&
          nextMaxHeight > previousMaxHeight

        // Get new transactions until we fetch the newest one, bounded and requiring forward cursor progress
        if (
          options.fromHeight &&
          response.fetchedCount === admApi.TX_CHUNK_SIZE &&
          cursorAdvanced &&
          page + 1 < MAX_ADM_HISTORY_PAGES
        ) {
          void this.dispatch('adm/getNewTransactions', { page: page + 1 })
        }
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
    options.orderBy = 'timestamp:desc'

    context.commit('areOlderLoading', true)

    try {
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
