import { logger } from '@/utils/devTools/logger'
import { ALLOWED_URI_PROTOCOLS } from '@/lib/uriSchemes'
import { isTorMode } from '@/lib/uri'

/**
 * Opens a URL outside the application.
 *
 * Every external link goes through here so that the scheme is checked in one place. On the
 * desktop build the Electron main process turns this into `shell.openExternal`, so the page
 * opens in the user's real browser — with an address bar, an up-to-date engine and their own
 * extensions — instead of in a chrome-less Electron window that cannot be inspected.
 *
 * Some of these URLs are built from node-supplied values (delegate names, explorer links from
 * the wallet spec), which is why the check is not skipped for "internal" links.
 * @returns {boolean} whether the link was opened
 */
export function openExternalLink(url: string | undefined | null): boolean {
  if (!url) return false

  let parsed: URL

  try {
    parsed = new URL(url, window.location.href)
  } catch {
    logger.warn('openExternalLink', `Refused to open an unparsable URL: ${url}`)
    return false
  }

  const scheme = parsed.protocol

  if (!ALLOWED_URI_PROTOCOLS.has(scheme)) {
    logger.warn('openExternalLink', `Refused to open a URL with scheme "${scheme}"`)
    return false
  }

  if (
    isTorMode() &&
    (scheme === 'http:' || scheme === 'https:') &&
    !parsed.hostname.endsWith('.onion') &&
    typeof window.confirm === 'function'
  ) {
    const confirmed = window.confirm(
      `You are in Tor mode. Opening this clearnet link (${parsed.origin}) may reveal your IP address outside Tor. Continue?`
    )
    if (!confirmed) {
      return false
    }
  }

  window.open(url, '_blank', 'resizable,scrollbars,status,noopener,noreferrer')

  return true
}
