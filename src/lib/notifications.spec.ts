import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const requestPermission = vi.fn()
  const created: unknown[] = []
  class Notify {
    static requestPermission = requestPermission
    show = vi.fn()

    constructor(_title: string, options: unknown) {
      created.push(options)
    }
  }

  return {
    Notify,
    created,
    hidden: vi.fn(() => false),
    isAdamantChat: vi.fn(() => true),
    joinUrl: vi.fn(() => '/sound/bbpro_link.mp3')
  }
})

vi.mock('notifyjs', () => ({ default: mocks.Notify }))
vi.mock('visibilityjs', () => ({ default: { hidden: mocks.hidden } }))
vi.mock('@/filters/currencyAmountWithSymbol', () => ({ default: vi.fn(() => '1 ADM') }))
vi.mock('@/lib/markdown', () => ({ formatMessageBasic: (message: string) => message }))
vi.mock('@/lib/chat/meta/utils', () => ({ isAdamantChat: mocks.isAdamantChat }))
vi.mock('@/lib/urlFormatter.js', () => ({ joinUrl: mocks.joinUrl }))

import Notifications from './notifications'

beforeEach(() => {
  class AudioMock {
    play = vi.fn()
  }

  vi.stubGlobal('Audio', AudioMock)
})

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('Notifications translator binding', () => {
  it('uses the injected $t when $i18n does not expose t', () => {
    const t = vi.fn((key: string) => `translated:${key}`)
    const store = {
      getters: {
        'chat/lastUnreadMessage': {
          id: 'message-id',
          senderId: 'U1234567890',
          type: 'message',
          message: 'Hello',
          asset: {}
        },
        'partners/displayName': () => 'app_title',
        'chat/totalNumOfNewMessages': 1
      },
      state: {
        options: {
          allowPushNotifications: false,
          allowSoundNotifications: false,
          allowTabNotifications: false,
          formatMessages: true
        }
      }
    }

    const notifications = new Notifications({
      $t: t,
      $i18n: { global: {} },
      $router: { push: vi.fn() },
      $route: { name: 'Home' },
      $store: store
    })

    expect(notifications.partnerIdentity).toBe('translated:app_title')
    expect(t).toHaveBeenCalledWith('app_title')
  })
})

describe('Push and sound notifications', () => {
  const t = (key: string, plural?: number) => (plural === undefined ? key : `${key}:${plural}`)
  const incoming = { id: 'tx-1', senderId: 'U111', type: 'message', message: 'Hello', asset: {} }

  type LastUnread = Record<string, unknown> | null

  function createNotifications(lastUnread: LastUnread, route: object = { name: 'Home' }) {
    const store = {
      getters: {
        'chat/lastUnreadMessage': lastUnread,
        'partners/displayName': () => '',
        'chat/totalNumOfNewMessages': 1
      },
      state: {
        options: {
          allowPushNotifications: true,
          allowSoundNotifications: true,
          allowTabNotifications: false,
          formatMessages: true
        }
      },
      commit: vi.fn(),
      dispatch: vi.fn()
    }
    const router = { push: vi.fn() }
    const notifications = new Notifications({
      $t: t,
      $i18n: { global: {} },
      $router: router,
      $route: route,
      $store: store
    })

    return { notifications, store, router }
  }

  /** Shows the notification and returns the options it was created with */
  function showPush(notifications: InstanceType<typeof Notifications>) {
    notifications.push.notify(true)
    mocks.Notify.requestPermission.mock.calls[0][0]()

    return mocks.created.at(-1) as { body: string; notifyClick: () => void }
  }

  beforeEach(() => {
    mocks.created.length = 0
    mocks.hidden.mockReturnValue(true)
    mocks.isAdamantChat.mockReturnValue(false)
  })

  it('does not fail when there is no unread message', () => {
    const { notifications } = createNotifications(null)

    expect(notifications.lastUnread).toBe(null)
    expect(() => notifications.sound.notify(true)).not.toThrow()
  })

  it('describes the files of an attachment', () => {
    const { notifications } = createNotifications({
      ...incoming,
      type: 'attachment',
      message: '',
      asset: { files: [{}, {}] }
    })

    expect(showPush(notifications).body).toBe('U111: chats.attached:1: chats.file:2')
  })

  it('translates built-in messages', () => {
    const translate = vi.spyOn({ t }, 't')
    const { notifications } = createNotifications({ ...incoming, message: 'key', i18n: true })
    notifications.push.t = translate.mockImplementation((key) => `translated:${key}`)

    expect(showPush(notifications).body).toBe('U111: translated:key')
  })

  it('opens the chat the notification is about, even if another chat is open', () => {
    const { notifications, store, router } = createNotifications(incoming, {
      name: 'Chat',
      params: { partnerId: 'U222' }
    })
    const push = showPush(notifications)
    store.getters['chat/lastUnreadMessage'] = { ...incoming, senderId: 'U333' }
    push.notifyClick()

    expect(router.push).toHaveBeenCalledWith({ name: 'Chat', params: { partnerId: 'U111' } })
    expect(store.commit).not.toHaveBeenCalled()
  })

  it('scrolls to the message if its chat is open already', () => {
    const { notifications, store, router } = createNotifications(incoming, {
      name: 'Chat',
      params: { partnerId: 'U111' }
    })
    showPush(notifications).notifyClick()

    expect(router.push).not.toHaveBeenCalled()
    expect(store.commit).toHaveBeenCalledWith('notification/increaseDesktopActivateClickCount')
  })

  it('handles a browser that refuses to play the sound', async () => {
    const { notifications } = createNotifications(incoming)
    const playing = Promise.reject(new DOMException('Not allowed', 'NotAllowedError'))
    const onCatch = vi.spyOn(playing, 'catch')
    notifications.sound.audio.play = () => playing

    notifications.sound.notify(true)

    expect(onCatch).toHaveBeenCalled()
  })
})
