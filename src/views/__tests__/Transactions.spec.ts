import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { reactive } from 'vue'

const { store } = vi.hoisted(() => ({ store: {} as any }))

vi.mock('vuex', () => ({ useStore: () => store }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('vue-router', () => ({
  useRoute: () => ({ matched: [{}, {}], meta: {}, params: {} }),
  useRouter: () => ({ push: vi.fn() }),
  onBeforeRouteUpdate: vi.fn()
}))
vi.mock('@/router/navigationGuard', () => ({ default: {} }))
vi.mock('@/hooks/useAccountViewState', () => ({
  useAccountViewState: () => ({ sidebarLayoutRef: undefined, isRestoringAccountScroll: false })
}))
vi.mock('@/components/TransactionListItem.vue', () => ({ default: { template: '<i />' } }))

import Transactions from '../Transactions.vue'
import { AllNodesOfflineError } from '@/lib/nodes/utils/errors'

describe('Transactions', () => {
  const nodes = reactive([{ status: 'offline' }])

  beforeEach(() => {
    nodes[0].status = 'offline'
    Object.assign(store, {
      state: { options: {}, IDBReady: false, usdt: { address: '0x1' } },
      getters: {
        isOnline: true,
        'options/isLoginViaPassword': false,
        'usdt/areRecentLoading': false,
        'usdt/areOlderLoading': false,
        'usdt/sortedTransactions': [],
        get 'nodes/eth'() {
          return nodes
        }
      },
      commit: vi.fn(),
      dispatch: vi.fn().mockRejectedValueOnce(new AllNodesOfflineError('eth')).mockResolvedValue({})
    })
  })

  it('repeats a failed first request once the nodes of the coin are back online', async () => {
    const wrapper = shallowMount(Transactions, { props: { crypto: 'USDT' } })
    await flushPromises()
    const isReady = () => wrapper.find('navigation-wrapper-stub').attributes('readytoshow')
    expect(store.dispatch).toHaveBeenCalledTimes(1)
    expect(isReady()).toBe('false')

    nodes[0].status = 'online'
    await flushPromises()

    expect(store.dispatch).toHaveBeenCalledTimes(2)
    expect(store.dispatch).toHaveBeenLastCalledWith('usdt/getNewTransactions')
    expect(isReady()).toBe('true')
  })
})
