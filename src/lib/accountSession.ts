/**
 * Identifies the period between a login and the following logout.
 *
 * Operations with several network requests outlive the screen that started them. Comparing
 * addresses is not enough to tell that such an operation belongs to a finished session: the user
 * may log out and log in to the same account again.
 */
let sessionId = 0

export class SessionChangedError extends Error {
  constructor() {
    super('The account session has changed')
    this.name = 'SessionChangedError'
  }
}

export function getSessionId(): number {
  return sessionId
}

/** Must be called every time the account data is reset */
export function startNewSession(): void {
  sessionId += 1
}

/** Remembers the current session, so that it can be checked after every asynchronous step */
export function createSessionGuard() {
  const initialSessionId = sessionId
  const isActive = () => sessionId === initialSessionId

  return {
    isActive,
    /** @throws {SessionChangedError} if the user has logged out since the guard was created */
    assertActive() {
      if (!isActive()) throw new SessionChangedError()
    }
  }
}
