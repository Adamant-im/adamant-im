import { PendingTransaction } from './types'
import { TypedStorage } from '@/lib/typed-storage'
import { isStringEqualCI } from '@/lib/textHelpers'

type PendingTransactionsState = {
  [key: string]: PendingTransaction
}

const PENDING_TRANSACTION_STORAGE_KEY = 'PENDING_TRANSACTIONS'

const storage = new TypedStorage(
  PENDING_TRANSACTION_STORAGE_KEY,
  {} as PendingTransactionsState,
  window.sessionStorage
)

const makeScopedKey = (coin: string, senderId?: string) =>
  senderId ? `${coin}:${senderId.toLowerCase()}` : coin

export const PendingTxStore = {
  get(coin: string, senderId?: string): PendingTransaction | null {
    const state = storage.getItem()

    if (senderId) {
      const scoped = state[makeScopedKey(coin, senderId)]
      if (
        scoped &&
        typeof scoped.senderId === 'string' &&
        isStringEqualCI(scoped.senderId, senderId)
      ) {
        return scoped
      }

      const legacy = state[coin]
      if (
        legacy &&
        typeof legacy.senderId === 'string' &&
        isStringEqualCI(legacy.senderId, senderId)
      ) {
        return legacy
      }

      return null
    }

    if (state[coin]) {
      return state[coin]
    }

    const prefix = `${coin}:`
    const matchingKey = Object.keys(state).find((key) => key.startsWith(prefix))
    return matchingKey ? state[matchingKey] || null : null
  },
  save(coin: string, transaction: PendingTransaction, senderId?: string) {
    const state = { ...storage.getItem() }
    const owner = senderId ?? transaction?.senderId
    const key = makeScopedKey(coin, owner)
    state[key] = transaction

    // Remove any legacy unscoped entry for the same coin/sender to avoid duplicates
    if (owner && state[coin] && isStringEqualCI(state[coin]?.senderId ?? '', owner)) {
      delete state[coin]
    }

    storage.setItem(state)
  },
  remove(coin: string, senderId?: string) {
    const state = { ...storage.getItem() }

    if (senderId) {
      delete state[makeScopedKey(coin, senderId)]
      if (state[coin] && isStringEqualCI(state[coin]?.senderId ?? '', senderId)) {
        delete state[coin]
      }
    } else {
      delete state[coin]
      const prefix = `${coin}:`
      for (const key of Object.keys(state)) {
        if (key.startsWith(prefix)) {
          delete state[key]
        }
      }
    }

    storage.setItem(state)
  },
  /** Removes the entry only if it still belongs to the given transaction */
  removeIfHash(coin: string, txHash: string, senderId?: string) {
    const existing = this.get(coin, senderId)
    const existingHash = existing?.hash || existing?.id
    if (existing && existingHash && txHash && isStringEqualCI(existingHash, txHash)) {
      this.remove(coin, senderId ?? existing.senderId)
    }
  },
  clear() {
    storage.removeItem()
  }
}
