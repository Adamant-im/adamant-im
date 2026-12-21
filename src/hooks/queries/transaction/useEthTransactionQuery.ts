import { MaybeRef, unref } from 'vue'
import { useStore } from 'vuex'
import { useQuery } from '@tanstack/vue-query'
import { getSessionId } from '@/lib/accountSession'
import { eth } from '@/lib/nodes'
import { Cryptos } from '@/lib/constants'
import { EthTransaction } from '@/lib/nodes/types/transaction'
import { PendingTransaction, PendingTxStore } from '@/lib/pending-transactions'
import { refetchIntervalFactory, refetchOnMountFn, retryDelayFactory, retryFactory } from './utils'
import { UseTransactionQueryParams } from './types'

export function useEthTransactionQuery(
  transactionId: MaybeRef<string>,
  params: UseTransactionQueryParams = {}
) {
  const store = useStore()

  return useQuery<EthTransaction, PendingTransaction>({
    queryKey: ['transaction', Cryptos.ETH, getSessionId(), transactionId],
    queryFn: () => eth.getEthTransaction(unref(transactionId), store.state.eth.address),
    initialData: () => {
      const pendingTransaction = PendingTxStore.get(Cryptos.ETH, store.state.eth.address)
      if (pendingTransaction?.id === unref(transactionId)) {
        return pendingTransaction
      }
    },
    retry: retryFactory(Cryptos.ETH, transactionId, () => store.state.eth.address),
    retryDelay: retryDelayFactory(Cryptos.ETH, transactionId, () => store.state.eth.address),
    refetchInterval: ({ state }) =>
      refetchIntervalFactory(Cryptos.ETH, state.status, state.data, state.error),
    refetchOnWindowFocus: false,
    refetchOnMount: params?.refetchOnMount ?? (({ state }) => refetchOnMountFn(state.data)),
    enabled: params.enabled
  })
}
