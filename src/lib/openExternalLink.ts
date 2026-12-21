import { logger } from '@/utils/devTools/logger'
import { ALLOWED_URI_PROTOCOLS } from '@/lib/uriSchemes'
import { isTorMode } from '@/lib/uri'
import { i18n } from '@/i18n'

/**
 * Asks the user before leaving the Tor network. Always allows the links that do not leave it, and
 * every link in the other versions of the app.
 * @returns {boolean} whether the link may be opened
 */
function confirmClearnetLink({
  protocol,
  hostname,
  origin,
  href
}: Pick<URL, 'protocol' | 'hostname' | 'origin' | 'href'>): boolean {
  const isOnionHttp = (protocol === 'http:' || protocol === 'https:') && hostname.endsWith('.onion')

  if (!isTorMode() || isOnionHttp) return true
  if (typeof window.confirm !== 'function') return false

  const target = origin && origin !== 'null' ? origin : href
  return window.confirm(i18n.global.t('common.clearnet_link_warning', { origin: target }))
}

/**
 * Click handler for a plain `<a href>`, which the browser opens by itself, past
 * `openExternalLink()`. Must be set for both `click`, which also covers the keyboard, and
 * `auxclick`, which is fired by the middle button.
 */
export function guardExternalLink(event: MouseEvent): void {
  const isRightButton = event.type === 'auxclick' && event.button !== 1
  if (isRightButton) return

  if (!confirmClearnetLink(event.currentTarget as HTMLAnchorElement)) {
    event.preventDefault()
  }
}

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

  if (!confirmClearnetLink(parsed)) return false

  window.open(url, '_blank', 'resizable,scrollbars,status,noopener,noreferrer')

  return true
}
