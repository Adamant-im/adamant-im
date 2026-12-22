import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/uri', () => ({ isTorMode: () => true }))

import { i18n } from '@/i18n'
import { openExternalLink } from '@/lib/openExternalLink'

describe('openExternalLink in the Tor version', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    i18n.global.locale.value = 'en'
  })

  it('warns in the language of the user and respects the refusal', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    i18n.global.locale.value = 'ru'

    expect(openExternalLink('https://example.com/path')).toBe(false)
    expect(confirm.mock.calls[0][0]).toMatch(/Tor-версию.*https:\/\/example\.com/)
    expect(open).not.toHaveBeenCalled()
  })

  it('opens onion links without a warning', () => {
    const confirm = vi.spyOn(window, 'confirm')
    const open = vi.spyOn(window, 'open').mockReturnValue(null)

    expect(openExternalLink('http://example.onion/')).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it.each([
    'ftp://attacker.example/track',
    'magnet:?xt=urn:btih:0123456789abcdef',
    'mailto:user@example.com',
    'tg://resolve?domain=adamant'
  ])('prompts before opening non-HTTP(S) external scheme %s in Tor mode', (uri) => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const open = vi.spyOn(window, 'open').mockReturnValue(null)

    expect(openExternalLink(uri)).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
  })

  it('fails closed when window.confirm is unavailable in Tor mode', () => {
    const originalConfirm = window.confirm
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    Object.defineProperty(window, 'confirm', { value: undefined, configurable: true })

    try {
      expect(openExternalLink('https://example.com/path')).toBe(false)
      expect(open).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(window, 'confirm', { value: originalConfirm, configurable: true })
    }
  })
})
