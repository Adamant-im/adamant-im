import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, reactive, watch } from 'vue'

const { store } = vi.hoisted(() => ({ store: {} as any }))

vi.mock('vuex', () => ({ useStore: () => store }))
vi.mock('visibilityjs', () => ({ default: { change: () => 1, unbind: () => {} } }))

import { useBalanceCheck } from './useBalanceCheck'

describe('useBalanceCheck', () => {
  let nodes: { label: string; status: string }[]
  let changes: number
  let wrapper: ReturnType<typeof mount>

  beforeEach(() => {
    vi.useFakeTimers()
    nodes = reactive([
      { label: 'eth', status: 'online' },
      { label: 'btc', status: 'offline' }
    ])
    changes = 0
    Object.assign(store, {
      state: reactive({ balanceActualUntil: Date.now() + 5_000, btc: { balanceActualUntil: 0 } }),
      getters: {
        isOnline: true,
        'wallets/getVisibleOrderedWalletSymbols': [{ symbol: 'ADM' }, { symbol: 'BTC' }],
        get 'nodes/coins'() {
          return nodes
        }
      },
      dispatch: vi.fn().mockResolvedValue(undefined)
    })
    wrapper = mount(
      defineComponent({
        setup() {
          const balances = useBalanceCheck()
          watch(balances, () => (changes += 1))
          return () => h('p', balances.value.join())
        }
      })
    )
  })

  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('changes only when the state of a balance does', async () => {
    expect(wrapper.text()).toBe('true,false')

    await vi.advanceTimersByTimeAsync(4_000)
    expect(changes).toBe(0)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(changes).toBe(1)
    expect(wrapper.text()).toBe('false,false')
  })

  it('updates the balances when the nodes of one more coin are back', async () => {
    nodes[1].status = 'online'
    await nextTick()
    expect(store.dispatch).toHaveBeenCalledWith('updateBalance', { requestedByUser: true })

    store.dispatch.mockClear()
    nodes[1].status = 'offline'
    await nextTick()
    expect(store.dispatch).not.toHaveBeenCalled()
  })
})
