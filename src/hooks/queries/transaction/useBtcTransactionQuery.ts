import { MaybeRef, unref } from 'vue'
import { useStore } from 'vuex'
import { useQuery } from '@tanstack/vue-query'
import { getSessionId } from '@/lib/accountSession'
import { Cryptos } from '@/lib/constants'
import { btcIndexer } from '@/lib/nodes'
import { BtcTransaction } from '@/lib/nodes/types/transaction'
import { PendingTransaction, PendingTxStore } from '@/lib/pending-transactions'
import { refetchIntervalFactory, refetchOnMountFn, retryDelayFactory, retryFactory } from './utils'
import { UseTransactionQueryParams } from './types'

/**
 * @param transactionId - BTC transaction ID
 * @param params - Hook params
 */
export function useBtcTransactionQuery(
  transactionId: MaybeRef<string>,
  params: UseTransactionQueryParams = {}
) {
  const store = useStore()

  return useQuery<BtcTransaction | PendingTransaction>({
    queryKey: ['transaction', Cryptos.BTC, getSessionId(), transactionId],
    queryFn: () => btcIndexer.getTransaction(unref(transactionId), store.state.btc.address),
    initialData: () => {
      const pendingTransaction = PendingTxStore.get(Cryptos.BTC, store.state.btc.address)
      if (pendingTransaction?.id === unref(transactionId)) {
        return pendingTransaction
      }
    },
    retry: retryFactory(Cryptos.BTC, transactionId, () => store.state.btc.address),
    retryDelay: retryDelayFactory(Cryptos.BTC, transactionId, () => store.state.btc.address),
    refetchInterval: ({ state }) =>
      refetchIntervalFactory(Cryptos.BTC, state.status, state.data, state.error),
    refetchOnWindowFocus: false,
    refetchOnMount: params?.refetchOnMount ?? (({ state }) => refetchOnMountFn(state.data)),
    enabled: params.enabled
  })
}
