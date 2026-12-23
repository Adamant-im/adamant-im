import { useQuery } from '@tanstack/vue-query'
import { MaybeRef, unref } from 'vue'
import { useStore } from 'vuex'
import { refetchIntervalFactory, refetchOnMountFn, retryDelayFactory, retryFactory } from './utils'

import { DecodedChatMessageTransaction, decodeTransaction } from '@/lib/adamant-api'
import * as admApi from '@/lib/adamant-api'
import { createSessionGuard, getSessionId } from '@/lib/accountSession'
import { Cryptos, TransactionStatus, TransactionStatusType } from '@/lib/constants'
import { isStringEqualCI } from '@/lib/textHelpers'
import { UseTransactionQueryParams } from './types'

/** How many times an included but uncorroborated transfer is checked at the usual rate */
const UNCORROBORATED_FAST_ATTEMPTS = 5
/** How often it is checked afterwards, e.g. while only one ADM node is available */
export const UNCORROBORATED_REFETCH_INTERVAL = 60_000

const fetchTransaction = async (transactionId: string, currentUserAdmAddress: string) => {
  const rawTransaction = await admApi.getTransaction(transactionId)
  if (!rawTransaction) throw new Error('Transaction not found')
  if (!rawTransaction.id) throw new Error('Invalid transaction response: missing ID')

  const transaction = decodeTransaction(rawTransaction, currentUserAdmAddress)
  if (
    !currentUserAdmAddress ||
    (!isStringEqualCI(transaction.senderId, currentUserAdmAddress) &&
      !isStringEqualCI(transaction.recipientId, currentUserAdmAddress))
  ) {
    throw new Error('Transaction does not belong to the current account')
  }
  const status =
    transaction.isInclusionCorroborated === true && transaction.confirmations >= 1
      ? TransactionStatus.CONFIRMED
      : TransactionStatus.REGISTERED

  return {
    ...transaction,
    status,
    amount: transaction.amount / 1e8,
    fee: transaction.fee / 1e8
  }
}

export function useAdmTransactionQuery(
  transactionId: MaybeRef<string>,
  params: UseTransactionQueryParams = {}
) {
  const store = useStore()
  const toTransactionStatusShape = (
    transaction?: DecodedChatMessageTransaction
  ): { status?: TransactionStatusType; timestamp?: number } | undefined => transaction

  /**
   * A transfer that is already in a block but not corroborated by a second node stays
   * `REGISTERED` for as long as no second node is available, so it must not be polled at the
   * rate meant for new transfers. The slow check still picks the second node up once it appears.
   */
  const isWaitingForSecondNode = (
    transaction: DecodedChatMessageTransaction | undefined,
    updateCount: number
  ) =>
    Number(transaction?.confirmations) >= 1 &&
    transaction?.isInclusionCorroborated !== true &&
    updateCount >= UNCORROBORATED_FAST_ATTEMPTS

  const sessionId = getSessionId()

  return useQuery({
    queryKey: ['transaction', Cryptos.ADM, sessionId, transactionId],
    queryFn: async () => {
      const session = createSessionGuard()
      const transaction = await fetchTransaction(unref(transactionId), store.state.address)
      session.assertActive()
      return transaction
    },
    retry: retryFactory(Cryptos.ADM, transactionId, () => store.state.address),
    retryDelay: retryDelayFactory(Cryptos.ADM, transactionId, () => store.state.address),
    refetchInterval: ({ state }) => {
      const interval = refetchIntervalFactory(
        Cryptos.ADM,
        state.status,
        toTransactionStatusShape(state.data),
        state.error
      )

      return interval !== false && isWaitingForSecondNode(state.data, state.dataUpdateCount)
        ? Math.max(interval, UNCORROBORATED_REFETCH_INTERVAL)
        : interval
    },
    refetchOnWindowFocus: false,
    refetchOnMount:
      params?.refetchOnMount ??
      (({ state }) => refetchOnMountFn(toTransactionStatusShape(state.data))),
    enabled: params.enabled
  })
}
