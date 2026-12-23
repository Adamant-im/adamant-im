import { computed, MaybeRef, Ref, unref, watch } from 'vue'
import { useStore } from 'vuex'
import { CryptoSymbol, isEthBased, TransactionStatus, TransactionStatusType } from '@/lib/constants'
import { CoinTransaction } from '@/lib/nodes/types/transaction'
import { ETH_SHARED_NONCE_LOCK_KEY, PendingTxStore } from '@/lib/pending-transactions'

export function useClearPendingTransaction(
  crypto: MaybeRef<CryptoSymbol>,
  transaction: Ref<CoinTransaction | undefined>,
  transactionStatus?: MaybeRef<TransactionStatusType | undefined>
) {
  const store = useStore()
  const resolvedStatus = computed(() => unref(transactionStatus) ?? transaction.value?.status)

  watch(
    resolvedStatus,
    (status, previousStatus) => {
      const cryptoSymbol = unref(crypto)
      const cryptoModule = cryptoSymbol.toLowerCase()
      const currentTransaction = transaction.value
      const senderId = store.state?.[cryptoModule]?.address

      const pendingTransaction = PendingTxStore.get(cryptoSymbol, senderId)
      const isPendingTransaction =
        !!pendingTransaction && pendingTransaction.id === currentTransaction?.id
      const hasStatusChanged = status !== previousStatus
      const shouldRefreshStore =
        status === TransactionStatus.REGISTERED ||
        status === TransactionStatus.CONFIRMED ||
        status === TransactionStatus.REJECTED
      const isFinalized =
        status === TransactionStatus.CONFIRMED || status === TransactionStatus.REJECTED

      if (!isPendingTransaction || !status || !hasStatusChanged || !shouldRefreshStore) {
        return
      }

      if (isFinalized) {
        const pendingHash = pendingTransaction.hash || pendingTransaction.id
        PendingTxStore.removeIfHash(cryptoSymbol, pendingHash, senderId)
        if (isEthBased(cryptoSymbol)) {
          PendingTxStore.removeIfHash(ETH_SHARED_NONCE_LOCK_KEY, pendingHash, senderId)
        }
      }

      void store.dispatch(`${cryptoModule}/getNewTransactions`)
    },
    {
      immediate: true
    }
  )
}
