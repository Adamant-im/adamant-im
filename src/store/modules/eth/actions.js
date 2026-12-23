import * as utils from '@/lib/eth-utils'
import createActions from '../eth-base/eth-base-actions'

import { CryptosInfo, FetchStatus } from '@/lib/constants'
import { createSessionGuard } from '@/lib/accountSession'
import { storeCryptoAddress, validateStoredCryptoAddresses } from '@/lib/store-crypto-address'
import shouldUpdate from '../../utils/coinUpdatesGuard'
import { logger } from '@/utils/devTools/logger'

/** Timestamp of the most recent status update */
let lastStatusUpdate = 0
/** Status update interval is 25 sec: ETH balance, gas price, last block height */
const STATUS_INTERVAL = 25000

let interval

/**
 * Stores ETH address to the ADAMANT KVS if it's not there yet
 * @param {*} context
 */
function storeEthAddress(context) {
  storeCryptoAddress(context.state.crypto, context.state.address)
}

/** Status update timer handle for cleanup on logout/stopInterval */
let statusTimer

/** Absolute defensive ceilings against malicious node fee manipulation */
const MAX_ETH_GAS_PRICE_WEI = 5_000_000_000_000n // 5,000 Gwei
const MAX_ETH_GAS_LIMIT = 1_000_000n

const initTransaction = async (
  api,
  context,
  ethAddress,
  amount,
  nonce,
  increaseFee,
  { lockedGasPrice, lockedGasLimit } = {}
) => {
  const gasPrice =
    lockedGasPrice !== undefined && lockedGasPrice !== null
      ? BigInt(lockedGasPrice)
      : BigInt(context.getters.finalGasPrice(increaseFee))

  if (gasPrice <= 0n || gasPrice > MAX_ETH_GAS_PRICE_WEI) {
    throw new RangeError(`ETH gasPrice out of safe bounds: ${gasPrice.toString()}`)
  }

  const transaction = {
    from: context.state.address,
    to: ethAddress,
    value: BigInt(utils.toWei(amount)),
    gasPrice,
    nonce
  }

  if (lockedGasLimit !== undefined && lockedGasLimit !== null) {
    const parsedGasLimit = BigInt(lockedGasLimit)
    if (parsedGasLimit <= 0n || parsedGasLimit > MAX_ETH_GAS_LIMIT) {
      throw new RangeError(`ETH gasLimit out of safe bounds: ${parsedGasLimit.toString()}`)
    }
    transaction.gasLimit = parsedGasLimit
    return transaction
  }

  const ethInfo = CryptosInfo['ETH']
  const reliabilityGasLimitPercent = ethInfo.reliabilityGasLimitPercent

  try {
    let estimatedGasLimit = await api.useClient((client) => client().estimateGas(transaction))

    const reliableGasLimit = utils.calculateReliableValue(
      estimatedGasLimit,
      reliabilityGasLimitPercent
    )
    const computedGasLimit = BigInt(reliableGasLimit.integerValue().toFixed(0))
    if (computedGasLimit <= 0n || computedGasLimit > MAX_ETH_GAS_LIMIT) {
      throw new RangeError(`Estimated ETH gasLimit out of safe bounds: ${computedGasLimit}`)
    }
    transaction.gasLimit = computedGasLimit
  } catch (err) {
    if (err instanceof RangeError) throw err
    transaction.gasLimit = BigInt(ethInfo.defaultGasLimit)
  }

  return transaction
}

const createSpecificActions = (api) => ({
  updateBalance: {
    async handler({ commit, rootGetters, state }, payload = {}) {
      const coin = state.crypto

      if (!shouldUpdate(() => rootGetters['wallets/getVisibility'](coin))) {
        return
      }

      const session = createSessionGuard()

      if (payload.requestedByUser) {
        commit('setBalanceStatus', FetchStatus.Loading)
      }

      try {
        const rawBalance = await api.useClient((client) =>
          client().getBalance(state.address, 'latest')
        )
        if (!session.isActive()) return
        const balance = Number(utils.toEther(rawBalance.toString()))

        commit('balance', balance)
        commit('setBalanceStatus', FetchStatus.Success)
        commit('setBalanceActualUntil', Date.now() + CryptosInfo.ETH.balanceValidInterval)
      } catch (err) {
        if (!session.isActive()) return
        commit('setBalanceStatus', FetchStatus.Error)
        logger.log('actions', 'warn', err)
      }
    }
  },

  /** Wrapper to manually request balance update if needed */
  requestBalanceUpdate: {
    root: true,
    handler({ dispatch }) {
      return dispatch('updateBalance')
    }
  },

  initBalanceUpdate: {
    root: true,
    handler({ dispatch }) {
      const session = createSessionGuard()

      function repeat() {
        if (!session.isActive()) return
        validateStoredCryptoAddresses()
        dispatch('updateBalance')
          .catch((err) => logger.log('eth-actions', 'warn', err))
          .then(() => {
            if (!session.isActive()) return
            clearTimeout(interval)
            interval = setTimeout(() => {
              repeat()
            }, CryptosInfo.ETH.balanceCheckInterval)
          })
      }
      repeat()
    }
  },

  stopInterval: {
    root: true,
    handler() {
      clearTimeout(interval)
      clearTimeout(statusTimer)
      statusTimer = undefined
    }
  },

  /**
   * Requests ETH account status: balance, gas price, last block height
   * @param {*} context Vuex action context
   */
  updateStatus(context) {
    if (!context.state.address) return

    const coin = context.state.crypto

    if (!shouldUpdate(() => context.rootGetters['wallets/getVisibility'](coin))) {
      return
    }

    const session = createSessionGuard()

    // Balance
    void api
      .useClient((client) => client().getBalance(context.state.address, 'latest'))
      .then((balance) => {
        if (!session.isActive()) return
        context.commit('balance', Number(utils.toEther(balance.toString())))
        context.commit('setBalanceStatus', FetchStatus.Success)
      })
      .catch((err) => {
        if (!session.isActive()) return
        logger.log('actions', 'warn', err)
      })

    // Current gas price
    void api
      .useClient((client) => client().getGasPrice())
      .then((price) => {
        if (!session.isActive()) return
        const parsed = BigInt(price)
        if (parsed > 0n && parsed <= MAX_ETH_GAS_PRICE_WEI) {
          context.commit('gasPrice', {
            gasPrice: parsed.toString()
          })
        }
      })
      .catch((err) => {
        if (!session.isActive()) return
        logger.log(`actions`, 'warn', err)
      })

    // Current block number
    void api
      .useClient((client) => client().getBlockNumber())
      .then((number) => {
        if (!session.isActive()) return
        context.commit('blockNumber', Number(number))
      })
      .catch((err) => {
        if (!session.isActive()) return
        logger.log('actions', 'warn', err)
      })

    const delay = Math.max(0, STATUS_INTERVAL - Date.now() + lastStatusUpdate)
    clearTimeout(statusTimer)
    statusTimer = setTimeout(() => {
      if (session.isActive() && context.state.address) {
        lastStatusUpdate = Date.now()
        context.dispatch('updateStatus')
      }
    }, delay)
  }
})

export default createActions({
  onInit: storeEthAddress,
  initTransaction,
  createSpecificActions
})
