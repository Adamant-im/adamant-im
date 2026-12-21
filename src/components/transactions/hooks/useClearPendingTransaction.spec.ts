import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { createStore } from 'vuex'
import { useClearPendingTransaction } from './useClearPendingTransaction'

const pendingTxStoreMock = vi.hoisted(() => ({
  get: vi.fn(),
  remove: vi.fn(),
  removeIfHash: vi.fn()
}))

vi.mock('@/lib/pending-transactions', () => ({
  PendingTxStore: pendingTxStoreMock,
  ETH_SHARED_NONCE_LOCK_KEY: 'ETH_SHARED_NONCE'
}))

const createStoreMock = () => {
  return createStore({
    modules: {
      btc: {
        namespaced: true,
        actions: {
          getNewTransactions: vi.fn()
        }
      }
    }
  })
}

describe('useClearPendingTransaction', () => {
  it('refreshes BTC transactions when a pending transaction becomes registered', async () => {
    pendingTxStoreMock.get.mockReturnValue({ id: 'tx-1' })

    const store = createStoreMock()
    const dispatchSpy = vi.spyOn(store, 'dispatch')

    const transaction = ref({
      id: 'tx-1',
      status: 'PENDING'
    })
    const status = ref('PENDING')

    const TestComponent = defineComponent({
      setup() {
        useClearPendingTransaction('BTC', transaction as any, status as any)
        return () => h('div')
      }
    })

    mount(TestComponent, {
      global: {
        plugins: [store]
      }
    })

    status.value = 'REGISTERED'
    await nextTick()

    expect(dispatchSpy).toHaveBeenCalledWith('btc/getNewTransactions')
    expect(pendingTxStoreMock.removeIfHash).not.toHaveBeenCalled()
  })

  it('removes pending transaction and refreshes BTC list when status becomes rejected', async () => {
    pendingTxStoreMock.get.mockReturnValue({ id: 'tx-1' })

    const store = createStoreMock()
    const dispatchSpy = vi.spyOn(store, 'dispatch')

    const transaction = ref({
      id: 'tx-1',
      status: 'PENDING'
    })
    const status = ref('PENDING')

    const TestComponent = defineComponent({
      setup() {
        useClearPendingTransaction('BTC', transaction as any, status as any)
        return () => h('div')
      }
    })

    mount(TestComponent, {
      global: {
        plugins: [store]
      }
    })

    status.value = 'REJECTED'
    await nextTick()

    expect(pendingTxStoreMock.removeIfHash).toHaveBeenCalledWith('BTC', 'tx-1', undefined)
    expect(dispatchSpy).toHaveBeenCalledWith('btc/getNewTransactions')
  })

  it('does nothing while neither the transaction nor a pending one is known', async () => {
    pendingTxStoreMock.get.mockReset().mockReturnValue(null)
    pendingTxStoreMock.removeIfHash.mockClear()

    const store = createStoreMock()
    const dispatchSpy = vi.spyOn(store, 'dispatch')
    const status = ref('PENDING')

    const TestComponent = defineComponent({
      setup() {
        useClearPendingTransaction('BTC', ref(undefined) as any, status as any)
        return () => h('div')
      }
    })
    mount(TestComponent, { global: { plugins: [store] } })

    status.value = 'REJECTED'
    await nextTick()

    expect(pendingTxStoreMock.removeIfHash).not.toHaveBeenCalled()
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('clears both token and ETH_SHARED_NONCE lock when an ERC-20 transaction becomes rejected', async () => {
    pendingTxStoreMock.get.mockReset().mockReturnValue({ id: '0xeth1', hash: '0xeth1' })
    pendingTxStoreMock.removeIfHash.mockClear()

    const store = createStore({
      modules: {
        usdt: {
          namespaced: true,
          state: { address: '0xSender' },
          actions: { getNewTransactions: vi.fn() }
        }
      }
    })
    const transaction = ref({ id: '0xeth1', hash: '0xeth1', status: 'PENDING' })
    const status = ref('PENDING')

    const TestComponent = defineComponent({
      setup() {
        useClearPendingTransaction('USDT', transaction as any, status as any)
        return () => h('div')
      }
    })

    mount(TestComponent, { global: { plugins: [store] } })

    status.value = 'REJECTED'
    await nextTick()

    expect(pendingTxStoreMock.removeIfHash).toHaveBeenCalledWith('USDT', '0xeth1', '0xSender')
    expect(pendingTxStoreMock.removeIfHash).toHaveBeenCalledWith(
      'ETH_SHARED_NONCE',
      '0xeth1',
      '0xSender'
    )
  })
})
