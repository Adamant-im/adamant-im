import { testPassphrase } from './helpers/env'
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import { navigateInApp } from './helpers/navigation'
import { loginWithNewAccount, loginWithPassphrase } from './helpers/auth'

const MOBILE_BOTTOM_PIN_TOLERANCE_PX = 20

const attachPageScreenshot = async (page: Page, testInfo: TestInfo, name: string) => {
  const body = await page.screenshot({ fullPage: true })

  await testInfo.attach(name, {
    body,
    contentType: 'image/png'
  })
}

const getMessagesBottomOffset = async (messagesContainer: Locator) => {
  return messagesContainer.evaluate((element) => {
    return element.scrollHeight - Math.ceil(element.scrollTop) - element.clientHeight
  })
}

const ensureMessagesScrollable = async (textarea: Locator, messagesContainer: Locator) => {
  const isScrollable = async () =>
    messagesContainer.evaluate((element) => element.scrollHeight - element.clientHeight > 24)

  if (await isScrollable()) {
    return
  }

  await expect(textarea).toBeEditable()

  await messagesContainer.evaluate((element) => {
    if (element.scrollHeight - element.clientHeight > 24) {
      return
    }

    const hasFiller = element.querySelector('[data-e2e-scroll-filler="1"]')
    if (hasFiller) {
      return
    }

    // Keep test deterministic on fresh/short chats: create hidden overflow content
    // so we can assert bottom anchoring when composer height changes
    const filler = document.createElement('div')
    filler.setAttribute('data-e2e-scroll-filler', '1')
    filler.style.height = '1400px'
    filler.style.opacity = '0'
    filler.style.pointerEvents = 'none'
    filler.style.userSelect = 'none'

    element.appendChild(filler)
  })

  await expect.poll(isScrollable, { timeout: 5_000 }).toBe(true)
}

/**
 * Waits until the chat stops scrolling itself.
 *
 * The room performs its own scrolling after the messages load, and it can still be moving
 * well after the composer becomes editable. Forcing the list to the bottom before that
 * settles gets silently undone, so the baseline the test then measures against is not the
 * bottom at all — in CI this surfaced as a 366px offset on the very first assertion, before
 * the behaviour under test had been exercised.
 */
const waitForScrollToSettle = async (messagesContainer: Locator) => {
  let previousTop = Number.NaN

  await expect
    .poll(
      async () => {
        const top = await messagesContainer.evaluate((element) => Math.round(element.scrollTop))
        const settled = top === previousTop
        previousTop = top

        return settled
      },
      { timeout: 15_000, intervals: [250] }
    )
    .toBe(true)
}

