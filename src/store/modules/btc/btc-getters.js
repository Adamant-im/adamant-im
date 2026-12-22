import baseGetters from '../btc-base/btc-base-getters'
import { BigNumber } from '@/lib/bignumber'
import { CryptosInfo } from '@/lib/constants'

const MULTIPLIER = 1e8
export const MAX_BTC_FEE_RATE_SAT_PER_VBYTE = 1_000
const MAX_BTC_UTXO_COUNT = 250

export default {
  ...baseGetters,

  fee: (state) => (amount, address, textData, isNewAccount, increaseFee) => {
    if (
      !state.utxo ||
      !state.utxo.length ||
      !Number.isFinite(Number(state.feeRate)) ||
      Number(state.feeRate) <= 0
    ) {
      return 0
    }

    const boundedFeeRate = Math.min(Number(state.feeRate), MAX_BTC_FEE_RATE_SAT_PER_VBYTE)
    const target = BigNumber(amount).times(MULTIPLIER).toNumber()

    const calculation = state.utxo.slice(0, MAX_BTC_UTXO_COUNT).reduce(
      (res, item) => {
        const utxoValue = Number(item?.value ?? item?.amount)
        if (!Number.isFinite(utxoValue) || utxoValue <= 0) {
          return res
        }

        if (res.fee + target > res.total) {
          res.total += utxoValue
          res.count += 1

          // Estimated tx size is: ins * 180 + outs * 34 + 10 (https://news.bitcoin.com/how-to-calculate-bitcoin-transaction-fees-when-youre-in-a-hurry/)
          // We assume that there're always 2 outputs: transfer target and the remains
          res.fee = (res.count * 181 + 78) * boundedFeeRate
        }
        return res
      },
      { total: 0, count: 0, fee: 0 }
    )

    let finalFee = BigNumber(calculation.fee).div(MULTIPLIER)

    if (increaseFee) {
      const cryptoInfo = CryptosInfo['BTC']
      finalFee = finalFee.times(1 + cryptoInfo.increasedGasPricePercent / 100)
    }

    return finalFee.decimalPlaces(CryptosInfo['BTC'].cryptoTransferDecimals)
  },

  height(state) {
    return state.height
  }
}
