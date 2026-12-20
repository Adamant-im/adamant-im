import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const { isTorMode } = vi.hoisted(() => ({ isTorMode: vi.fn() }))
vi.mock('@/lib/uri', () => ({ isTorMode }))

import DelegateDetailsExpander from '@/components/DelegatesTable/DelegateDetailsExpander.vue'
import { i18n } from '@/i18n'
import { renderMarkdown } from '@/lib/markdown'
import SafeHtml from '../SafeHtml'

/** @returns whether the browser is allowed to follow the link */
function activate(anchor: Element, event: MouseEvent) {
  return anchor.dispatchEvent(event)
}

/** Enter on a focused link is delivered as a click without a pressed mouse button */
const click = () => new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
const auxClick = (button: number) =>
  new MouseEvent('auxclick', { bubbles: true, cancelable: true, button })

const renderLink = (url: string) => {
  const anchor = mount(SafeHtml, { props: { html: renderMarkdown(`see ${url} here`) } }).find('a')
  expect(anchor.attributes('href')).toContain(url)

  return anchor.element
}

describe('links in messages', () => {
  let confirm: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    isTorMode.mockReturnValue(true)
    confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    // jsdom cannot open pages
    document.addEventListener('click', preventNavigation)
  })
  afterEach(() => {
    document.removeEventListener('click', preventNavigation)
    vi.restoreAllMocks()
  })
  const preventNavigation = (event: Event) => event.preventDefault()

  it.each([
    ['a click or Enter', click()],
    ['the middle button', auxClick(1)]
  ])('are not opened by %s if the user of the Tor version refuses', (_name, event) => {
    expect(activate(renderLink('https://example.com/path'), event)).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(String(confirm.mock.calls[0][0])).toContain('https://example.com')
  })

  it.each([
    ['a click or Enter', click()],
    ['the middle button', auxClick(1)]
  ])('are opened by %s if the user agrees', (_name, event) => {
    confirm.mockReturnValue(true)

    expect(activate(renderLink('https://example.com/'), event)).toBe(true)
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('do not ask anything when the context menu is opened', () => {
    expect(activate(renderLink('https://example.com/'), auxClick(2))).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('open onion addresses without a question', () => {
    expect(activate(renderLink('http://example.onion/'), click())).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('ask about a lookalike of an onion address', () => {
    expect(activate(renderLink('https://example.onion.com/'), click())).toBe(false)
  })

  it('open without a question in the other versions', () => {
    isTorMode.mockReturnValue(false)

    expect(activate(renderLink('https://example.com/'), click())).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('are checked in the delegate details as well', () => {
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

    expect(activate(anchor, click())).toBe(false)
    expect(activate(anchor, auxClick(1))).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(2)
  })
})
