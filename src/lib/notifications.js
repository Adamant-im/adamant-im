'use strict'

import Notify from 'notifyjs'
import Visibility from 'visibilityjs'
import currency from '@/filters/currencyAmountWithSymbol'
import { formatMessageBasic } from '@/lib/markdown'
import { getAttachmentPreviewText } from '@/lib/chat/helpers/getAttachmentPreviewText'
import { isAdamantChat } from '@/lib/chat/meta/utils'
import { isStringEqualCI } from '@/lib/textHelpers'
import { joinUrl } from '@/lib/urlFormatter.js'
import { logger } from '@/utils/devTools/logger'

class Notification {
  constructor(ctx) {
    this.ctx = ctx
    this.t =
      typeof ctx.$t === 'function'
        ? (...args) => ctx.$t(...args)
        : typeof ctx.$i18n?.t === 'function'
          ? ctx.$i18n.t.bind(ctx.$i18n)
          : typeof ctx.$i18n?.global?.t === 'function'
            ? ctx.$i18n.global.t.bind(ctx.$i18n.global)
            : null
    this.router = ctx.$router
    this.store = ctx.$store
    this.interval = null

    if (!this.t) {
      throw new TypeError('Notification context is missing a translation function')
    }
  }

  get lastUnread() {
    const transaction = this.store.getters['chat/lastUnreadMessage']

    if (!transaction) return null

    // don't show remove reaction
    if (transaction.type === 'reaction' && !transaction.asset.react_message) {
      return null
    }

    return transaction
  }

  get partnerAddress() {
    return this.lastUnread && this.lastUnread.senderId
  }

  get partnerIdentity() {
    const isAdmChat = isAdamantChat(this.partnerAddress)
    const name =
      this.store.getters['partners/displayName'](this.partnerAddress) || this.partnerAddress
    return isAdmChat ? this.t(name) : name
  }

  get pushAllowed() {
    return this.store.state.options.allowPushNotifications
  }

  get soundAllowed() {
    return this.store.state.options.allowSoundNotifications
  }

  get tabAllowed() {
    return this.store.state.options.allowTabNotifications
  }

  get tabHidden() {
    return Visibility.hidden()
  }

  get unreadAmount() {
    return this.store.getters['chat/totalNumOfNewMessages']
  }
}

class PushNotification extends Notification {
  constructor(ctx) {
    super(ctx)
    this.tag = null
  }

  get messageBody() {
    let message
    if (this.lastUnread.type === 'reaction') {
      const emoji = this.lastUnread.asset.react_message
      message = `${this.t('chats.partner_reacted')} ${emoji}`
    } else if (this.lastUnread.type === 'attachment') {
      message = getAttachmentPreviewText(this.lastUnread, this.t)
    } else if (this.lastUnread.type !== 'message') {
      message = `${this.t('chats.received_label')} ${currency(
        this.lastUnread.amount,
        this.lastUnread.type
      )}`
    } else {
      message = this.lastUnread.i18n ? this.t(this.lastUnread.message) : this.lastUnread.message
    }
    const processedMessage = this.store.state.options.formatMessages
      ? formatMessageBasic(message)
      : message
    return `${this.partnerIdentity}: ${processedMessage}`
  }

  increaseCounter() {
    this.store.commit('notification/increaseDesktopActivateClickCount')
  }

  openChat(partnerId) {
    const { name, params } = this.ctx.$route

    if (name === 'Chat' && isStringEqualCI(params.partnerId, partnerId)) {
      this.increaseCounter()
    } else {
      this.router.push({ name: 'Chat', params: { partnerId } })
    }
  }

  notify(messageArrived) {
    try {
      Notify.requestPermission(
        // Permission granted
        () => {
          if (messageArrived && this.tabHidden) {
            if (this.lastUnread) {
              const tag = this.lastUnread.id
              // The last unread message may be from another chat by the time of the click
              const partnerId = this.partnerAddress
              // Message not shown yet
              if (tag !== this.tag) {
                const notification = new Notify(this.t('app_title'), {
                  body: this.messageBody,
                  closeOnClick: true,
                  icon: joinUrl(import.meta.env.BASE_URL, '/img/icons/android-chrome-192x192.png'),
                  notifyClick: () => {
                    this.openChat(partnerId)
                    window.focus()
                  },
                  tag,
                  timeout: 5
                })
                notification.show()
                this.tag = tag
              }
            }
          }
        },
        // Permission denied
        () => {
          this.store.dispatch('snackbar/show', {
            message: this.t('options.push_denied')
          })
          this.store.commit('options/updateOption', {
            key: 'allowPushNotifications',
            value: false
          })
        }
      )
    } catch (x) {
      // Notification API not supported or another error
      logger.log('notifications', 'warn', x)
      this.store.dispatch('snackbar/show', {
        message: this.t('options.push_not_supported')
      })
      this.store.commit('options/updateOption', {
        key: 'allowPushNotifications',
        value: false
      })
    }
  }
}

class SoundNotification extends Notification {
  constructor(ctx) {
    super(ctx)
    this.audio = new Audio(joinUrl(import.meta.env.BASE_URL, '/sound/bbpro_link.mp3'))
  }

  notify(messageArrived) {
    if (messageArrived && this.lastUnread) {
      // Browsers refuse to play a sound until the user has interacted with the page
      this.audio
        .play()
        ?.catch((error) => logger.log('notifications', 'info', 'Unable to play a sound', error))
    }
  }
}

class TabNotification extends Notification {
  constructor(ctx) {
    super(ctx)
    this.showAmount = true
  }

  notify() {
    if (this.unreadAmount > 0 && this.lastUnread && this.tabHidden) {
      if (!this.interval) {
        this.showAmount = true
        this.start()
      }
    }
  }

  start() {
    this.interval = window.setInterval(() => {
      if (this.unreadAmount && this.showAmount) {
        if (this.unreadAmount < 100) {
          document.title = this.t('notifications.tabMessage.few', this.unreadAmount)
        } else {
          document.title = this.t('notifications.tabMessage.many')
        }
      } else {
        this.stop()
      }
      this.showAmount = !this.showAmount
    }, 1e3)
  }

  stop() {
    if (this.interval) {
      window.clearInterval(this.interval)
      this.interval = null
      document.title = this.t('app_title')
    }
  }
}

export default class extends Notification {
  constructor(ctx) {
    super(ctx)
    this.prevAmount = 0
    this.push = new PushNotification(ctx)
    this.sound = new SoundNotification(ctx)
    this.tab = new TabNotification(ctx)
  }

  // Returns true once message arrived
  get messageArrived() {
    return this.unreadAmount > this.prevAmount
  }

  start() {
    this.interval = window.setInterval(() => {
      if (this.pushAllowed) {
        this.push.notify(this.messageArrived)
      }
      if (this.soundAllowed) {
        this.sound.notify(this.messageArrived)
      }
      if (this.tabAllowed) {
        this.tab.notify()
      }
      this.prevAmount = this.unreadAmount
    }, 3e3)
  }

  stop() {
    if (this.interval) {
      window.clearInterval(this.interval)
      this.interval = null
      this.tab.stop()
    }
  }
}
