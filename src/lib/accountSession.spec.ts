import { describe, expect, it } from 'vitest'
import { createSessionGuard, SessionChangedError, startNewSession } from './accountSession'

describe('createSessionGuard', () => {
  it('is active until the account data is reset', () => {
    const guard = createSessionGuard()
    expect(guard.isActive()).toBe(true)
    expect(() => guard.assertActive()).not.toThrow()

    startNewSession()
    expect(guard.isActive()).toBe(false)
    expect(() => guard.assertActive()).toThrow(SessionChangedError)
    expect(createSessionGuard().isActive()).toBe(true)
  })
})
