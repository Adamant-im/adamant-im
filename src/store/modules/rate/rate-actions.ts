import { ActionTree } from 'vuex'
import { RootState } from '@/store/types'
import rateInfoClient from '@/lib/nodes/rate-info-service'
import { RateState } from '@/store/modules/rate/types'
import { logger } from '@/utils/devTools/logger'

export let interval: NodeJS.Timeout

const UPDATE_RATES_INTERVAL = 90000

/** Several transactions on the screen may need the rates of the same time */
const historyRequests = new Map<number, Promise<void>>()

const logRatesError = (error: unknown) => {
  if ((error as Error)?.name === 'AllNodesOfflineError') {
    logger.log(
      'rate-actions',
      'warn',
      `[Rates] Service temporarily unavailable: ${(error as Error).message}`
    )
  } else {
    logger.log('rate-actions', 'warn', error)
  }
}

export const actions: ActionTree<RateState, RootState> = {
  async getAllRates({ commit }) {
    const { result, success } = await rateInfoClient.getAllRates()
    if (success) {
      commit('setRates', result)
      commit('setLoaded')
    }
  },
  getHistoryRates({ state, commit }, { timestamp }: { timestamp?: number }) {
    if (!timestamp || state.historyRates[timestamp] !== undefined) return

    let request = historyRequests.get(timestamp)
    if (!request) {
      request = rateInfoClient
        .getHistory(timestamp)
        .then(({ result, success }) => {
          if (success) {
            commit('setHistoryRates', { name: timestamp, value: result[0]?.tickers ?? null })
          }
        })
        .catch(logRatesError)
        .finally(() => historyRequests.delete(timestamp))
      historyRequests.set(timestamp, request)
    }

    return request
  },
  startInterval: {
    root: true,
    handler({ dispatch }) {
      function repeat() {
        dispatch('getAllRates')
          .catch(logRatesError)
          .then(() => {
            interval = setTimeout(repeat, UPDATE_RATES_INTERVAL)
          })
      }

      repeat()
    }
  },
  stopInterval: {
    root: true,
    handler() {
      clearTimeout(interval)
    }
  }
}
