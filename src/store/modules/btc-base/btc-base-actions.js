import { BigNumber } from '@/lib/bignumber'
import BtcBaseApi from '@/lib/bitcoin/btc-base-api'
import { CryptosInfo, FetchStatus } from '@/lib/constants'
import { nodes } from '@/lib/nodes'
import {
  assertNoPendingTransaction,
  createPendingTransaction,
  invalidatePendingTransaction,
  PendingTxStore,
  runInSendQueue
} from '@/lib/pending-transactions'
import { storeCryptoAddress, validateStoredCryptoAddresses } from '@/lib/store-crypto-address'
import shouldUpdate from '@/store/utils/coinUpdatesGuard'
import { createSessionGuard } from '@/lib/accountSession'
import { logger } from '@/utils/devTools/logger'

const DEFAULT_CUSTOM_ACTIONS = () => ({})

/**
 * @typedef {Object} Options
 * @property {function} apiCtor class to use for interaction with the crypto API
 * @property {function(BtcBaseApi, object): Promise} getNewTransactions function to get the new transactions list (second arg is a Vuex context)
 * @property {function(BtcBaseApi, object): Promise} getOldTransactions function to get the old transactions list (second arg is a Vuex context)
 * @property {function(function(): BtcBaseApi): object} customActions function to create custom actions for the current crypto (optional)
 * @property {number || undefined} balanceCheckInterval interval (ms) between balance updates for specific coins
 * @property {number || undefined} balanceValidInterval interval (ms) until specific balance becomes invalid
 * @property {number} fetchRetryTimeout interval (ms) between attempts to fetch the registered transaction details
 * @property {function(): void} [resetHistorySession] optional callback to unpin the session indexer node on reset
 */

/**
 * Creates actions for the BTC-based crypto
 * @param {Options} options config options
 */
