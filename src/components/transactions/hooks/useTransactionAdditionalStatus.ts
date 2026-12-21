import { computed, MaybeRef, Ref, unref } from 'vue'
import {
  Cryptos,
  CryptoSymbol,
  TransactionAdditionalStatus,
  TransactionAdditionalStatusType,
  TransactionStatus
} from '@/lib/constants'

type TransactionWithAdditionalStatus = {
  status?: string
  timestamp?: number
  instantlock?: boolean
  instantlock_internal?: boolean
  instantsend?: boolean
}

export function useTransactionAdditionalStatus(
  transaction: Ref<any>,
  crypto: MaybeRef<CryptoSymbol>
) {
  return computed<TransactionAdditionalStatusType>(() => {
    const currentTransaction = transaction.value as TransactionWithAdditionalStatus | undefined

    if (!currentTransaction?.status) {
      return TransactionAdditionalStatus.NONE
    }

    const hasCorroboratedInstantLock =
      Boolean(currentTransaction.timestamp) &&
      Boolean(
        currentTransaction.instantsend ||
        currentTransaction.instantlock ||
        currentTransaction.instantlock_internal
      )

    if (
      unref(crypto) === Cryptos.DASH &&
      currentTransaction.status === TransactionStatus.REGISTERED &&
      hasCorroboratedInstantLock
    ) {
      return TransactionAdditionalStatus.INSTANT_SEND
    }

    if (
      unref(crypto) === Cryptos.ADM &&
      currentTransaction.status === TransactionStatus.REGISTERED
    ) {
      return TransactionAdditionalStatus.ADM_REGISTERED
    }

    return TransactionAdditionalStatus.NONE
  })
}
