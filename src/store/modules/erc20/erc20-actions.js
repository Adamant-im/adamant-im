import * as ethUtils from '../../../lib/eth-utils'
import { FetchStatus, CryptosInfo } from '@/lib/constants'
import EthContract from 'web3-eth-contract'
import Erc20 from './erc20.abi.json'
import createActions from '../eth-base/eth-base-actions'
import shouldUpdate from '../../utils/coinUpdatesGuard'
import { validateStoredCryptoAddresses } from '@/lib/store-crypto-address.js'
import { createSessionGuard } from '@/lib/accountSession'
import { logger } from '@/utils/devTools/logger'

/** Timestamp of the most recent status update */
let lastStatusUpdate = 0
/** Status update interval is 25 sec: ERC20 balance */
const STATUS_INTERVAL = 25000
/** Per-token balance update timers */
const balanceTimers = new Map()
/** Timer for status polling cleanup */
const statusTimers = new Map()

const MAX_ERC20_GAS_PRICE_WEI = 5_000_000_000_000n // 5,000 Gwei
const MAX_ERC20_GAS_LIMIT = 1_000_000n

const initTransaction = async (
  api,
  context,
  ethAddress,
  amount,
  nonce,
  increaseFee,
  { lockedGasPrice, lockedGasLimit } = {}
) => {
  const contract = new EthContract(Erc20, context.state.contractAddress)

  const gasPrice =
    lockedGasPrice !== undefined && lockedGasPrice !== null
      ? BigInt(lockedGasPrice)
      : BigInt(context.getters.finalGasPrice(increaseFee))

  if (gasPrice <= 0n || gasPrice > MAX_ERC20_GAS_PRICE_WEI) {
    throw new RangeError(`ERC-20 gasPrice out of safe bounds: ${gasPrice.toString()}`)
  }

  const amountWei = ethUtils.toWhole(amount, context.state.decimals)

  const transaction = {
    from: context.state.address,
    to: context.state.contractAddress,
    value: '0x0',
    gasPrice,
    nonce,
    data: contract.methods.transfer(ethAddress, amountWei).encodeABI()
  }

  if (lockedGasLimit !== undefined && lockedGasLimit !== null) {
    const parsedGasLimit = BigInt(lockedGasLimit)
    if (parsedGasLimit <= 0n || parsedGasLimit > MAX_ERC20_GAS_LIMIT) {
      throw new RangeError(`ERC-20 gasLimit out of safe bounds: ${parsedGasLimit.toString()}`)
    }
    transaction.gasLimit = parsedGasLimit
    return transaction
  }

  const tokenInfo = CryptosInfo[context.state.crypto]
  const ethInfo = CryptosInfo['ETH']

  const reliabilityGasLimitPercent =
    tokenInfo.reliabilityGasLimitPercent ?? ethInfo.reliabilityGasLimitPercent

  try {
    let estimatedGasLimit = await api.useClient((client) => client().estimateGas(transaction))

    const reliableGasLimit = ethUtils.calculateReliableValue(
      estimatedGasLimit,
      reliabilityGasLimitPercent
    )
    const computedGasLimit = BigInt(reliableGasLimit.integerValue().toFixed(0))
    if (computedGasLimit <= 0n || computedGasLimit > MAX_ERC20_GAS_LIMIT) {
      throw new RangeError(`Estimated ERC-20 gasLimit out of safe bounds: ${computedGasLimit}`)
    }
    transaction.gasLimit = computedGasLimit
  } catch (err) {
    if (err instanceof RangeError) throw err
    transaction.gasLimit = BigInt(tokenInfo.defaultGasLimit ?? ethInfo.defaultGasLimit)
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
        const contract = new EthContract(Erc20, state.contractAddress)
        contract.setProvider(api.getClient().provider)

        const rawBalance = await contract.methods.balanceOf(state.address).call()
        if (!session.isActive()) return
        const balance = Number(ethUtils.toFraction(rawBalance, state.decimals))

        commit('balance', balance)
        commit('setBalanceStatus', FetchStatus.Success)
        commit('setBalanceActualUntil', Date.now() + CryptosInfo.ETH.balanceValidInterval)
      } catch (err) {
        if (!session.isActive()) return
        commit('setBalanceStatus', FetchStatus.Error)
        logger.log('erc20-actions', 'warn', err)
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
    handler({ dispatch, state }) {
      const coin = state.crypto
      const session = createSessionGuard()

      function repeat() {
        if (!session.isActive()) return
        validateStoredCryptoAddresses()
        dispatch('updateBalance')
          .catch((err) => logger.log('erc20-actions', 'warn', err))
          .then(() => {
            if (!session.isActive()) return
            clearTimeout(balanceTimers.get(coin))
            balanceTimers.set(
              coin,
              setTimeout(() => {
                repeat()
              }, CryptosInfo.ETH.balanceCheckInterval)
            )
          })
      }
      repeat()
    }
  },

  stopInterval: {
    root: true,
    handler() {
      for (const timer of balanceTimers.values()) {
        clearTimeout(timer)
      }
      balanceTimers.clear()
      for (const timer of statusTimers.values()) {
        clearTimeout(timer)
      }
      statusTimers.clear()
    }
  },

  /** Updates ERC20 token balance */
  updateStatus(context) {
    if (!context.state.address) return

    const coin = context.state.crypto

    if (!shouldUpdate(() => context.rootGetters['wallets/getVisibility'](coin))) {
      return
    }

    const session = createSessionGuard()

    try {
      const contract = new EthContract(Erc20, context.state.contractAddress)
      contract.setProvider(api.getClient().provider)

      contract.methods
        .balanceOf(context.state.address)
        .call()
        .then(
          (balance) => {
            if (!session.isActive()) return
            context.commit(
              'balance',
              Number(ethUtils.toFraction(balance.toString(10), context.state.decimals))
            )
            context.commit('setBalanceStatus', FetchStatus.Success)
          },
          () => {
            if (!session.isActive()) return
            context.commit('setBalanceStatus', FetchStatus.Error)
          }
        )
        .then(() => {
          if (!session.isActive()) return
          const delay = Math.max(0, STATUS_INTERVAL - Date.now() + lastStatusUpdate)
          clearTimeout(statusTimers.get(coin))
          statusTimers.set(
            coin,
            setTimeout(() => {
              if (session.isActive() && context.state.address) {
                lastStatusUpdate = Date.now()
                context.dispatch('updateStatus')
              }
            }, delay)
          )
        })
    } catch (err) {
      logger.log('erc20-actions', 'warn', err)
    }
  }
})

export default createActions({
  initTransaction,
  createSpecificActions
})
