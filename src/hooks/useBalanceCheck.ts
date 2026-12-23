import { useStore } from 'vuex'
import { useIntervalFn, useNow } from '@vueuse/core'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Visibility from 'visibilityjs'
import { NodeStatusResult } from '@/lib/nodes/abstract.node'
import { CoinSymbol } from '@/store/modules/wallets/types'

export function useBalanceCheck() {
  const store = useStore()
  const { now } = useNow({ scheduler: (update) => useIntervalFn(update, 500), controls: true })

  const visibilityId = ref<number | boolean | null>(null)

  const chosenCoins = computed<CoinSymbol[]>(
    () => store.getters['wallets/getVisibleOrderedWalletSymbols']
  )
  const isOnline = computed(() => store.getters['isOnline'])
  const coinNodes = computed<NodeStatusResult[]>(() => store.getters['nodes/coins'])
  /** Coins that have at least one node online */
  const onlineCoins = computed(() =>
    [
      ...new Set(
        coinNodes.value.filter((node) => node.status === 'online').map((node) => node.label)
      )
    ].sort()
  )
  const currentTime = computed(() => now.value.getTime())
  const coinsBalanceActual = computed<boolean[]>((previous) => {
    const next = chosenCoins.value.map((coin) => {
      const crypto = coin.symbol.toLowerCase()
      if (crypto === 'adm') {
        return store.state.balanceActualUntil > currentTime.value
      }
      return store.state[crypto].balanceActualUntil > currentTime.value
    })

    // It is computed twice a second, and a new array would render the wallets again every time
    const isSame =
      previous?.length === next.length && next.every((isActual, i) => isActual === previous[i])
    return isSame ? previous : next
  })

  const updateBalance = async () => {
    await store.dispatch('requestBalanceUpdate')
    await store.dispatch('updateBalance', {
      requestedByUser: true
    })
  }

  watch(isOnline, async (newValue) => {
    if (newValue) {
      await updateBalance()
    }
  })

  watch(onlineCoins, async (coins, previousCoins) => {
    // The balance of a coin stays unknown until its own nodes are back, not the ones of any coin
    if (coins.some((coin) => !previousCoins.includes(coin))) {
      await updateBalance()
    }
  })

  onMounted(() => {
    visibilityId.value = Visibility.change(async (event, state) => {
      if (state === 'visible') {
        await updateBalance()
      }
    })
  })

  onUnmounted(() => {
    Visibility.unbind(Number(visibilityId.value))
  })

  return coinsBalanceActual
}