const openChatWithEditableComposer = async (page: Page): Promise<Locator> => {
  await loginWithNewAccount(page)

  await navigateInApp(page, '/chats')
  await expect(page).toHaveURL(/\/chats$/)

  const chatItems = page.locator('.chats-view__messages--chat .v-list-item')
  await expect(chatItems.first()).toBeVisible()
  const chatCount = await chatItems.count()

  expect(chatCount).toBeGreaterThan(0)

  for (let index = 0; index < chatCount; index += 1) {
    await chatItems.nth(index).click()
    await page.waitForURL(/\/chats\/[^/?#]+$/, { timeout: 30_000 })

    const textarea = page.locator('.a-chat__form textarea').first()
    let isEditable = false

    try {
      await expect.poll(() => textarea.isEditable(), { timeout: 12_000 }).toBe(true)
      isEditable = true
    } catch {
      isEditable = await textarea.isEditable()
    }

    if (isEditable) {
      return textarea
    }

    await navigateInApp(page, '/chats')
    await expect(page).toHaveURL(/\/chats$/)
  }

  throw new Error('No chats with editable composer were found')
}

const openSelfChatWithEditableComposer = async (page: Page): Promise<Locator> => {
  test.skip(!testPassphrase, 'Requires ADM_TEST_ACCOUNT_PK in .env.local')

  await loginWithPassphrase(page, testPassphrase!)

  await navigateInApp(page, '/chats')
  await expect(page).toHaveURL(/\/chats$/)

  const chatItems = page.locator('.chats-view__messages--chat .v-list-item')
  const selfChatItem = chatItems
    .filter({
      has: page.locator('.chat-brief__title', {
        hasText: /^You$/
      })
    })
    .first()

  if (await selfChatItem.count()) {
    await selfChatItem.click()
  } else {
    await chatItems.nth(1).click()
  }

  await page.waitForURL(/\/chats\/[^/?#]+$/, { timeout: 90_000 })

  const textarea = page.locator('.a-chat__form textarea').first()
  await expect(textarea).toBeEditable()

  return textarea
}

/**
 * Nothing may take the focus back once the user dismissed the composer. Vuetify's `autofocus`
 * used to refocus it about 50 ms later, whenever the field re-entered the viewport.
 */
const expectComposerToStayBlurred = async (page: Page, textarea: Locator) => {
  await page.waitForTimeout(500)
  await expect(textarea).not.toBeFocused()
}

test.describe('Chat composer regressions', () => {
  test('focuses composer on first Enter after Escape and sends only on second Enter', async ({
    page
  }) => {
    const textarea = await openSelfChatWithEditableComposer(page)

    const draftMessage = `enter-focus-${Date.now()}`
    // Counting every bubble races with the chat history that is still loading in the background
    const sentDraft = page.locator('.a-chat__message-text', { hasText: draftMessage })

    await textarea.fill(draftMessage)
    await textarea.focus()
    await expect(textarea).toBeFocused()

    await page.keyboard.press('Escape')

    await expect(textarea).not.toBeFocused()
    await expectComposerToStayBlurred(page, textarea)

    await page.keyboard.press('Enter')

    await expect(textarea).toBeFocused()
    await expect(textarea).toHaveValue(draftMessage)
    await expect(sentDraft).toHaveCount(0)

    await page.keyboard.press('Enter')

    await expect(sentDraft).toHaveCount(1, { timeout: 15_000 })

    await expect(textarea).toHaveValue('')
  })

  test('blurs composer on first Escape and leaves chat on second Escape', async ({ page }) => {
    const textarea = await openChatWithEditableComposer(page)

    const chatUrl = page.url()
    await textarea.focus()
    await expect(textarea).toBeFocused()

    await page.keyboard.press('Escape')

    await expect(textarea).not.toBeFocused()
    await expectComposerToStayBlurred(page, textarea)
    await expect(page).toHaveURL(chatUrl)

    await page.keyboard.press('Escape')

    await expect(page).toHaveURL(/\/chats(?:\/)?$/, { timeout: 15_000 })
  })

  test('collapses back to one row after deleting second-line content', async ({
    page
  }, testInfo) => {
    const textarea = await openChatWithEditableComposer(page)

    await textarea.fill('line1')
    const oneRowHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Shift+Enter')
    await textarea.type('line2')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeGreaterThan(oneRowHeight)

    const twoRowsHeight = await textarea.evaluate((el) => el.clientHeight)

    for (const _ of 'line2') {
      await textarea.press('Backspace')
    }

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line1')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeLessThan(twoRowsHeight)

    await attachPageScreenshot(page, testInfo, 'composer-collapsed-after-delete-second-line')
  })

  test('collapses from three rows to two after deleting an empty third line', async ({
    page
  }, testInfo) => {
    const textarea = await openChatWithEditableComposer(page)

    await textarea.fill('line1')
    await textarea.press('Shift+Enter')
    await textarea.type('line2')

    const twoRowsHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Shift+Enter')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeGreaterThan(twoRowsHeight)

    const threeRowsHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Backspace')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line1\nline2')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeLessThan(threeRowsHeight)

    await attachPageScreenshot(
      page,
      testInfo,
      'composer-collapsed-from-three-to-two-empty-third-line'
    )
  })

  test('collapses from three rows to two after deleting third-line content', async ({
    page
  }, testInfo) => {
    const textarea = await openChatWithEditableComposer(page)

    await textarea.fill('line1')
    await textarea.press('Shift+Enter')
    await textarea.type('line2')
    await textarea.press('Shift+Enter')
    await textarea.type('line3')

    const threeRowsHeight = await textarea.evaluate((el) => el.clientHeight)

    for (const _ of 'line3') {
      await textarea.press('Backspace')
    }
    await textarea.press('Backspace')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line1\nline2')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeLessThan(threeRowsHeight)

    await attachPageScreenshot(
      page,
      testInfo,
      'composer-collapsed-from-three-to-two-third-line-content'
    )
  })

  test('removes only one empty trailing line when two empty lines are present (Backspace)', async ({
    page
  }, testInfo) => {
    const textarea = await openChatWithEditableComposer(page)

    await textarea.fill('line1')
    const oneRowHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Shift+Enter')
    await textarea.press('Shift+Enter')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeGreaterThan(oneRowHeight)

    const threeRowsHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Backspace')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line1\n')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeLessThan(threeRowsHeight)

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeGreaterThan(oneRowHeight)

    await attachPageScreenshot(
      page,
      testInfo,
      'composer-removes-only-one-empty-trailing-line-backspace'
    )
  })

  test('removes only one empty trailing line when two empty lines are present (Delete)', async ({
    page
  }, testInfo) => {
    const textarea = await openChatWithEditableComposer(page)

    await textarea.fill('line1')
    const oneRowHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Shift+Enter')
    await textarea.press('Shift+Enter')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeGreaterThan(oneRowHeight)

    const threeRowsHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('ArrowLeft')
    await textarea.press('Delete')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line1\n')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeLessThan(threeRowsHeight)

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeGreaterThan(oneRowHeight)

    await attachPageScreenshot(
      page,
      testInfo,
      'composer-removes-only-one-empty-trailing-line-delete'
    )
  })

  test('collapses back to one row after deleting an empty second line', async ({
    page
  }, testInfo) => {
    const textarea = await openChatWithEditableComposer(page)

    await textarea.fill('line1')
    const oneRowHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Shift+Enter')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeGreaterThan(oneRowHeight)

    const twoRowsHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Backspace')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line1')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeLessThan(twoRowsHeight)

    await attachPageScreenshot(page, testInfo, 'composer-collapsed-after-delete-empty-second-line')
  })

  test('collapses back to one row after deleting an empty second line with Delete', async ({
    page
  }, testInfo) => {
    const textarea = await openChatWithEditableComposer(page)

    await textarea.fill('line1')
    const oneRowHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Shift+Enter')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeGreaterThan(oneRowHeight)

    const twoRowsHeight = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('ArrowLeft')
    await textarea.press('Delete')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line1')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeLessThan(twoRowsHeight)

    await attachPageScreenshot(
      page,
      testInfo,
      'composer-collapsed-after-delete-empty-second-line-with-delete'
    )
  })

  test('keeps one-line height stable after collapsing from two lines and deleting a character', async ({
    page
  }, testInfo) => {
    const textarea = await openChatWithEditableComposer(page)

    await textarea.fill('line1234')
    await textarea.press('Shift+Enter')
    await textarea.press('Backspace')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line1234')

    const oneRowHeightAfterCollapse = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Backspace')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line123')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBe(oneRowHeightAfterCollapse)

    await attachPageScreenshot(
      page,
      testInfo,
      'composer-one-line-height-stable-after-two-lines-collapse'
    )
  })

  test('keeps one-line height stable after collapsing from three lines and deleting a character', async ({
    page
  }, testInfo) => {
    const textarea = await openChatWithEditableComposer(page)

    await textarea.fill('line1234')
    await textarea.press('Shift+Enter')
    await textarea.press('Shift+Enter')
    await textarea.press('Backspace')
    await textarea.press('Backspace')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line1234')

    const oneRowHeightAfterCollapse = await textarea.evaluate((el) => el.clientHeight)

    await textarea.press('Backspace')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line123')

    await expect
      .poll(() => textarea.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBe(oneRowHeightAfterCollapse)

    await attachPageScreenshot(
      page,
      testInfo,
      'composer-one-line-height-stable-after-three-lines-collapse'
    )
  })

  for (const hasFieldSizing of [true, false]) {
    test(`follows the text when it grows and shrinks, ${hasFieldSizing ? 'with' : 'without'} CSS field-sizing`, async ({
      page
    }) => {
      if (!hasFieldSizing) {
        // Vuetify then measures the text the way it does in browsers without this property
        await page.addInitScript(() => {
          const supports = CSS.supports.bind(CSS) as (...args: string[]) => boolean
          CSS.supports = (...args: string[]) =>
            !args.join(' ').includes('field-sizing') && supports(...args)
        })
      }

      const textarea = await openChatWithEditableComposer(page)
      const height = () => textarea.evaluate((el) => el.clientHeight)
      const settledHeight = async () => {
        await page.waitForTimeout(300)
        return height()
      }

      await textarea.fill('line1')
      const oneRow = await settledHeight()
      await textarea.fill('line1\nline2')
      const twoRows = await settledHeight()
      await textarea.fill('line1\nline2\n3')
      const threeRows = await settledHeight()
      expect(twoRows).toBeGreaterThan(oneRow)
      expect(threeRows).toBeGreaterThan(twoRows)

      // Delete the third line, then add it again
      await textarea.press('Backspace')
      await textarea.press('Backspace')
      await expect.poll(height, { timeout: 5_000 }).toBe(twoRows)
      await textarea.press('Shift+Enter')
      await expect.poll(height, { timeout: 5_000 }).toBe(threeRows)

      // Wrapped text has no line breaks
      await textarea.fill('word '.repeat(120))
      expect(await settledHeight()).toBeGreaterThan(threeRows)
      await textarea.fill('word')
      await expect.poll(height, { timeout: 5_000 }).toBe(oneRow)
    })
  }

  test('keeps composer emoji picker inside the viewport above the input', async ({ page }) => {
    const textarea = await openChatWithEditableComposer(page)

    await expect(textarea).toBeVisible()

    const emojiTrigger = page.locator('.chat-emojis__icon').first()
    await expect(emojiTrigger).toBeVisible()
    await emojiTrigger.click()

    const picker = page.locator('.emoji-picker').last()
    await expect(picker).toBeVisible()

    const bounds = await picker.evaluate((element) => {
      if (!(element instanceof HTMLElement)) {
        return null
      }

      const rect = element.getBoundingClientRect()
      return {
        top: rect.top,
        bottom: rect.bottom,
        viewportHeight: window.innerHeight
      }
    })

    expect(bounds).not.toBeNull()
    expect(bounds!.top).toBeGreaterThanOrEqual(7)
    expect(bounds!.bottom).toBeLessThanOrEqual(bounds!.viewportHeight - 7)
  })
})

test.describe('Chat composer mobile scrolling regressions', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true
  })

  test('keeps messages list pinned to bottom after removing empty second line', async ({
    page
  }, testInfo) => {
    const textarea = await openChatWithEditableComposer(page)
    const messagesContainer = page.locator('.a-chat__body-messages').first()

    await expect(messagesContainer).toBeVisible()
    await ensureMessagesScrollable(textarea, messagesContainer)
    await waitForScrollToSettle(messagesContainer)

    await messagesContainer.evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })

    await expect
      .poll(() => getMessagesBottomOffset(messagesContainer), { timeout: 10_000 })
      .toBeLessThanOrEqual(MOBILE_BOTTOM_PIN_TOLERANCE_PX)

    await textarea.fill('line1')
    await textarea.press('Shift+Enter')
    await textarea.press('Backspace')

    await expect
      .poll(() => textarea.evaluate((el) => (el as HTMLTextAreaElement).value), { timeout: 5_000 })
      .toBe('line1')

    await expect
      .poll(() => getMessagesBottomOffset(messagesContainer), { timeout: 10_000 })
      .toBeLessThanOrEqual(MOBILE_BOTTOM_PIN_TOLERANCE_PX)

    await attachPageScreenshot(
      page,
      testInfo,
      'mobile-composer-keeps-scroll-at-bottom-after-collapse'
    )
  })
})
