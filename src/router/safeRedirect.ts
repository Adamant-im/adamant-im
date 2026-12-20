const CHAT_PARTNER_SEGMENT_RE = /^[A-Za-z0-9_-]{1,64}$/
const CRYPTO_SEGMENT_RE = /^[A-Za-z0-9_-]{2,16}$/
const TX_ID_SEGMENT_RE = /^[A-Za-z0-9_-]{1,128}$/
const ALLOWED_OPTIONS_SUBROUTES = new Set(['nodes', 'wallets', 'export-keys', 'dev-screens'])

function isAllowedInternalPath(path: string): boolean {
  const normalized = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
  const segments = normalized.split('/').slice(1)

  if (segments.length === 1) {
    return (
      segments[0] === 'chats' ||
      segments[0] === 'home' ||
      segments[0] === 'wallets' ||
      segments[0] === 'options'
    )
  }

  if (segments.length === 2) {
    if (segments[0] === 'chats') {
      return CHAT_PARTNER_SEGMENT_RE.test(segments[1])
    }
    if (segments[0] === 'options') {
      return ALLOWED_OPTIONS_SUBROUTES.has(segments[1])
    }
    if (segments[0] === 'transactions') {
      return CRYPTO_SEGMENT_RE.test(segments[1])
    }
    return false
  }

  if (segments.length === 3 && segments[0] === 'transactions') {
    return CRYPTO_SEGMENT_RE.test(segments[1]) && TX_ID_SEGMENT_RE.test(segments[2])
  }

  return false
}

/**
 * Validates an untrusted `route.query.from` value against a strict internal route allowlist.
 * Rejects protocol-relative URLs (`//evil.com`), schemes (`https://`, `javascript:`),
 * path traversal (`..`), control characters, and query/fragment injection.
 */
export function getSafeInternalRedirect(rawFrom: unknown): string | null {
  if (typeof rawFrom !== 'string') return null
  const trimmed = rawFrom.trim()
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('://') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return null
  }

  return isAllowedInternalPath(trimmed) ? trimmed : null
}

/**
 * Validates that an untrusted `route.query.from` value points strictly to an internal chats route.
 */
export function getSafeChatsRedirect(rawFrom: unknown): string | null {
  const safePath = getSafeInternalRedirect(rawFrom)
  if (!safePath) return null
  return safePath === '/chats' || safePath.startsWith('/chats/') ? safePath : null
}
