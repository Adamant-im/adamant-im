import { PendingTransactionError } from './errors'
import { PendingTxStore } from './storage'

export const ETH_SHARED_NONCE_LOCK_KEY = 'ETH_SHARED_NONCE'

type TxFinalizeChecker = (hash: string) => Promise<boolean>

/**
 * Asserts that there is no pending transaction for the given crypto
 *
 * @param crypto e.g. 'ETH' | 'BTC'
 * @param nonce Current nonce
 * @param senderId Active wallet sender address for ownership scoping
 */
export function assertNoPendingTransaction(
  crypto: string,
  nonce: string | number | bigint,
  senderId?: string
) {
  const pendingTransaction = PendingTxStore.get(crypto, senderId)
  if (!pendingTransaction) {
    return
  }

  const pendingCrypto = pendingTransaction.crypto ?? crypto
  const nonceProvided = pendingTransaction.nonce != undefined && nonce != undefined
  if (nonceProvided && Number(nonce) <= Number(pendingTransaction.nonce)) {
    throw new PendingTransactionError(pendingTransaction, pendingCrypto)
  }
  if (!nonceProvided && !pendingTransaction.confirmations) {
    throw new PendingTransactionError(pendingTransaction, pendingCrypto)
  }
}

/**
 * Invalidates previous pending transaction.
 * If transaction is finalized then it will be removed from the store.
 *
 * @param crypto  e.g. 'ETH' | 'BTC'
 * @param checkTransactionFinalized Must return `true` if transaction was written to blockchain.
 * @param senderId Active wallet sender address for ownership scoping
 */
export async function invalidatePendingTransaction(
  crypto: string,
  checkTransactionFinalized: TxFinalizeChecker,
  senderId?: string
) {
  const pendingTransaction = PendingTxStore.get(crypto, senderId)
  if (!pendingTransaction) {
    return
  }

  const isFinalized = await checkTransactionFinalized(pendingTransaction.hash)
  if (isFinalized) {
    PendingTxStore.removeIfHash(crypto, pendingTransaction.hash, senderId)
  }
}
