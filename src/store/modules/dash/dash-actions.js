import baseActions from '../btc-base/btc-base-actions'
import DashApi from '../../../lib/bitcoin/dash-api'
import { CryptosInfo } from '@/lib/constants/index.js'
import { createSessionGuard } from '@/lib/accountSession'

/**
 * Fetches bounded DASH transaction history pages.
 *
 * @param {DashApi} api API client
 * @param {*} context Vuex context
 */
const getNewTransactions = async (api, context) => {
  const session = createSessionGuard()
  const excludes = Object.keys(context.state.transactions)

  context.commit('areRecentLoading', true)

  try {
    const result = await api.getTransactions({ excludes })
    if (!session.isActive()) return

    if (result) {
      context.commit('transactions', result.items)
      context.commit('bottom', !result.hasMore)
    }
  } finally {
    if (session.isActive()) {
      context.commit('areRecentLoading', false)
    }
  }
}

const getOldTransactions = async (api, context) => {
  // If we already have the most old transaction for this address, no need to request anything
  if (context.state.bottomReached) return Promise.resolve()

  const session = createSessionGuard()
  const excludes = Object.keys(context.state.transactions)

  context.commit('areOlderLoading', true)

  try {
    const result = await api.getTransactions({ excludes })
    if (!session.isActive()) return

    if (result) {
      context.commit('transactions', result.items)
      context.commit('bottom', !result.hasMore)
    }
  } finally {
    if (session.isActive()) {
      context.commit('areOlderLoading', false)
    }
  }
}

export default {
  ...baseActions({
    apiCtor: DashApi,
    balanceCheckInterval: CryptosInfo.DASH.balanceCheckInterval,
    balanceValidInterval: CryptosInfo.DASH.balanceValidInterval,
    getOldTransactions,
    getNewTransactions
  })
}
