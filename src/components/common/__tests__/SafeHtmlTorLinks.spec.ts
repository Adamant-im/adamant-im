import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const { isTorMode } = vi.hoisted(() => ({ isTorMode: vi.fn() }))
vi.mock('@/lib/uri', () => ({ isTorMode }))

import DelegateDetailsExpander from '@/components/DelegatesTable/DelegateDetailsExpander.vue'
import { i18n } from '@/i18n'
import { renderMarkdown } from '@/lib/markdown'
import SafeHtml from '../SafeHtml'

/** @returns whether the browser is allowed to follow the link natively */
function activate(anchor: Element, event: Event) {
  return anchor.dispatchEvent(event)
}

const click = () => new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
const auxClick = (button: number) =>
  new MouseEvent('auxclick', { bubbles: true, cancelable: true, button })
const enterKey = () =>
  new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' })

const renderLink = (url: string, { expectDirectHref = false } = {}) => {
  const anchor = mount(SafeHtml, { props: { html: renderMarkdown(`see ${url} here`) } }).find('a')

  if (expectDirectHref) {
    expect(anchor.attributes('href')).toContain(url)
    expect(anchor.attributes('data-external-href')).toBeUndefined()
  } else {
    // Clearnet links in Tor mode omit `href` so browser context-menu actions
    // ("Open Link in New Tab/Window") cannot bypass the confirmation dialog.
    expect(anchor.attributes('href')).toBeUndefined()
    expect(anchor.attributes('data-external-href')).toContain(url)
    expect(anchor.attributes('role')).toBe('link')
    expect(anchor.attributes('tabindex')).toBe('0')
  }

  return anchor.element
}

describe('links in messages', () => {
  let confirm: ReturnType<typeof vi.spyOn>
  let open: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    isTorMode.mockReturnValue(true)
    confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    open = vi.spyOn(window, 'open').mockReturnValue(null)
    // jsdom cannot open pages
    document.addEventListener('click', preventNavigation)
  })
  afterEach(() => {
    document.removeEventListener('click', preventNavigation)
    vi.restoreAllMocks()
  })
  const preventNavigation = (event: Event) => event.preventDefault()

  it.each([
    ['a click', click()],
    ['the middle button', auxClick(1)],
    ['Enter key', enterKey()]
  ])('are not opened by %s if the user of the Tor version refuses', (_name, event) => {
    expect(activate(renderLink('https://example.com/path'), event)).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(String(confirm.mock.calls[0][0])).toContain('https://example.com')
    expect(open).not.toHaveBeenCalled()
  })

  it.each([
    ['a click', click()],
    ['the middle button', auxClick(1)],
    ['Enter key', enterKey()]
  ])('are opened via openExternalLink by %s if the user agrees', (_name, event) => {
    confirm.mockReturnValue(true)

    expect(activate(renderLink('https://example.com/'), event)).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith(
      'https://example.com/',
      '_blank',
      'resizable,scrollbars,status,noopener,noreferrer'
    )
  })

  it('do not expose a directly navigable href on right-click and do not prompt on context menu', () => {
    const anchor = renderLink('https://example.com/')
    expect(anchor.getAttribute('href')).toBeNull()
    expect(activate(anchor, auxClick(2))).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('open onion addresses natively without a question', () => {
    expect(activate(renderLink('http://example.onion/', { expectDirectHref: true }), click())).toBe(
      true
    )
    expect(confirm).not.toHaveBeenCalled()
  })

  it('guard a lookalike of an onion address without exposing href', () => {
    expect(activate(renderLink('https://example.onion.com/'), click())).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
  })

  it('keep native href and open without a question in non-Tor versions', () => {
    isTorMode.mockReturnValue(false)

    expect(activate(renderLink('https://example.com/', { expectDirectHref: true }), click())).toBe(
      true
    )
    expect(confirm).not.toHaveBeenCalled()
  })

  it('are guarded without direct href in the delegate details as well', () => {
    const wrapper = mount(DelegateDetailsExpander, {
      props: { delegate: { address: 'U1', productivity: 1, forged: 1, link: '', description: '' } },
      global: {
        plugins: [i18n],
        stubs: Object.fromEntries(
          ['v-card', 'v-list', 'v-list-item', 'v-list-item-title'].map((name) => [
            name,
            { template: '<div><slot /></div>' }
          ])
        )
      }
    })
    const anchor = wrapper.find('a').element

    expect(anchor.getAttribute('href')).toBeNull()
    expect(anchor.getAttribute('data-external-href')).toContain('U1')
    expect(activate(anchor, click())).toBe(false)
    expect(activate(anchor, auxClick(1))).toBe(false)
    expect(activate(anchor, enterKey())).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(open).not.toHaveBeenCalled()
  })
})
