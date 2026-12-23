import { readonly, ref } from 'vue'

/**
 * Identifies the period between a login and the following logout.
 *
 * Operations with several network requests outlive the screen that started them. Comparing
 * addresses is not enough to tell that such an operation belongs to a finished session: the user
 * may log out and log in to the same account again.
 */
const sessionIdRef = ref(0)

export class SessionChangedError extends Error {
  constructor() {
    super('The account session has changed')
    this.name = 'SessionChangedError'
  }
}

export function getSessionId(): number {
  return sessionIdRef.value
}

export function useSessionId() {
  return readonly(sessionIdRef)
}

/** Must be called every time the account data is reset */
export function startNewSession(): void {
  sessionIdRef.value += 1
}

export type SessionGuard = ReturnType<typeof createSessionGuard>

/** Remembers the current session, so that it can be checked after every asynchronous step */
export function createSessionGuard() {
  const initialSessionId = sessionIdRef.value
  const isActive = () => sessionIdRef.value === initialSessionId

  return {
    isActive,
    /** @throws {SessionChangedError} if the user has logged out since the guard was created */
    assertActive() {
      if (!isActive()) throw new SessionChangedError()
    }
  }
}
