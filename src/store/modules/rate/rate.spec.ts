import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'vuex'

const { client } = vi.hoisted(() => ({
  client: { getAllRates: vi.fn(), getHistory: vi.fn() }
}))

vi.mock('@/lib/nodes/rate-info-service', () => ({ default: client }))

import rate from './index'
import { cloneState } from '@/lib/cloneState'

describe('rate', () => {
  const timestamp = 1_700_000_000
  let store: any

  beforeEach(() => {
    vi.clearAllMocks()
    store = createStore({
      state: { options: { currentRate: 'USD' } } as any,
      modules: { rate: { ...rate, namespaced: true, state: cloneState(rate.state) } as any }
    })
  })

  it('shows an ellipsis while the rate is not known', () => {
    expect(store.getters['rate/historyRate'](timestamp, 2, 'ADM')).toBe('… USD')
    expect(store.getters['rate/rate'](2, 'ADM')).toBe('…')
  })

  it('requests the rates of the same time once and shows them', async () => {
    client.getHistory.mockResolvedValue({
      success: true,
      result: [{ tickers: { 'ADM/USD': 0.5 } }]
    })

    await Promise.all([
      store.dispatch('rate/getHistoryRates', { timestamp }),
      store.dispatch('rate/getHistoryRates', { timestamp })
    ])
    await store.dispatch('rate/getHistoryRates', { timestamp })

    expect(client.getHistory).toHaveBeenCalledTimes(1)
    expect(store.getters['rate/historyRate'](timestamp, 3, 'ADM')).toBe('1.50 USD')
  })

  it('requests the rates again after the service was not available', async () => {
    client.getHistory.mockRejectedValueOnce(new Error('Network error'))
    client.getHistory.mockResolvedValueOnce({ success: true, result: [] })

    await expect(store.dispatch('rate/getHistoryRates', { timestamp })).resolves.toBeUndefined()
    await store.dispatch('rate/getHistoryRates', { timestamp })

    expect(client.getHistory).toHaveBeenCalledTimes(2)
  })

  it('does not show zero balances in fiat if the rates were not loaded', async () => {
    client.getAllRates.mockResolvedValue({ success: false })

    await store.dispatch('rate/getAllRates')

    expect(store.state.rate.isLoaded).toBe(false)
  })
})
