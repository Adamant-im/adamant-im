import { beforeEach, describe, expect, it, vi } from 'vitest'

const getTransactions = vi.hoisted(() => vi.fn())

vi.mock('@/lib/adamant-api', () => ({ TX_CHUNK_SIZE: 25, getTransactions }))
vi.mock('@/lib/nodes/adm', () => ({ default: {} }))
vi.mock('@/lib/reset-state', () => ({ resetState: vi.fn() }))

import actions from './adm-actions'
import mutations from './adm-mutations'
import getInitialState from './adm-state'

describe('ADM history pagination', () => {
  let context

  beforeEach(() => {
    getTransactions.mockReset()
    const state = { ...getInitialState(), address: 'U111111' }
    context = { state, commit: (name, payload) => mutations[name](state, payload) }
  })

  it('goes on to the next page when a whole page fails verification', async () => {
    // 25 rows, none of them can be verified, and one valid payment after them
    getTransactions.mockImplementation(async ({ offset = 0 }) => ({
      success: true,
      transactions: offset > 0 ? [{ id: '1', timestamp: 1 }] : [],
      rows: offset > 0 ? [{ id: '1', timestamp: 1 }] : [],
      postponed: [],
      fetchedCount: Math.min(26 - offset, 25),
      minHeight: 500,
      maxHeight: 900
    }))

    await actions.getOldTransactions(context)
    expect(context.state.bottomReached).toBe(false)
    expect(context.state.oldOffset).toBe(25)

    await actions.getOldTransactions(context)
    expect(getTransactions.mock.calls[1][0]).not.toHaveProperty('toHeight')
    expect(context.state.transactions).toHaveProperty('1')
    expect(context.state.oldOffset).toBe(26)
    expect(context.state.bottomReached).toBe(true)
  })
})
