<template>
  <slot
    :status="status"
    :query-status="queryStatus"
    :inconsistentStatus="inconsistentStatus"
    :refetch="refetch"
  />
</template>

<script lang="ts">
import { computed, defineComponent, PropType, watch } from 'vue'
import { useStore } from 'vuex'
import { useTransactionStatusQuery } from '@/hooks/queries/transaction'
import {
  Cryptos,
  CryptoSymbol,
  TransactionAdditionalStatus,
  TransactionStatus,
  tsIcon
} from '@/lib/constants'
import type { NormalizedChatMessageTransaction } from '@/lib/chat/helpers/normalizeMessage'
import { useTransactionAdditionalStatus } from '@/components/transactions/hooks/useTransactionAdditionalStatus'
import { isStringEqualCI } from '@/lib/textHelpers'
import {
  forgetTransactionFinalStatus,
  hasTransactionFinalStatusInSession,
  makeTransactionStatusSessionKey,
  rememberTransactionFinalStatus,
  syncTransactionStatusSession
} from './sessionFinalStatusCache'

export default defineComponent({
  props: {
    /**
     * Transaction ID
     */
    transaction: {
      type: Object as PropType<NormalizedChatMessageTransaction>,
      required: true
    }
  },
  setup(props) {
    const store = useStore()
    syncTransactionStatusSession(store.state.address)

    const transactionId = computed(() =>
      props.transaction.type === 'ADM' ? props.transaction.id : props.transaction.hash
    )
    const crypto = computed(() => props.transaction.type as CryptoSymbol)
    const localAdditionalStatus = useTransactionAdditionalStatus(
      computed(() => props.transaction as any),
      crypto
    )
    const localResolvedStatus = computed(() =>
      localAdditionalStatus.value === TransactionAdditionalStatus.INSTANT_SEND
        ? TransactionStatus.CONFIRMED
        : props.transaction.status
    )
    const partnerId = computed(() =>
      isStringEqualCI(props.transaction.senderId, store.state.address)
        ? props.transaction.recipientId
        : props.transaction.senderId
    )

    const isSupportedCrypto = computed(() => {
      return props.transaction.type in Cryptos
    })
    const queryKnownStatus = computed(() => props.transaction.status)
    const sessionTransactionKey = computed(() =>
      makeTransactionStatusSessionKey(store.state.address, crypto.value, transactionId.value)
    )
    const skipAutoQuery = computed(() =>
      hasTransactionFinalStatusInSession(sessionTransactionKey.value, localResolvedStatus.value)
    )
    const queryEnabled = computed(() => {
      return isSupportedCrypto.value && !!transactionId.value && !skipAutoQuery.value
    })

    const { transaction, queryStatus, status, inconsistentStatus, additionalStatus, refetch } =
      useTransactionStatusQuery(transactionId, crypto, {
        enabled: queryEnabled,
        knownStatus: queryKnownStatus,
        knownAdmTransaction: computed(() => props.transaction)
      })

    watch(
      transaction,
      (liveTransaction) => {
        const resolvedLiveTransaction = liveTransaction as any

        if (
          queryStatus.value !== 'success' ||
          !resolvedLiveTransaction ||
          !partnerId.value ||
          !props.transaction.hash
        ) {
          return
        }

        rememberTransactionFinalStatus(sessionTransactionKey.value, status.value)

        store.commit('chat/updateCryptoTransferMessage', {
          partnerId: partnerId.value,
          id: props.transaction.id,
          hash: props.transaction.hash,
          status: status.value,
          confirmations: resolvedLiveTransaction.confirmations,
          isInclusionCorroborated:
            crypto.value === Cryptos.ADM &&
            status.value === TransactionStatus.CONFIRMED &&
            resolvedLiveTransaction.isInclusionCorroborated === true
              ? true
              : undefined,
          instantlock:
            'instantlock' in resolvedLiveTransaction
              ? resolvedLiveTransaction.instantlock
              : undefined,
          instantlock_internal:
            'instantlock_internal' in resolvedLiveTransaction
              ? resolvedLiveTransaction.instantlock_internal
              : undefined,
          instantsend:
            additionalStatus.value === TransactionAdditionalStatus.INSTANT_SEND ||
            ('instantsend' in resolvedLiveTransaction
              ? resolvedLiveTransaction.instantsend
              : undefined)
        })
      },
      { immediate: true }
    )

    watch(
      status,
      (resolvedStatus) => {
        if (!partnerId.value || !props.transaction.hash) {
          return
        }

        rememberTransactionFinalStatus(sessionTransactionKey.value, resolvedStatus)

        if (
          resolvedStatus !== TransactionStatus.CONFIRMED &&
          resolvedStatus !== TransactionStatus.REJECTED &&
          resolvedStatus !== TransactionStatus.INVALID
        ) {
          return
        }

        store.commit('chat/updateCryptoTransferMessage', {
          partnerId: partnerId.value,
          id: props.transaction.id,
          hash: props.transaction.hash,
          status: resolvedStatus
        })
      },
      { immediate: true }
    )

    const refetchTransactionStatus = async () => {
      forgetTransactionFinalStatus(sessionTransactionKey.value)

      if (partnerId.value && props.transaction.hash) {
        store.commit('chat/updateCryptoTransferMessage', {
          partnerId: partnerId.value,
          id: props.transaction.id,
          hash: props.transaction.hash,
          status: TransactionStatus.PENDING
        })
      }

      return refetch()
    }

    const transactionStatus = computed(() => {
      if (props.transaction.type === 'UNKNOWN_CRYPTO') {
        return TransactionStatus.UNKNOWN
      }

      if (
        queryEnabled.value &&
        queryStatus.value === 'pending' &&
        localResolvedStatus.value === TransactionStatus.INVALID
      ) {
        return TransactionStatus.PENDING
      }

      if (!queryEnabled.value || queryStatus.value === 'pending') {
        return localResolvedStatus.value
      }

      return status.value
    })

    const statusIcon = computed(() => tsIcon(transactionStatus.value))

    return {
      queryStatus,
      status: transactionStatus,
      inconsistentStatus,
      statusIcon,
      refetch: refetchTransactionStatus
    }
  }
})
</script>
