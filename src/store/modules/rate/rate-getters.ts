import { GetterTree } from 'vuex'
import { RootState } from '@/store/types'
import { RateState } from '@/store/modules/rate/types'

/** Shown instead of an amount while its rate is not known */
const UNKNOWN_AMOUNT = '…'

export const getters: GetterTree<RateState, RootState> = {
  historyRate:
    (state, getters, rootState) => (timestamp: number, amount: number, crypto: string) => {
      const currency = rootState.options.currentRate
      const fiatAmount = Number(state.historyRates[timestamp]?.[`${crypto}/${currency}`]) * amount

      return `${isNaN(fiatAmount) ? UNKNOWN_AMOUNT : fiatAmount.toFixed(2)} ${currency}`
    },
  rate: (state, getters, rootState) => (amount: number, crypto: string) => {
    const currency = rootState.options.currentRate
    const fiatAmount = state.rates[`${crypto}/${currency}`] * amount

    return isNaN(fiatAmount) ? UNKNOWN_AMOUNT : `${fiatAmount.toFixed(2)} ${currency}`
  }
}