function createActions(options) {
  const Api = options.apiCtor || BtcBaseApi
  const {
    getNewTransactions,
    getOldTransactions,
    customActions = DEFAULT_CUSTOM_ACTIONS,
    resetHistorySession
  } = options

  /** @type {BtcBaseApi} */
  let api = null
  let interval = null

  return {
    afterLogin: {
      root: true,
      handler(context, passphrase) {
        api = new Api(passphrase)
        context.commit('address', api.address)
        context.dispatch('updateStatus')
        context.dispatch('storeAddress')

        // restore pending transaction
        const pendingTransaction = PendingTxStore.get(context.state.crypto)
        if (pendingTransaction) {
          context.commit('transactions', [pendingTransaction])
        }
      }
    },

    /** Resets module state and unpins the indexer history session */
    reset: {
      root: true,
      handler(context) {
        clearTimeout(interval)
        interval = null
        if (api?._keyPair?.privateKey instanceof Uint8Array) {
          try {
            api._keyPair.privateKey.fill(0)
          } catch {
            // ignore non-writable buffers
          }
        }
        api = null
        // Unpin the history session node so subsequent logins or wallet resets
        // start with a clean session rather than remaining pinned to an old node
        if (resetHistorySession) {
          resetHistorySession()
        }
        context.commit('reset')
      }
    },

    /** Handles store rehydratation: generates an account if one is not ready yet */
    rehydrate: {
      root: true,
      handler(context) {
        const passphrase = context.rootGetters.getPassPhrase
        if (passphrase) {
          api = new Api(passphrase)
          context.commit('address', api.address)
          context.dispatch('updateStatus')
          context.dispatch('storeAddress')
        }
      }
    },

    /**
     * @param requestedByUser If `true` then user requested balance update through UI
     * @returns {Promise<void>}
     */
    updateBalance: {
      async handler({ commit, rootGetters, state }, payload = {}) {
        const coin = state.crypto

        if (!shouldUpdate(() => rootGetters['wallets/getVisibility'](coin))) {
          return
        }

        if (payload.requestedByUser) {
          commit('setBalanceStatus', FetchStatus.Loading)
        }

        try {
          const balance = await api.getBalance()
          const validInterval = options.balanceValidInterval || CryptosInfo.BTC.balanceValidInterval

          commit('status', { balance })
          commit('setBalanceStatus', FetchStatus.Success)
          commit('setBalanceActualUntil', Date.now() + validInterval)
        } catch (err) {
          commit('setBalanceStatus', FetchStatus.Error)
          logger.log('btc-base-actions', 'warn', err)
        }
      }
    },

    /** Wrapper to manually request balance update if needed */
    requestBalanceUpdate: {
      root: true,
      handler({ dispatch }) {
        dispatch('updateBalance')
      }
    },

    initBalanceUpdate: {
      root: true,
      handler({ dispatch }) {
        function repeat() {
          validateStoredCryptoAddresses()
          dispatch('updateBalance')
            .catch((err) => logger.log('btc-base-actions', 'warn', err))
            .then(() => {
              interval = setTimeout(() => {
                repeat()
              }, options.balanceCheckInterval || CryptosInfo.BTC.balanceCheckInterval)
            })
        }
        repeat()
      }
    },

    stopInterval: {
      root: true,
      handler() {
        clearTimeout(interval)
        interval = null
      }
    },

    storeAddress({ state }) {
      storeCryptoAddress(state.crypto, state.address)
    },

    updateStatus(context) {
      if (!api) return
      api
        .getBalance()
        .then((balance) => {
          context.commit('status', { balance })
          context.commit('setBalanceStatus', FetchStatus.Success)
        })
        .catch((err) => {
          context.commit('setBalanceStatus', FetchStatus.Error)
          logger.log('btc-base-actions', 'warn', err)
        })
    },

    /**
     * Signs and broadcasts a transfer on behalf of the account that was active when it was called.
     * The transfer is abandoned if the user logs out before it is broadcast.
     */
    async sendTokens(context, { amount, admAddress, address, comments, fee, replyToId }) {
      if (!api) return
      address = address.trim()

      const numericFee = Number(fee)
      if (!Number.isFinite(numericFee) || numericFee <= 0) {
        throw new Error('Transaction fee must be positive')
      }

      const { crypto, address: sender } = context.state
      const nodeName = crypto.toLowerCase()
      const session = createSessionGuard()
      // `api` holds the signing key and is replaced at the next login
      const senderApi = api

      // 1. Check nodes availability
      if (admAddress) {
        await nodes.adm.assertAnyNodeOnline()
      }
      await nodes[nodeName].assertAnyNodeOnline()

      return runInSendQueue(`${crypto}:${sender}`, async () => {
        session.assertActive()

        // 2. Invalidate previous pending transaction if finalized
        await invalidatePendingTransaction(crypto, async (hashLocal) => {
          const transaction = await senderApi.getTransaction(hashLocal)
          return !!transaction && transaction.confirmations > 0
        })
        session.assertActive()

        // 3. Sign transaction offline
        const signedTransaction = await senderApi.createTransaction(address, amount, fee)
        session.assertActive()

        // 4. Ensure there is no pending transaction (skipped, no nonce in BTC like cryptos)
        await assertNoPendingTransaction(crypto, 0)

        // 5. Send crypto transfer message to ADM blockchain (if ADM address provided)
        if (admAddress) {
          const msgPayload = {
            address: admAddress,
            amount: BigNumber(amount).toFixed(),
            comments,
            crypto,
            hash: signedTransaction.txid,
            replyToId
          }
          // Send a special message to indicate that we're performing a crypto transfer
          const success = await context.dispatch('sendCryptoTransferMessage', msgPayload, {
            root: true
          })
          if (!success) {
            throw new Error('adm_message')
          }
        }
        session.assertActive()

        // 6. Save pending transaction
        const pendingTransaction = createPendingTransaction({
          hash: signedTransaction.txid,
          senderId: sender,
          recipientId: address,
          amount,
          fee
        })
        PendingTxStore.save(crypto, pendingTransaction)
        context.commit('transactions', [pendingTransaction])

        // 7. Send signed transaction to the blockchain
        try {
          const hash = await senderApi.sendTransaction(signedTransaction.hex)
          logger.log(
            'btc-base-actions',
            'info',
            `${crypto} transaction has been sent: localHash: ${signedTransaction.txid}, responseHash: ${hash}`
          )

          // The payment is on its way, but the list may already belong to another account
          if (session.isActive()) {
            context.commit('transactions', [
              {
                hash,
                senderId: sender,
                recipientId: address,
                amount,
                fee,
                status: 'PENDING'
              }
            ])
          }

          return hash
        } catch (error) {
          if (session.isActive()) {
            context.commit('transactions', [{ hash: signedTransaction.txid, status: 'REJECTED' }])
          }
          PendingTxStore.removeIfHash(crypto, signedTransaction.txid)
          throw error
        }
      })
    },

    getNewTransactions(context) {
      if (api && typeof getNewTransactions === 'function') {
        return getNewTransactions(api, context)
      }
      return Promise.resolve()
    },

    getOldTransactions(context) {
      if (api && typeof getOldTransactions === 'function') {
        return getOldTransactions(api, context)
      }
      return Promise.resolve()
    },

    ...customActions(() => api)
  }
}

export default createActions
