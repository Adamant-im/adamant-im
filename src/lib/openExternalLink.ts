import { logger } from '@/utils/devTools/logger'
import { ALLOWED_URI_PROTOCOLS } from '@/lib/uriSchemes'
import { isTorMode } from '@/lib/uri'
import { i18n } from '@/i18n'

function isOnionHttpTarget({ protocol, hostname }: Pick<URL, 'protocol' | 'hostname'>): boolean {
  return (protocol === 'http:' || protocol === 'https:') && hostname.endsWith('.onion')
}

/**
 * Whether opening `url` in the current build leaves the Tor network and therefore requires an
 * explicit confirmation prompt. Used by link renderers to omit a directly navigable `href` on
 * clearnet links in Tor mode so browser context-menu actions ("Open Link in New Tab/Window")
 * cannot bypass the warning.
 */
export function requiresTorClearnetConfirmation(url: string | undefined | null): boolean {
  if (!url || !isTorMode()) return false

  try {
    const parsed = new URL(url, window.location.href)
    return !isOnionHttpTarget(parsed)
  } catch {
    return true
  }
}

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
  if (!isTorMode() || isOnionHttpTarget({ protocol, hostname })) return true
  if (typeof window.confirm !== 'function') return false

  const target = origin && origin !== 'null' ? origin : href
  return window.confirm(i18n.global.t('common.clearnet_link_warning', { origin: target }))
}

/**
 * Activation handler for rendered external links (`click`, `auxclick`, and keyboard `keydown`).
 *
 * In Tor mode, clearnet anchors omit `href` and carry `data-external-href` instead so the
 * browser's native context menu cannot open them directly; this handler routes every activation
 * through `openExternalLink()`. Plain `<a href>` links (clearnet builds and `.onion` targets)
 * keep native navigation with `confirmClearnetLink()` as a backstop.
 */
export function guardExternalLink(event: MouseEvent | KeyboardEvent): void {
  if (event.type === 'keydown') {
    const keyboardEvent = event as KeyboardEvent
    if (keyboardEvent.key !== 'Enter') return
  } else {
    const mouseEvent = event as MouseEvent
    const isRightButton = mouseEvent.type === 'auxclick' && mouseEvent.button !== 1
    if (isRightButton) return
  }

  const target = event.currentTarget as HTMLElement | null
  if (!target) return

  const hrefAttr = target.getAttribute('href')
  const externalHref = target.dataset?.externalHref

  if (!hrefAttr && externalHref) {
    event.preventDefault()
    openExternalLink(externalHref)
    return
  }

  if (hrefAttr && !confirmClearnetLink(target as HTMLAnchorElement)) {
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
