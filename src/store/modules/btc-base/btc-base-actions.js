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
import { isStringEqualCI } from '@/lib/textHelpers'
import {
  isAllNodesDisabledError,
  isAllNodesOfflineError,
  isNodeOfflineError
} from '@/lib/nodes/utils/errors'
import { isTransactionQueryNotFoundError } from '@/hooks/queries/transaction/utils'
import { logger } from '@/utils/devTools/logger'

const DEFAULT_CUSTOM_ACTIONS = () => ({})
const UNCERTAIN_BROADCAST_MESSAGE_RE =
  /timeout|timed out|network error|failed to fetch|abort|econnreset|etimedout|econnrefused|socket hang up|\bstatus\s+code\s+50[234]\b/i

function isUncertainBroadcastError(error) {
  if (!error) return false
  if (
    isNodeOfflineError(error) ||
    isAllNodesOfflineError(error) ||
    isAllNodesDisabledError(error)
  ) {
    return true
  }
  if (error.name === 'AbortError' || error.name === 'TimeoutError') {
    return true
  }
  const status = Number(error.response?.status ?? error.statusCode ?? error.status)
  if (status === 502 || status === 503 || status === 504) {
    return true
  }

  const message = typeof error.message === 'string' ? error.message : String(error)
  return UNCERTAIN_BROADCAST_MESSAGE_RE.test(message)
}

function isMatchingTransactionId(transaction, expectedTxId) {
  if (!transaction || typeof transaction !== 'object' || typeof expectedTxId !== 'string') {
    return false
  }

  const hasHash = typeof transaction.hash === 'string' && transaction.hash.length > 0
  const hasId = typeof transaction.id === 'string' && transaction.id.length > 0
  if (!hasHash && !hasId) {
    return false
  }
  if (hasHash && !isStringEqualCI(transaction.hash, expectedTxId)) {
    return false
  }
  if (hasId && !isStringEqualCI(transaction.id, expectedTxId)) {
    return false
  }

  return true
}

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

        // Restore pending transaction only when owned by the active wallet address
        const pendingTransaction = PendingTxStore.get(context.state.crypto, api.address)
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

        const session = createSessionGuard()

        if (payload.requestedByUser) {
          commit('setBalanceStatus', FetchStatus.Loading)
        }

        try {
          const balance = await api.getBalance()
          if (!session.isActive()) return
          const validInterval = options.balanceValidInterval || CryptosInfo.BTC.balanceValidInterval

          commit('status', { balance })
          commit('setBalanceStatus', FetchStatus.Success)
          commit('setBalanceActualUntil', Date.now() + validInterval)
        } catch (err) {
          if (!session.isActive()) return
          commit('setBalanceStatus', FetchStatus.Error)
          logger.log('btc-base-actions', 'warn', err)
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
            .catch((err) => logger.log('btc-base-actions', 'warn', err))
            .then(() => {
              if (!session.isActive()) return
              clearTimeout(interval)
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
      const session = createSessionGuard()
      api
        .getBalance()
        .then((balance) => {
          if (!session.isActive()) return
          context.commit('status', { balance })
          context.commit('setBalanceStatus', FetchStatus.Success)
        })
        .catch((err) => {
          if (!session.isActive()) return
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
        await invalidatePendingTransaction(
          crypto,
          async (hashLocal) => {
            try {
              const transaction = await senderApi.getTransaction(hashLocal)
              return (
                isMatchingTransactionId(transaction, hashLocal) &&
                Number(transaction.confirmations) > 0
              )
            } catch (err) {
              if (isTransactionQueryNotFoundError(err)) {
                return false
              }
              throw err
            }
          },
          sender
        )
        session.assertActive()

        // 3. Sign transaction offline
        const signedTransaction = await senderApi.createTransaction(address, amount, fee)
        session.assertActive()

        // 4. Ensure there is no pending transaction (skipped, no nonce in BTC like cryptos)
        await assertNoPendingTransaction(crypto, 0, sender)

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
        PendingTxStore.save(crypto, pendingTransaction, sender)
        context.commit('transactions', [pendingTransaction])

        // 7. Send signed transaction to the blockchain
        try {
          const responseHash = await senderApi.sendTransaction(signedTransaction.hex)
          logger.log(
            'btc-base-actions',
            'info',
            `${crypto} transaction has been sent: localHash: ${signedTransaction.txid}, responseHash: ${responseHash}`
          )

          if (
            typeof responseHash !== 'string' ||
            !isStringEqualCI(responseHash.trim(), signedTransaction.txid)
          ) {
            let knownOnChain = false
            try {
              const lookedUp = await senderApi.getTransaction(signedTransaction.txid)
              knownOnChain = isMatchingTransactionId(lookedUp, signedTransaction.txid)
            } catch {
              // Keep pending reservation when lookup fails
            }

            if (!knownOnChain) {
              const mismatchError = new Error(
                `Broadcast returned unexpected ${crypto} transaction hash: expected ${signedTransaction.txid}`
              )
              mismatchError.keepPending = true
              throw mismatchError
            }
          }

          // Always commit and return the locally computed txid once broadcast succeeds
          if (session.isActive()) {
            context.commit('transactions', [
              {
                hash: signedTransaction.txid,
                senderId: sender,
                recipientId: address,
                amount,
                fee,
                status: 'PENDING'
              }
            ])
          }

          return signedTransaction.txid
        } catch (error) {
          let knownOnChain = false
          let lookupFailed = false

          if (!error?.keepPending) {
            try {
              const lookedUp = await senderApi.getTransaction(signedTransaction.txid)
              if (isMatchingTransactionId(lookedUp, signedTransaction.txid)) {
                knownOnChain = true
              } else if (lookedUp) {
                lookupFailed = true
              }
            } catch (lookupError) {
              if (!isTransactionQueryNotFoundError(lookupError)) {
                lookupFailed = true
              }
            }
          }

          if (knownOnChain) {
            if (session.isActive()) {
              context.commit('transactions', [
                {
                  hash: signedTransaction.txid,
                  senderId: sender,
                  recipientId: address,
                  amount,
                  fee,
                  status: 'PENDING'
                }
              ])
            }
            return signedTransaction.txid
          }

          const keepPending =
            Boolean(error?.keepPending) || lookupFailed || isUncertainBroadcastError(error)

          if (!keepPending) {
            if (session.isActive()) {
              context.commit('transactions', [{ hash: signedTransaction.txid, status: 'REJECTED' }])
            }
            PendingTxStore.removeIfHash(crypto, signedTransaction.txid, sender)
          }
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
