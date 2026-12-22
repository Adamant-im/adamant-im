import { resetState } from '../../../lib/reset-state'
import getInitialState from './adm-state'
import { isStringEqualCI } from '@/lib/textHelpers'

export default {
  /** Resets module state */
  reset(state) {
    resetState(state, getInitialState())
  },

  /** Sets current ADM address */
  address(state, address) {
    state.address = address
  },

  /** Sets a flag, indicating that the oldest transaction has been retrieved for this account */
  bottom(state, value) {
    state.bottomReached = value
  },

  /**
   * Sets transactions list appending or replacing existing ones.
   *
   * `minHeight` and `maxHeight` of a history page are the boundaries the node returned. They also
   * cover transactions that failed verification and are therefore missing from the list.
   * @param {{transactions: object, minHeight: number, maxHeight: number}} state current state
   * @param {Array<{id: string, height: number}> | {transactions: Array, updateTimestamps: boolean, minHeight?: number, maxHeight?: number}} payload
   *   transactions list
   */
  transactions(state, payload) {
    const updateTimestamps = payload.updateTimestamps
    const transactions = updateTimestamps ? payload.transactions : payload
    const hasExplicitMinHeight = updateTimestamps && payload.minHeight !== undefined
    const hasExplicitMaxHeight = updateTimestamps && payload.maxHeight !== undefined
    let minHeight = hasExplicitMinHeight ? payload.minHeight : Infinity
    let maxHeight = hasExplicitMaxHeight ? payload.maxHeight : -1

    const address = state.address
    transactions.forEach((tx) => {
      if (!tx) return

      state.transactions[tx.id] = {
        ...tx,
        direction: isStringEqualCI(tx.recipientId, address) ? 'to' : 'from',
        partner: isStringEqualCI(tx.recipientId, address) ? tx.senderId : tx.recipientId,
        status:
          tx.isInclusionCorroborated === true && tx.confirmations >= 1
            ? 'CONFIRMED'
            : tx.status && tx.status !== 'CONFIRMED'
              ? tx.status
              : 'REGISTERED'
      }

      // Only derive height cursors from individual tx records when the API did not supply
      // explicit bounded page cursors (`minHeight` / `maxHeight`).
      if (tx.height && updateTimestamps) {
        if (!hasExplicitMinHeight) {
          minHeight = Math.min(minHeight, tx.height)
        }
        if (!hasExplicitMaxHeight) {
          maxHeight = Math.max(maxHeight, tx.height)
        }
      }
    })

    // Magic here helps to refresh Tx list when browser deletes it
    const txCount = Object.keys(state.transactions).length
    if (state.transactionsCount < txCount) {
      // We don't delete transactions, so they can't become in short
      state.transactionsCount = txCount
    }

    if (Number.isSafeInteger(minHeight) && minHeight > 0 && minHeight < state.minHeight) {
      state.minHeight = minHeight
    }
    if (Number.isSafeInteger(maxHeight) && maxHeight > state.maxHeight) {
      state.maxHeight = maxHeight
    }
  },

  setOldOffset(state, offset) {
    state.oldOffset = offset
  },

  markSyncedIds(state, ids) {
    if (!state.syncedIds || typeof state.syncedIds !== 'object') {
      state.syncedIds = {}
    }

    if (Array.isArray(ids)) {
      ids.forEach((id) => {
        if (id !== undefined && id !== null && id !== '') {
          state.syncedIds[String(id)] = true
        }
      })
    }
  },

  clearSyncedIds(state) {
    state.syncedIds = {}
  },

  setNewTxCatchUp(state, value) {
    state.newTxCatchUp = value
  },

  /**
   * Remembers payments whose second signature could not be checked, because the public key could
   * not be fetched.
   * @param {object} state current state
   * @param {{checked?: object[], postponed: object[]}} payload `checked` are the previously
   *   postponed payments that have been checked again
   */
  postponeTransactions(state, { checked = [], postponed }) {
    const transactions = new Map(
      (state.postponedTransactions || []).map((transaction) => [transaction.id, transaction])
    )
    checked.forEach(({ id }) => transactions.delete(id))
    postponed.forEach((transaction) => transactions.set(transaction.id, transaction))
    state.postponedTransactions = [...transactions.values()]
  },

  /**
   * Sets a flag that indicates whether older transactions are being retrieved at the moment.
   * @param {{areTransactionsLoading: boolean}} state module state
   * @param {boolean} value flag value
   */
  areOlderLoading(state, areLoading) {
    state.areOlderLoading = areLoading
  },
  areRecentLoading(state, areLoading) {
    state.areRecentLoading = areLoading
  },
  areTransactionsLoading(state, areLoading) {
    state.areTransactionsLoading = areLoading
  }
}
