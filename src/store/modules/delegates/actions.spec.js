import { beforeEach, describe, expect, it, vi } from 'vitest'

const { api } = vi.hoisted(() => ({
  api: {
    voteForDelegates: vi.fn(),
    checkUnconfirmedTransactions: vi.fn(),
    isReady: () => false
  }
}))

vi.mock('../../../lib/adamant-api', () => api)

import actions from './actions'

describe('delegates/voteForDelegates', () => {
  const payload = { votes: ['+key'], address: 'U1' }
  let context

  beforeEach(() => {
    vi.useFakeTimers()
    context = { commit: vi.fn(), dispatch: vi.fn() }
  })

  it.each([
    ['the node rejects them', () => Promise.resolve({ success: false, error: 'Not enough ADM' })],
    ['the request fails', () => Promise.reject(new Error('Network error'))]
  ])('rejects and keeps the chosen delegates if %s', async (_, response) => {
    api.voteForDelegates.mockImplementation(response)

    await expect(actions.voteForDelegates(context, payload)).rejects.toThrow()

    expect(context.commit).not.toHaveBeenCalled()
  })

  it('reloads the delegates after the votes are accepted', async () => {
    api.voteForDelegates.mockResolvedValue({ success: true })

    await actions.voteForDelegates(context, payload)
    expect(context.commit).toHaveBeenCalledWith('reset')

    vi.advanceTimersByTime(15_000)
    expect(context.dispatch).toHaveBeenCalledWith('getDelegates', { address: 'U1' })
  })
})
