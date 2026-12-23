import { computed, isReactive, toRaw } from 'vue'
import { getPublicKey } from '@/lib/adamant-api'
import validateAddress from '@/lib/validateAddress'
import * as admApi from '@/lib/adamant-api'
import {
  createChat,
  queueMessage,
  createMessage,
  createTransaction,
  createReaction,
  normalizeMessage,
  createAttachment,
  createLocalAttachmentAsset,
  queueSignedMessage,
  isChatTransactionVisible
} from '@/lib/chat/helpers'
import { i18n } from '@/i18n'
import { isNumeric } from '@/lib/numericHelpers'
import {
  CHAT_ACTUALITY_BUFFER_MS,
  Cryptos,
  CryptosInfo,
  TransactionStatus as TS,
  MessageType
} from '@/lib/constants'
import { isStringEqualCI } from '@/lib/textHelpers'
import { BigNumber } from '@/lib/bignumber'
import {
  attachmentAsset,
  replyMessageAsset,
  replyWithAttachmentAsset
} from '@/lib/adamant-api/asset'
import { isLocalFile, uploadFile } from '../../../lib/files'
import { generateAdamantChats } from './utils/generateAdamantChats'
import {
  AllNodesDisabledError,
  AllNodesOfflineError,
  isAllNodesDisabledError,
  isAllNodesOfflineError
} from '@/lib/nodes/utils/errors'
import adamant from '@/lib/adamant'
import { useConsiderOffline } from '@/hooks/useConsiderOffline.js'
import { getConnectionAwareTimeout } from '@/lib/network/connection'
import { createSessionGuard, SessionChangedError } from '@/lib/accountSession'
import { logger } from '@/utils/devTools/logger'
import { isVirtualChat } from '@/lib/chat/meta/utils'
import { ChatSync } from '@/lib/chat/chatSync'
import { OFFSET_OVERLAP } from '@/lib/walkOffsetPages'

export let interval
/**
 * Monotonic token for chat polling lifecycle.
 * Allows us to invalidate in-flight polling chain (Promise -> then -> setTimeout)
 * when user logs out or polling restarts.
 */
let pollingSessionId = 0
let loadChatsRetryTimer = null
const activeUploadControllers = new Set()
/** Polling progress of the current session, kept out of the persisted state */
const chatSyncs = new WeakMap()
/** Retries in progress by message ID. A second retry would send and charge the message twice */
const activeRetries = new Map()

const SOCKET_ENABLED_TIMEOUT = 10000
const SOCKET_DISABLED_TIMEOUT = 3000

/**
 * type State = {
 *   chats: {
 *     [senderId: string]: Chat
 *   },
 *   lastMessageHeight: number,
 *   syncedTimestamp: number,
 *   postponedMessages: {transaction: object, isNew: boolean}[],
 *   isFulfilled: boolean,
 *   isInitialChatListEmpty: boolean
 * }
 *
 * type Chat = {
 *   messages: Message[],
 *   numOfNewMessages: number,
 *   readOnly?: boolean, // for Welcome to ADAMANT & ADAMANT Tokens chats
 *   offset: number, // for loading chat history,
 *   page: number, // for loading chat history,
 *   historyTimestamp?: number, // time of the oldest message of the loaded history
 *   scrollPosition: number // current scroll position of AChat component
 * }
 *
 */
const state = () => ({
  chats: {},
  lastMessageHeight: 0, // `height` value of the last message
  // all messages up to this time have been received. It is saved apart from the messages, because
  // the saved messages may come from an unfinished poll
  syncedTimestamp: 0,
  // received messages that wait for a public key. `lastMessageHeight` and `syncedTimestamp` may be
  // ahead of them, so they are saved in the same record
  postponedMessages: [],
  isFulfilled: false, // false - getChats did not start or in progress, true - getChats finished
  offset: 0, // for loading chat list with pagination. -1 if all of chats loaded
  // true when the first chat list page had no rooms: until a message height is known, everything
  // that polling returns is new for the account
  isInitialChatListEmpty: false,
  noActiveNodesDialog: undefined, // true - visible dialog, false - hidden dialog, but shown before, undefined - not shown
  newChats: {}, // { [partnerId]: partnerName }, for pointing if a chat needs further handling after being opened
  chatsActualUntil: 0,
  pendingMessages: {}
})

/**
 * Caches a value derived from the messages of a chat. It is computed again only after the messages
 * it reads change, so a new message in one chat does not cost anything in the others.
 * @template T
 * @param {(chat: Chat) => T} compute
 * @returns {(chat: Chat) => T}
 */
function cachePerChat(compute) {
  const cache = new WeakMap()

  return (chat) => {
    // Changes of a plain object cannot be tracked
    if (!isReactive(chat)) return compute(chat)

    if (!cache.has(chat)) {
      cache.set(
        chat,
        computed(() => compute(chat))
      )
    }

    return cache.get(chat).value
  }
}

/** Messages of a chat in chronological order. The returned array is shared, so do not change it */
const getSortedMessages = cachePerChat((chat) =>
  [...chat.messages].sort((left, right) => left.timestamp - right.timestamp)
)

/** Reactions of a chat in chronological order by the ID of the message they refer to */
const getReactionsByMessageId = cachePerChat((chat) => {
  const reactions = new Map()

  getSortedMessages(chat).forEach((message) => {
    if (message.type !== 'reaction') return

    const messageId = message.asset.reactto_id
    const messageReactions = reactions.get(messageId)
    if (messageReactions) {
      messageReactions.push(message)
    } else {
      reactions.set(messageId, [message])
    }
  })

  return reactions
})

/** Messages about transfers of other coins by the hash of the transfer */
const getMessagesByHash = cachePerChat(
  (chat) =>
    new Map(chat.messages.filter(({ hash }) => hash).map((message) => [message.hash, message]))
)

const getters = {
  /**
   * Returns the message about a transfer of another coin.
   * @param {string} hash Hash of the transfer
   * @returns {Message | undefined}
   */
  messageByHash: (state) => (hash) => {
    for (const chat of Object.values(state.chats)) {
      const message = getMessagesByHash(chat).get(hash)
      if (message) return message
    }
  },

  /**
   * Returns partner IDs.
   * @returns {string[]}
   */
  partners: (state) => Object.keys(state.chats),

  /**
   * Returns messages by senderId.
   * @param {string} senderId
   * @returns {Message[]}
   */
  messages: (state) => (senderId) => {
    const chat = state.chats[senderId]

    return chat ? getSortedMessages(chat) : []
  },

  /**
   * Returns the timeout for chatsActual
   * @depends options.useSocketConnection
   * @returns {number}
   */
  chatsPollingTimeout: (state, getters, rootState) => {
    return rootState.options.useSocketConnection ? SOCKET_ENABLED_TIMEOUT : SOCKET_DISABLED_TIMEOUT
  },

  /**
   * Returns chat actuality timeout used to hide outdated-state spinner.
   * On potentially slow connection we increase the tolerance by x1.5.
   * @returns {number}
   */
  chatsActualityTimeout: (state, getters) => {
    return getConnectionAwareTimeout(getters.chatsPollingTimeout)
  },

  /**
   * Last reaction of a user to a message. Skips the reactions that could not be sent, because the
   * partner still sees the previous one.
   * @returns {Message|null}
   */
  lastReaction: (state) => (transactionId, partnerId, senderId) => {
    const chat = state.chats[partnerId]
    const reactions = (chat && getReactionsByMessageId(chat).get(transactionId)) || []

    return (
      reactions.findLast(
        (reaction) => reaction.senderId === senderId && reaction.status !== TS.REJECTED
      ) || null
    )
  },

  isLastReaction: (state, getters) => (transactionId, partnerId) => {
    return getters.messages(partnerId).at(-1)?.id === transactionId
  },

  /**
   * Return message by ID.
   * @param {number} id Message Id
   * @returns {Message}
   */
  messageById: (state) => (id) => {
    for (const chat of Object.values(state.chats)) {
      const message = chat.messages.find((message) => message.id === id)

      if (message) return message
    }

    return undefined
  },

  /**
   * Return message index by transaction ID (0 = last message in the chat)
   * @returns {number}
   */
  indexOfMessage: (state, getters) => (partnerId, messageId) => {
    const messages = getters.messages(partnerId).filter((message) => message.type !== 'reaction')
    const message = messages.find((message) => message.id === messageId)

    if (!message) {
      return -1
    }

    const index = messages.indexOf(message)

    if (index === -1) {
      return -1
    }

    return messages.length - 1 - index // reverse index
  },

  /**
   * Returns message by partnerId & messageId.
   * @param {string} partnerId
   * @param {number} messageId
   * @returns {Message}
   */
  partnerMessageById: (state, getters) => (partnerId, messageId) => {
    const messages = getters.messages(partnerId)

    return messages.find((message) => message.id === messageId)
  },

  /**
   * Returns last message by senderId using the same chronological order as `getters.messages`.
   * @param {string} senderId
   * @returns {Message}
   */
  lastMessage: (state, getters) => (senderId) => {
    const senderIds = getters.partners

    if (senderIds.includes(senderId)) {
      const chat = state.chats[senderId]
      const messages =
        typeof getters?.messages === 'function'
          ? getters.messages(senderId)
          : [...(chat?.messages || [])].sort(
              (left, right) => (left?.timestamp ?? 0) - (right?.timestamp ?? 0)
            )
      const length = messages.length

      if (length > 0) {
        return messages[length - 1]
      }
    }

    return null
  },

  /**
   * Returns last message (only text)
   * @param {string} senderId
   * @returns {string}
   */
  lastMessageText: (state, getters) => (senderId) => {
    const message = getters.lastMessage(senderId) || {}

    return (message && message.message) || ''
  },

  /**
   * Returns last message timestamp.
   * @param {string} senderId
   * @returns {string}
   */
  lastMessageTimestamp: (state, getters) => (senderId) => {
    const abstract = getters.lastMessage(senderId)

    if (abstract && isNumeric(abstract.timestamp)) {
      return abstract.timestamp
    }

    return ''
  },

  isPartnerInChatList: (state, getters) => (senderId) => {
    return getters.partners.includes(senderId)
  },

  /**
   * Returns number of new messages by senderId.
   * @param {string} senderId
   * @returns {number}
   */
  numOfNewMessages: (state) => (senderId) => {
    const chat = state.chats[senderId]

    if (chat) {
      return chat.numOfNewMessages
    }

    return 0
  },

  /**
   * Returns total number of new messages.
   * @returns {number}
   */
  totalNumOfNewMessages: (state) => {
    const senderIds = Object.keys(state.chats)

    return senderIds.reduce((acc, senderId) => state.chats[senderId].numOfNewMessages + acc, 0)
  },

  numWithoutTheCurrentChat: (state, getters) => (senderId) => {
    const totalNumOfNewMessages = getters.totalNumOfNewMessages
    const numOfNewMessages = getters.numOfNewMessages(senderId)
    return totalNumOfNewMessages - numOfNewMessages
  },

  /**
   * Get unread messages from all chats.
   * @returns {Message[]}
   */
  unreadMessages: (state, getters) => {
    let messages = []

    getters.partners.forEach((partnerId) => {
      const numOfNewMessages = getters.numOfNewMessages(partnerId)
      if (numOfNewMessages === 0) return

      messages = [...messages, ...getters.messages(partnerId).slice(-numOfNewMessages)]
    })

    return messages
  },

  /**
   * Returns the most recent unread message from all chats.
   * @returns {Message|null}
   */
  lastUnreadMessage: (state, getters) =>
    getters.unreadMessages.reduce(
      (last, message) =>
        last && (last.timestamp ?? 0) > (message.timestamp ?? 0) ? last : message,
      null
    ),

  lastMessages: (state, getters) => {
    const partners = getters.partners

    return partners
      .map((partnerId) => {
        const message = getters.lastMessage(partnerId)

        return {
          lastMessage: {
            timestamp: Date.now(), // give priority to new chats without messages (will be overwritten by ...message)
            ...message
          },
          contactId: partnerId
        }
      })
      .sort((left, right) => right.lastMessage.timestamp - left.lastMessage.timestamp)
  },

  scrollPosition: (state) => (contactId) => {
    const chat = state.chats[contactId]

    if (chat && chat.scrollPosition !== undefined) {
      return chat.scrollPosition
    }

    return false
  },

  /**
   * Offset for chat with contactId
   */
  chatOffset: (state) => (contactId) => {
    const chat = state.chats[contactId]

    return (chat && chat.offset) || 0
  },

  /**
   * Current chat history page.
   */
  chatPage: (state) => (contactId) => {
    const chat = state.chats[contactId]

    return (chat && chat.page) || 0
  },

  hasDisabledAdmNodes: (state, getters, rootState, rootGetters) => {
    const admNodes = rootGetters['nodes/adm']

    return admNodes.some((node) => node.status === 'disabled')
  },

  isNoNodesDialogAllowed: (state, getters, rootState) => (err) => {
    const isOnline = rootState.isOnline

    return (
      isOnline &&
      getters.hasDisabledAdmNodes &&
      (isAllNodesOfflineError(err) || isAllNodesDisabledError(err))
    )
  },

  /**
   * Offset for chat list
   */
  chatListOffset: (state) => {
    return state.offset
  },

  isNewChat: (state) => (partnerId) => {
    return partnerId in state.newChats
  },

  getPartnerName: (state) => (partnerId) => {
    return state.newChats[partnerId]
  }
}

/**
 * Whether the message refers to a transfer made in a blockchain other than ADM.
 * @param {{type: string, hash: unknown}} message normalized message
 * @returns {boolean}
 */
function isCryptoTransferMessage(message) {
  return (
    Boolean(message.type) &&
    !['message', 'reaction', 'attachment', Cryptos.ADM].includes(message.type) &&
    typeof message.hash === 'string' &&
    message.hash.trim().length > 0
  )
}

/**
 * Whether a message counts as unread even if it is not marked so explicitly.
 * @param {{lastMessageHeight: number}} state
 * @param {{height?: number}} message
 * @returns {boolean}
 */
function isNewByHeight(state, { height }) {
  return (
    height === undefined || // legacy unconfirmed socket transaction
    (height > state.lastMessageHeight && state.lastMessageHeight > 0)
  )
}

const mutations = {
  /**
   * @param {number} height
   */
  setHeight(state, height) {
    state.lastMessageHeight = height
  },

  setSyncedTimestamp(state, timestamp) {
    state.syncedTimestamp = timestamp
  },

  setPostponedMessages(state, messages) {
    state.postponedMessages = messages
  },

  setChatOffset(state, { contactId, offset, historyTimestamp }) {
    const chat = state.chats[contactId]

    if (chat) {
      chat.offset = offset
      if (historyTimestamp !== undefined) chat.historyTimestamp = historyTimestamp
    }
  },

  setChatPage(state, { contactId, page }) {
    const chat = state.chats[contactId]

    if (chat) {
      chat.page = page
    }
  },

  setOffset(state, offset) {
    state.offset = offset
  },

  setInitialChatListEmpty(state, value) {
    state.isInitialChatListEmpty = value
  },

  /**
   * When chats are loaded, set to `true`.
   * @param {boolean} value
   */
  setFulfilled(state, value) {
    state.isFulfilled = value
  },

  setChatsActualUntil(state, value) {
    state.chatsActualUntil = value
  },

  /**
   * Create empty chat.
   * @param {string} partnerId
   */
  createEmptyChat(state, partnerId) {
    const chat = state.chats[partnerId]

    // if the chat already exists, nothing to do
    if (chat) {
      return
    }

    state.chats[partnerId] = createChat()
  },

  addNewChat(state, { partnerId, partnerName }) {
    state.newChats[partnerId] = partnerName
  },

  removeNewChat(state, partnerId) {
    delete state.newChats[partnerId]
  },

  /**
   * Push an message to a specific chat by senderId.
   * @param {string} userId Your address
   */
  pushMessage(state, { message, userId, unshift = false, markAsUnread = false }) {
    // do not notify yourself when send message from other device
    const isIncoming = !isStringEqualCI(message.senderId, userId)
    const partnerId = isIncoming ? message.senderId : message.recipientId

    // Match native ADM transfers by ID across chats: a changed sender/recipient must be reported
    // against the original record, not inserted into a second chat as an unrelated transfer.
    // `isCounted` tells that the replaced preview has been marked as unread already.
    let isCounted = false
    let existingAdmTransfer
    let existingAdmTransferChat
    let existingAdmTransferIndex = -1
    Object.values(state.chats).some((chat) => {
      const idx = chat.messages.findIndex(
        (localMessage) => localMessage.type === Cryptos.ADM && localMessage.id === message.id
      )
      if (idx !== -1) {
        existingAdmTransfer = chat.messages[idx]
        existingAdmTransferChat = chat
        existingAdmTransferIndex = idx
        return true
      }
      return false
    })
    if (existingAdmTransfer) {
      // Never let an unverified /api/chatrooms preview overwrite or downgrade a verified record
      if (
        message.isSignatureVerified === false &&
        existingAdmTransfer.isSignatureVerified !== false
      ) {
        return
      }

      // Replace an unverified preview completely when the real signature-verified record arrives
      if (
        existingAdmTransfer.isSignatureVerified === false &&
        message.isSignatureVerified !== false
      ) {
        existingAdmTransferChat.messages.splice(existingAdmTransferIndex, 1)
        isCounted = isNewByHeight(state, existingAdmTransfer)
      } else {
        const hasMismatch =
          message.type !== Cryptos.ADM ||
          !isNumeric(existingAdmTransfer.amount) ||
          !isNumeric(message.amount) ||
          !new BigNumber(existingAdmTransfer.amount).isEqualTo(message.amount) ||
          !isStringEqualCI(existingAdmTransfer.senderId, message.senderId) ||
          !isStringEqualCI(existingAdmTransfer.recipientId, message.recipientId)

        existingAdmTransfer.status = hasMismatch ? TS.INVALID : message.status
        existingAdmTransfer.height = message.height
        existingAdmTransfer.confirmations = message.confirmations
        return
      }
    }

    // Create chat if not exists
    if (!state.chats[partnerId]) {
      state.chats[partnerId] = createChat()
    }

    const chat = state.chats[partnerId]

    // Shouldn't duplicate local messages added directly or received through the socket.
    const localMessageIndex = chat.messages.findIndex(
      (localMessage) => localMessage.id === message.id
    )
    if (localMessageIndex !== -1) {
      const localMessage = chat.messages[localMessageIndex]
      if (localMessage.isSignatureVerified === false && message.isSignatureVerified !== false) {
        // Replace unverified chatroom preview with the full signature-verified message
        chat.messages[localMessageIndex] = message
        if (markAsUnread && isIncoming && !isNewByHeight(state, localMessage)) {
          chat.numOfNewMessages += 1
        }
        return
      }
      if (message.isSignatureVerified === false && localMessage.isSignatureVerified !== false) {
        return
      }
      localMessage.status = message.status
      localMessage.height = message.height
      localMessage.confirmations = message.confirmations
      return
    }

    // Shouldn't duplicate third-party crypto transactions within the chat.
    // The hash is public and says nothing about who sent the message, so a repeated hash in
    // another chat — or claimed by a different sender in the same chat — must not hide the real
    // sender's transfer: `getInconsistentStatus` marks the forged one invalid.
    if (isCryptoTransferMessage(message)) {
      const hash = message.hash.trim()
      const isDuplicateTransfer = chat.messages.some(
        (localTransaction) =>
          localTransaction.type === message.type &&
          isStringEqualCI(localTransaction.senderId, message.senderId) &&
          typeof localTransaction.hash === 'string' &&
          isStringEqualCI(localTransaction.hash.trim(), hash)
      )
      if (isDuplicateTransfer) return
    }

    // use unshift when loading chat history
    if (unshift) {
      chat.messages.unshift(message)
    } else {
      chat.messages.push(message)
    }

    // Live socket and polling paths mark messages explicitly. Loaded history still falls back to
    // the persisted height so a first login or cleared local storage does not mark history unread.
    if ((markAsUnread || isNewByHeight(state, message)) && isIncoming && !isCounted) {
      chat.numOfNewMessages += 1
    }
  },

  /**
   * Mark messages of specific chat as read.
   * @param {string} partnerId
   */
  markAsRead(state, partnerId) {
    const chat = state.chats[partnerId]

    if (chat) {
      chat.numOfNewMessages = 0
    }
  },

  /**
   * Marks all chats as read.
   */
  markAllAsRead(state) {
    const senderIds = Object.keys(state.chats)

    senderIds.forEach((senderId) => {
      state.chats[senderId].numOfNewMessages = 0
    })
  },

  /**
   * Update message `id` & `status` when
   * confirmation was received from the server.
   *
   * @param {string} partnerId
   * @param {string} id Local id (random generated)
   * @param {string} realId Real id (from server)
   * @param {string} status Message status
   * @param {object} asset
   * @param {Array} uploadedCids Files of an attachment that are uploaded already, for a retry
   */
  updateMessage(state, { partnerId, id, realId, status, asset, uploadedCids }) {
    const chat = state.chats[partnerId]

    if (chat) {
      const message = chat.messages.find((message) => message.id === id)

      if (message) {
        if (realId) {
          message.id = realId
        }
        if (status) {
          message.status = status
        }
        if (asset) {
          message.asset = asset
        }
        if (uploadedCids) {
          message.uploadedCids = uploadedCids
        }
      }
    }
  },

  updateCryptoTransferMessage(
    state,
    {
      partnerId,
      id,
      hash,
      status,
      confirmations,
      instantlock,
      instantlock_internal,
      instantsend,
      isInclusionCorroborated
    }
  ) {
    const chat = state.chats[partnerId]

    if (!chat || (!id && !hash)) {
      return
    }

    const message =
      (id ? chat.messages.find((item) => item.id === id) : undefined) ||
      (hash
        ? chat.messages.find(
            (item) =>
              (typeof item.hash === 'string' && isStringEqualCI(item.hash, hash)) ||
              item.id === hash
          )
        : undefined)

    if (!message) {
      return
    }

    if (status) {
      message.status = status
    }
    if (typeof confirmations === 'number') {
      message.confirmations = confirmations
    }
    if (typeof instantlock === 'boolean') {
      message.instantlock = instantlock
    }
    if (typeof instantlock_internal === 'boolean') {
      message.instantlock_internal = instantlock_internal
    }
    if (typeof instantsend === 'boolean') {
      message.instantsend = instantsend
    }
    if (typeof isInclusionCorroborated === 'boolean') {
      message.isInclusionCorroborated = isInclusionCorroborated
    }
  },

  /**
   * Removes unconfirmed unsigned `/api/chatrooms/{address}` preview rows once signed history
   * for that specific room (or the exact transaction ID) has arrived.
   *
   * Absence from an account-wide `/api/chats/get` page is never treated as proof that a preview
   * was fabricated, so other rooms stay intact until they receive signed room or poll records.
   */
  pruneUnverifiedPreviews(state, { contactId, partnerIds = [], messageIds = [] } = {}) {
    const confirmedMessageIds = new Set(messageIds.map(String))

    const pruneChat = (partnerId) => {
      const chat = state.chats?.[partnerId]
      if (!chat || !Array.isArray(chat.messages)) return

      const hasSignedPartnerMatch = partnerIds.some((id) => isStringEqualCI(id, partnerId))
      const beforeLength = chat.messages.length
      // Filtering the reactive array would store reactive wrappers of the messages in the state,
      // and such a state cannot be cloned for IndexedDB
      const messages = toRaw(chat.messages).filter((msg) => {
        if (msg?.isSignatureVerified !== false) return true
        if (contactId || hasSignedPartnerMatch) return false
        if (msg?.id !== undefined && confirmedMessageIds.has(String(msg.id))) return false
        return true
      })
      if (messages.length !== beforeLength) chat.messages = messages

      if (
        beforeLength > 0 &&
        chat.messages.length === 0 &&
        !state.newChats?.[partnerId] &&
        !isVirtualChat(partnerId)
      ) {
        delete state.chats[partnerId]
      }
    }

    if (contactId) {
      pruneChat(contactId)
      return
    }

    Object.keys(state.chats || {}).forEach(pruneChat)
  },

  /**
   * Add `Welcome to ADAMANT` & `ADAMANT Tokens` to state.chats.
   */
  createAdamantChats(state) {
    const chats = generateAdamantChats()

    Object.entries(chats).forEach(([senderId, chat]) => {
      state.chats[senderId] = chat
    })
  },

  updateScrollPosition(state, { contactId, scrollPosition }) {
    const chat = state.chats[contactId]

    if (chat) {
      chat.scrollPosition = scrollPosition
    }
  },

  setNoActiveNodesDialog(state, { value, afterSendingMessage = false }) {
    if (state.noActiveNodesDialog === false && !afterSendingMessage) {
      return // do not show dialog again
    }

    state.noActiveNodesDialog = value
  },

  addPendingMessage(
    state,
    { messageId, recipientId, timeout, expiresAt, type, files, cids, uploadedCids }
  ) {
    state.pendingMessages[messageId] = {
      recipientId,
      timeout,
      expiresAt,
      type,
      files,
      cids,
      ...(uploadedCids ? { uploadedCids } : {})
    }
  },

  deletePendingMessage(state, messageId) {
    if (state.pendingMessages[messageId]) {
      clearTimeout(state.pendingMessages[messageId].timeout)
      delete state.pendingMessages[messageId]
    }
  },

  /**
   * Replaces the timer that rejects a pending message. Without a timer the message stays pending
   * until the current retry ends.
   */
  setPendingTimeout(state, { messageId, timeout = null }) {
    const pendingMessage = state.pendingMessages[messageId]
    if (pendingMessage) {
      clearTimeout(pendingMessage.timeout)
      pendingMessage.timeout = timeout
    }
  },

  updatePendingMessage(state, { messageId, cids, uploadedCids }) {
    if (state.pendingMessages[messageId]) {
      state.pendingMessages[messageId].cids = cids
      if (uploadedCids !== undefined) {
        state.pendingMessages[messageId].uploadedCids = uploadedCids
      }
    }
  },

  reset(state) {
    pollingSessionId++
    chatSyncs.delete(state)
    activeRetries.clear()
    clearTimeout(interval)
    interval = null
    clearTimeout(loadChatsRetryTimer)
    loadChatsRetryTimer = null

    for (const controller of activeUploadControllers) {
      controller.abort()
    }
    activeUploadControllers.clear()

    Object.values(state.pendingMessages || {}).forEach((entry) => {
      if (entry?.timeout) {
        clearTimeout(entry.timeout)
      }
    })
    state.pendingMessages = {}
    state.chats = {}
    state.lastMessageHeight = 0
    state.syncedTimestamp = 0
    state.postponedMessages = []
    state.isFulfilled = false
    state.offset = 0
    state.isInitialChatListEmpty = false
    state.noActiveNodesDialog = undefined
    state.newChats = {}
    state.chatsActualUntil = 0
  }
}

function safeNormalizeMessages(messages) {
  if (!Array.isArray(messages)) return []

  const normalized = []

  for (const rawMessage of messages) {
    if (!isChatTransactionVisible(rawMessage)) continue

    try {
      normalized.push(normalizeMessage(rawMessage))
    } catch (error) {
      logger.log('chat', 'warn', 'Skipped malformed chat transaction during normalization', {
        id: rawMessage?.id,
        error: error?.name || 'Error'
      })
    }
  }

  return normalized
}

/**
 * Normalize and commit messages from one chat retrieval path.
 *
 * @param {object} context Vuex action context
 * @param {Message[]} messages Raw or decoded ADM transactions
 * @param {object} options
 * @param {boolean} options.markAsUnread Whether incoming messages arrived after initial loading
 */
function commitMessages({ commit, rootState, dispatch }, messages, { markAsUnread = false } = {}) {
  const normalizedMessages = safeNormalizeMessages(messages)
  dispatch('botCommands/reInitCommands', normalizedMessages, { root: true })
  normalizedMessages.forEach((message) => {
    const { recipientId, senderId } = message

    if (
      isStringEqualCI(recipientId, rootState.address) ||
      isStringEqualCI(senderId, rootState.address)
    ) {
      commit('pushMessage', {
        message,
        userId: rootState.address,
        ...(markAsUnread && { markAsUnread: true })
      })
    }
  })
}

/**
 * Starts the timer that rejects a pending message.
 * @param {object} context Vuex action context
 * @param {{messageId: string, recipientId: string}} message
 * @param {number} delayMs
 */
function startPendingTimeout({ dispatch }, { messageId, recipientId }, delayMs) {
  const session = createSessionGuard()

  return {
    expiresAt: Date.now() + delayMs,
    timeout: setTimeout(() => {
      if (!session.isActive()) return
      dispatch('rejectPendingMessage', { messageId, recipientId })
    }, delayMs)
  }
}

/**
 * Asset to send for an attachment message.
 * @param {{files: FileData[], message?: string, replyToId?: string, cids?: Array}} attachment
 * @returns {object}
 */
function createAttachmentPayload({ files, message, replyToId, cids }) {
  const asset = attachmentAsset(files, message, cids)

  return replyToId ? replyWithAttachmentAsset(replyToId, asset) : asset
}

/**
 * Registers a message as pending before a retry requested by the user. A rejected message is not in
 * the list any more. Without the entry, a retry that finds no nodes would leave the message pending
 * forever: nothing would send it again or reject it.
 * @param {object} context Vuex action context
 * @param {{messageId: string}} message
 * @param {number} waitingTimeMs
 */
function registerRetry({ state, commit }, message, waitingTimeMs) {
  if (state.pendingMessages[message.messageId]) return

  commit('addPendingMessage', { ...message, expiresAt: Date.now() + waitingTimeMs })
}

/**
 * Runs a retry of a pending message.
 *
 * Only one retry of a message runs at a time: a repeated call joins it. The message cannot expire
 * while the retry is running, otherwise it would be shown as rejected and still be sent. If the
 * retry leaves the message pending, the rest of its waiting time goes on.
 * @param {object} context Vuex action context
 * @param {{messageId: string, recipientId: string}} message
 * @param {() => Promise<object>} retry
 * @returns {Promise<object>}
 */
function runPendingRetry(context, { messageId, recipientId }, retry) {
  if (activeRetries.has(messageId)) return activeRetries.get(messageId)

  const { state, commit, dispatch } = context
  const session = createSessionGuard()
  const getPendingMessage = () => state?.pendingMessages?.[messageId]

  if (getPendingMessage()) commit('setPendingTimeout', { messageId })

  const activeRetry = retry().finally(() => {
    if (activeRetries.get(messageId) === activeRetry) activeRetries.delete(messageId)

    const pendingMessage = getPendingMessage()
    if (!session.isActive() || !pendingMessage) return

    const remainingMs = pendingMessage.expiresAt - Date.now()
    if (remainingMs > 0) {
      const { timeout } = startPendingTimeout(context, { messageId, recipientId }, remainingMs)
      commit('setPendingTimeout', { messageId, timeout })
    } else {
      dispatch('rejectPendingMessage', { messageId, recipientId })
    }
  })
  activeRetries.set(messageId, activeRetry)

  return activeRetry
}

function retryMessage({ getters, commit, dispatch }, { recipientId, messageId }) {
  const session = createSessionGuard()
  const message = getters.partnerMessageById(recipientId, messageId)

  // update message status from `rejected` to `sent`
  // and then resendMessage
  commit('updateMessage', {
    id: messageId,
    status: TS.PENDING,
    partnerId: recipientId
  })

  if (message) {
    const type = message.isReply
      ? MessageType.RICH_CONTENT_MESSAGE
      : MessageType.BASIC_ENCRYPTED_MESSAGE
    const messageAsset = message.isReply
      ? {
          replyto_id: message.asset.replyto_id,
          reply_message: message.message
        }
      : message.message

    return queueMessage(messageAsset, recipientId, type)
      .then((res) => {
        session.assertActive()
        if (!res.success) {
          throw new Error(i18n.global.t('chats.message_rejected'))
        }

        dispatch('registerPendingMessage', {
          transactionId: res.transactionId,
          messageId,
          recipientId
        })

        return res
      })
      .catch((error) => {
        if (!session.isActive()) {
          throw error
        }
        if (!isAllNodesOfflineError(error)) {
          dispatch('rejectPendingMessage', {
            messageId,
            recipientId
          })
        }

        throw error
      })
  }

  return Promise.reject(new Error('Message not found in history'))
}

async function retryAttachment(
  { state, getters, commit, dispatch },
  { recipientId, messageId, files, cids, uploadedCids }
) {
  const session = createSessionGuard()
  const message = getters.partnerMessageById(recipientId, messageId)
  if (!message) {
    return Promise.reject(new Error('Message not found in history'))
  }

  commit('updateMessage', {
    id: messageId,
    status: TS.PENDING,
    partnerId: recipientId
  })

  const attachment = {
    files,
    message: message.message,
    replyToId: message.isReply ? message.asset.replyto_id : undefined
  }
  const existingUploadedCids = uploadedCids ?? state?.pendingMessages?.[messageId]?.uploadedCids
  let uploadData

  try {
    uploadData = await dispatch('uploadConsistently', {
      files,
      cids,
      ...(existingUploadedCids ? { uploadedCids: existingUploadedCids } : {})
    })
    session.assertActive()

    if (uploadData.error) {
      throw uploadData.error
    }
  } catch (err) {
    if (!session.isActive()) {
      throw err
    }
    if (!isAllNodesOfflineError(err)) {
      dispatch('rejectPendingMessage', {
        messageId,
        recipientId
      })

      throw err
    }

    // Preserve any partially uploaded CIDs for the next retry, keep status PENDING,
    // and exit before queuing the ADM message while IPFS is still offline.
    if (uploadData?.newCids) {
      commit('updateMessage', {
        id: messageId,
        asset: createLocalAttachmentAsset({ ...attachment, cids: uploadData.newCids }),
        partnerId: recipientId
      })

      commit('updatePendingMessage', {
        cids: uploadData.newCids,
        ...(uploadData.uploadedCids ? { uploadedCids: uploadData.uploadedCids } : {}),
        messageId
      })
    }

    throw err
  }

  session.assertActive()
  const uploadedAttachment = { ...attachment, cids: uploadData.newCids }

  commit('updateMessage', {
    id: messageId,
    asset: createLocalAttachmentAsset(uploadedAttachment),
    ...(uploadData.uploadedCids ? { uploadedCids: uploadData.uploadedCids } : {}),
    partnerId: recipientId
  })

  commit('updatePendingMessage', {
    cids: uploadData.newCids,
    ...(uploadData.uploadedCids ? { uploadedCids: uploadData.uploadedCids } : {}),
    messageId
  })

  return queueMessage(
    createAttachmentPayload(uploadedAttachment),
    recipientId,
    MessageType.RICH_CONTENT_MESSAGE
  )
    .then((res) => {
      session.assertActive()
      if (!res.success) {
        throw new Error(i18n.global.t('chats.message_rejected'))
      }
      dispatch('registerPendingMessage', {
        transactionId: res.transactionId,
        messageId,
        recipientId
      })
      return res
    })
    .catch((err) => {
      if (!session.isActive()) {
        throw err
      }
      if (!isAllNodesOfflineError(err)) {
        dispatch('rejectPendingMessage', {
          messageId,
          recipientId
        })
      }

      throw err
    })
}

/**
 * Removes unsigned previews of the chats that have received signed messages.
 * @param {object} context Vuex action context
 * @param {Message[]} messages Verified ADM transactions
 */
function pruneReplacedPreviews({ state, rootState, commit }, messages) {
  const hasUnverifiedPreviews = Object.values(state.chats || {}).some((chat) =>
    chat?.messages?.some((message) => message?.isSignatureVerified === false)
  )
  if (!hasUnverifiedPreviews || messages.length === 0) return

  const accountAddress = rootState?.address
  commit('pruneUnverifiedPreviews', {
    partnerIds: messages
      .map(({ senderId, recipientId }) =>
        accountAddress && isStringEqualCI(senderId, accountAddress) ? recipientId : senderId
      )
      .filter(Boolean),
    messageIds: messages.map(({ id }) => String(id ?? '')).filter(Boolean)
  })
}

const actions = {
  /**
   * Get chat rooms.
   *
   * Important:
   *  - Must be called once during initialization.
   *
   * @returns {Promise}
   */
  loadChats({ commit, dispatch, rootState, getters }, { perPage = 25 } = {}) {
    const session = createSessionGuard()
    clearTimeout(loadChatsRetryTimer)
    loadChatsRetryTimer = null
    commit('setFulfilled', false)

    return admApi
      .getChatRooms(rootState.address, { limit: perPage })
      .then((result) => {
        if (!session.isActive()) return

        const { messages, fetchedCount = 0 } = result

        dispatch('pushMessages', messages)

        // Do not advance `lastMessageHeight` from `/api/chatrooms/{address}` previews:
        // previews are unsigned single-node snapshots and must stay separate from the signed
        // `/api/chats/get` polling watermark.
        if (fetchedCount > 0) {
          commit('setOffset', fetchedCount)
        }

        commit('setInitialChatListEmpty', fetchedCount === 0)
        commit('setFulfilled', true)
      })
      .catch((err) => {
        if (!session.isActive()) return

        if (getters.isNoNodesDialogAllowed(err)) {
          commit('setNoActiveNodesDialog', { value: true })
        }

        // Polling does not start without the chat list
        loadChatsRetryTimer = setTimeout(() => {
          loadChatsRetryTimer = null
          if (session.isActive()) {
            dispatch('loadChats')
          }
        }, 5000) // retry in 5 seconds
      })
  },

  loadChatsPaged({ commit, dispatch, rootState, state }, { perPage = 25 } = {}) {
    const offset = state.offset

    if (offset === -1) {
      return Promise.reject(new Error('No more chats'))
    }

    const session = createSessionGuard()
    // The next page may come from a node that does not have the newest chats yet
    const requestOffset = Math.max(0, offset - OFFSET_OVERLAP)

    return admApi
      .getChatRooms(rootState.address, { offset: requestOffset, limit: perPage })
      .then(({ messages, fetchedCount = 0 }) => {
        if (!session.isActive()) return

        dispatch('pushMessages', messages)

        const covered = requestOffset + fetchedCount
        commit('setOffset', covered > offset ? covered : -1)
      })
  },

  /**
   * Get chat room messages.
   *
   * @param {string} contactId Adamant address
   * @param {number} perPage Messages per page
   * @returns {Promise}
   */
  getChatRoomMessages(
    { state, rootState, dispatch, commit, getters },
    { contactId, perPage = 25 } = {}
  ) {
    if (isVirtualChat(contactId)) {
      commit('setChatOffset', { contactId, offset: -1 })
      return Promise.resolve()
    }

    const offset = getters.chatOffset(contactId)
    const page = getters.chatPage(contactId)

    if (offset === -1) {
      return Promise.reject(new Error('No more messages'))
    }

    const isInitialPage = offset === 0
    const session = createSessionGuard()

    return admApi
      .getChatRoomMessages(rootState.address, contactId, { offset, limit: perPage }, true, {
        oldestTimestamp: isInitialPage ? undefined : state?.chats?.[contactId]?.historyTimestamp
      })
      .then(({ messages, lastOffset, oldestTimestamp, isComplete, error }) => {
        if (!session.isActive()) return

        const hasAdvanced = isComplete || lastOffset > offset
        dispatch('unshiftMessages', messages)
        if (isInitialPage && hasAdvanced) {
          const roomMessages =
            typeof getters?.messages === 'function' ? getters.messages(contactId) : []
          const hasUnverifiedInRoom = roomMessages.some((msg) => msg?.isSignatureVerified === false)
          if (hasUnverifiedInRoom) {
            commit('pruneUnverifiedPreviews', { contactId })
          }
        }

        if (isComplete) {
          commit('setChatOffset', { contactId, offset: -1 }) // no more messages
        } else if (hasAdvanced) {
          commit('setChatOffset', {
            contactId,
            offset: lastOffset,
            historyTimestamp: oldestTimestamp
          })
          commit('setChatPage', { contactId, page: page + 1 })
        }

        // The received messages are shown already, the rest has to be requested again
        if (error) throw error
      })
      .catch((err) => {
        if (!session.isActive()) {
          throw new SessionChangedError()
        }
        if (getters?.isNoNodesDialogAllowed?.(err)) {
          commit('setNoActiveNodesDialog', { value: true })
        }
        throw err
      })
  },

  /**
   * Push array of messages and sort by senderId.
   * @param {Message[]} messages Array of messages
   */
  pushMessages(context, messages) {
    commitMessages(context, messages)
  },

  /**
   * Push messages received after the initial chat snapshot and mark incoming ones as unread.
   * @param {Message[]} messages Array of live or reconciled messages
   */
  pushNewMessages(context, messages) {
    commitMessages(context, messages, { markAsUnread: true })
  },

  unshiftMessages({ commit, rootState, dispatch }, messages) {
    const normalizedMessages = safeNormalizeMessages(messages)
    dispatch('botCommands/reInitCommands', normalizedMessages, { root: true })
    normalizedMessages.forEach((message) => {
      if (
        isStringEqualCI(message.recipientId, rootState.address) ||
        isStringEqualCI(message.senderId, rootState.address)
      ) {
        commit('pushMessage', {
          message: message,
          userId: rootState.address,

          unshift: true
        })
      }
    })
  },

  /**
   * Request for new messages.
   * This is a temporary solution until the sockets are implemented.
   * @returns {Promise}
   */
  async getNewMessages({ getters, state, rootState, commit, dispatch }) {
    if (!state.isFulfilled) {
      throw new Error('Chat is not fulfilled')
    }

    const session = createSessionGuard()
    if (!chatSyncs.has(state)) {
      const newSync = new ChatSync(state)
      chatSyncs.set(state, newSync)

      // It has to be saved before the messages of an unfinished poll
      if (newSync.restoredTimestamp > 0) commit('setSyncedTimestamp', newSync.restoredTimestamp)
    }
    const sync = chatSyncs.get(state)
    const fromHeight = state.lastMessageHeight > 0 ? state.lastMessageHeight : 0

    const { isComplete, nodeTimestamp, syncedTimestamp, highestTransaction, postponedMessages } =
      await sync.poll({
        fromHeight,
        wasChatListEmpty: state.isInitialChatListEmpty,
        isActive: session.isActive,
        onMessages: ({ newMessages, history }) => {
          if (history.length > 0) dispatch('pushMessages', history)
          if (newMessages.length > 0) dispatch('pushNewMessages', newMessages)

          pruneReplacedPreviews({ state, rootState, commit }, [...history, ...newMessages])
        }
      })
    if (!session.isActive()) return

    // Before the time and the height, so that these are never saved without the messages
    if (postponedMessages) commit('setPostponedMessages', postponedMessages)
    if (!isComplete) return

    const validUntil =
      adamant.toTimestamp(nodeTimestamp) + getters.chatsActualityTimeout + CHAT_ACTUALITY_BUFFER_MS
    commit('setChatsActualUntil', validUntil)
    if (syncedTimestamp > (state.syncedTimestamp || 0)) {
      commit('setSyncedTimestamp', syncedTimestamp)
    }

    // The messages are already delivered, so waiting for the other nodes delays only the next poll
    const height = await sync.confirmHeight(highestTransaction, fromHeight)
    if (session.isActive() && height > state.lastMessageHeight) {
      commit('setHeight', height)
    }
  },

  /**
   * Starts new chat with specified address.
   *
   * 1. Validate partner address.
   * 2. Get partner publicKey.
   * 3. Set partner name if provided.
   * 4. Create empty chat.
   *
   * @todo Do I need to save the partner public key in state?
   */
  createChat({ commit, rootGetters }, { partnerId, partnerName = '', persistPartnerName = true }) {
    if (!validateAddress('ADM', partnerId)) {
      return Promise.reject(new Error('Invalid user address'))
    }

    const session = createSessionGuard()

    return admApi
      .getPublicKey(partnerId)
      .then((key) => {
        session.assertActive()
        // @todo this check must be performed on the server and return error 400 instead of 200
        if (!key) {
          throw new Error('Account not found')
        }

        return key
      })
      .then((key) => {
        session.assertActive()
        // Do not silently overwrite an existing partner display name from deep-link labels
        const existingName = rootGetters?.['partners/displayName']?.(partnerId)
        if (partnerName && !existingName) {
          commit(
            'partners/displayName',
            {
              partner: partnerId,
              displayName: partnerName,
              ...(persistPartnerName === false ? { persist: false } : {})
            },
            { root: true }
          )
        }

        commit('createEmptyChat', partnerId)
        commit('removeNewChat', partnerId)

        return key
      })
  },

  /**
   * Adds a message to the chat, and sends it to the server.
   * After confirmation, `id` and `status` will be updated.
   *
   * @param {string} message
   * @param {string} recipientId
   * @param {string} replyToId Optional
   * @returns {Promise}
   */
  async sendMessage({ commit, rootState, dispatch, getters }, { message, recipientId, replyToId }) {
    const session = createSessionGuard()
    let id
    try {
      const type = replyToId
        ? MessageType.RICH_CONTENT_MESSAGE
        : MessageType.BASIC_ENCRYPTED_MESSAGE

      const messageAsset = replyToId
        ? replyMessageAsset({
            replyToId,
            replyMessage: message
          })
        : message

      const signedTransaction = admApi.signChatMessageTransaction({
        to: recipientId,
        message: messageAsset,
        type
      })

      id = adamant.getTransactionId(signedTransaction)

      const messageObject = createMessage({
        id,
        message,
        recipientId,
        senderId: rootState.address,
        replyToId
      })

      commit('pushMessage', {
        message: messageObject,
        userId: rootState.address
      })

      const transaction = await queueSignedMessage(signedTransaction)
      session.assertActive()

      if (!transaction.success) {
        throw new Error(i18n.global.t('chats.message_rejected'))
      }

      commit('updateMessage', {
        id,
        status: TS.REGISTERED,
        partnerId: recipientId
      })
    } catch (error) {
      if (!session.isActive()) {
        throw error
      }

      if (isAllNodesOfflineError(error)) {
        // if the error is caused by connection we keep the message in PENDING status
        // and try to resend it after the connection is restored

        // timeout for self deleting out of pending messages
        const pendingTimeout = startPendingTimeout(
          { dispatch },
          { messageId: id, recipientId },
          Number(CryptosInfo.ADM.timeout.message)
        )

        // put the message into pending messages object
        commit('addPendingMessage', {
          messageId: id,
          type: MessageType.BASIC_ENCRYPTED_MESSAGE,
          recipientId,
          ...pendingTimeout
        })

        commit('updateMessage', {
          id,
          status: TS.PENDING,
          partnerId: recipientId
        })
      } else {
        if (getters.isNoNodesDialogAllowed(error)) {
          commit('setNoActiveNodesDialog', { value: true, afterSendingMessage: true })
        }

        if (id) {
          commit('updateMessage', {
            id,
            status: TS.REJECTED,
            partnerId: recipientId
          })
        }
      }
      throw error
    }
  },

  /**
   * Send files to the chat.
   * After confirmation, `id` and `status` will be updated.
   *
   * @param {string} message
   * @param {string} recipientId
   * @param {FileData[]} files
   * @param {string} replyToId Optional
   * @returns {Promise}
   */
  async sendAttachment(
    { commit, rootState, dispatch, rootGetters, getters },
    { files, message, recipientId, replyToId }
  ) {
    const session = createSessionGuard()
    const recipientPublicKey = await getPublicKey(recipientId)
    const senderPublicKey = await getPublicKey(rootState.address)
    session.assertActive()

    const messageObject = createAttachment({
      message,
      recipientId,
      senderId: rootState.address,
      recipientPublicKey,
      senderPublicKey,
      files,
      replyToId
    })

    commit('pushMessage', {
      message: messageObject,
      userId: rootState.address
    })

    const messageId = messageObject.id
    const attachment = { files, message, replyToId }

    /** Keeps the message pending, so that it is sent when the connection is back */
    const keepPending = ({ newCids, uploadedCids }) => {
      commit('addPendingMessage', {
        messageId,
        type: MessageType.RICH_CONTENT_MESSAGE,
        cids: newCids,
        ...(uploadedCids ? { uploadedCids } : {}),
        recipientId,
        ...startPendingTimeout(
          { dispatch },
          { messageId, recipientId },
          Number(CryptosInfo.ADM.timeout.attachment)
        ),
        files
      })

      commit('updateMessage', { id: messageId, status: TS.PENDING, partnerId: recipientId })
    }

    const reject = (error, { uploadedCids } = {}) => {
      if (getters.isNoNodesDialogAllowed(error)) {
        commit('setNoActiveNodesDialog', { value: true, afterSendingMessage: true })
      }

      commit('updateMessage', {
        id: messageId,
        status: TS.REJECTED,
        ...(uploadedCids ? { uploadedCids } : {}),
        partnerId: recipientId
      })
    }

    const areAdmNodesDisabled = rootGetters['nodes/adm'].every((node) => node.status === 'disabled')

    if (areAdmNodesDisabled) {
      const error = new AllNodesDisabledError('adm')
      reject(error)
      throw error
    }

    files.forEach(({ cid }) => {
      commit('attachment/setUploadProgress', { cid, progress: 0 }, { root: true })
    })

    const uploadData = await dispatch('uploadConsistently', {
      files,
      cids: files.map((file) => [file.cid, file.preview?.cid])
    })
    session.assertActive()

    // Heisenbug: After uploading an MP4 file, the CID returned by the IPFS node differs from the locally computed one.
    // So we update the CIDs one more time, just to be sure.
    const uploadedAttachment = { ...attachment, cids: uploadData.newCids }
    commit('updateMessage', {
      id: messageId,
      partnerId: recipientId,
      asset: createLocalAttachmentAsset(uploadedAttachment)
    })

    if (uploadData.error) {
      if (isAllNodesOfflineError(uploadData.error)) {
        // Never queue/send the ADM message while IPFS upload is incomplete: keep the attachment
        // pending for retry once IPFS recovers so the sender is not charged for missing files.
        keepPending(uploadData)
      } else {
        reject(uploadData.error, uploadData)

        files.forEach(({ cid }) => {
          commit('attachment/resetUploadProgress', { cid }, { root: true })
        })
      }

      throw uploadData.error
    }

    try {
      const res = await queueMessage(
        createAttachmentPayload(uploadedAttachment),
        recipientId,
        MessageType.RICH_CONTENT_MESSAGE
      )
      session.assertActive()

      if (isAllNodesOfflineError(res)) {
        throw new AllNodesOfflineError('adm')
      }

      if (isAllNodesDisabledError(res)) {
        throw new AllNodesDisabledError('adm')
      }

      if (!res.success) {
        throw new Error(i18n.global.t('chats.message_rejected'))
      }

      // update `message.status` to 'REGISTERED'
      // and `message.id` with `realId` from server
      commit('updateMessage', {
        id: messageId,
        realId: res.transactionId,
        status: TS.REGISTERED, // not confirmed yet, wait to be stored in the blockchain (optional line)
        partnerId: recipientId
      })

      return res
    } catch (err) {
      if (session.isActive()) {
        if (isAllNodesOfflineError(err)) {
          keepPending(uploadData)
        } else {
          reject(err, uploadData)
        }
      }

      throw err // call the error again so that it can be processed inside view
    }
  },

  /**
   * Resend message, in case the connection fails.
   * @param {string} recipientId
   * @param {string} messageId
   * @returns {Promise}
   */
  resendMessage(context, { recipientId, messageId }) {
    registerRetry(
      context,
      { messageId, recipientId, type: MessageType.BASIC_ENCRYPTED_MESSAGE },
      Number(CryptosInfo.ADM.timeout.message)
    )

    return runPendingRetry(context, { messageId, recipientId }, () =>
      retryMessage(context, { recipientId, messageId })
    )
  },

  /**
   * Resend attachment, in case the connection fails at upload or at send.
   * @param {string} recipientId
   * @param {number} messageId
   * @param {FileData[]} files
   * @param {cids} cids (in case some files were successfully uploaded and their cids changed)
   * @returns {Promise}
   */
  resendAttachment(context, payload) {
    registerRetry(
      context,
      { ...payload, type: MessageType.RICH_CONTENT_MESSAGE },
      Number(CryptosInfo.ADM.timeout.attachment)
    )

    return runPendingRetry(context, payload, () => retryAttachment(context, payload))
  },

  /**
   * Sends a rejected attachment again. The files are kept only until the app is closed.
   * @param {string} recipientId
   * @param {string} messageId
   * @returns {Promise}
   */
  async resendRejectedAttachment({ getters, commit, dispatch }, { recipientId, messageId }) {
    const message = getters.partnerMessageById(recipientId, messageId)
    const files = (message?.localFiles ?? []).filter(isLocalFile).map(({ file }) => file)
    if (files.length === 0) {
      throw new Error(i18n.global.t('chats.file_not_found'))
    }

    const uploadedCids = message.uploadedCids
    files.forEach(({ cid }, index) => {
      // A file without upload progress counts as uploaded
      if (!uploadedCids?.[index]) {
        commit('attachment/setUploadProgress', { cid, progress: 0 }, { root: true })
      }
    })

    return dispatch('resendAttachment', {
      recipientId,
      messageId,
      files,
      cids: files.map((file, index) => uploadedCids?.[index] ?? [file.cid, file.preview?.cid]),
      uploadedCids
    })
  },

  async uploadConsistently({ commit, rootGetters }, { files, cids, uploadedCids }) {
    const session = createSessionGuard()
    const { subscribeOffline } = useConsiderOffline({ getters: rootGetters })

    const getProgress = (cid) => rootGetters['attachment/getUploadProgress'](cid)

    const setUploadProgress = (cid, progress) => {
      if (!session.isActive()) return
      commit('attachment/setUploadProgress', { cid, progress }, { root: true })
    }

    const completed = Array.isArray(files)
      ? files.map((_, index) =>
          Array.isArray(uploadedCids) && uploadedCids[index] ? uploadedCids[index] : null
        )
      : []
    const resolvedCids = Array.isArray(files)
      ? files.map(
          (file, index) => completed[index] ?? cids?.[index] ?? [file.cid, file.preview?.cid]
        )
      : []

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index]
      const originalCid = file.cid

      if (!session.isActive()) {
        return {
          newCids: resolvedCids,
          uploadedCids: completed,
          error: new SessionChangedError()
        }
      }

      // Skip files already uploaded on a previous attempt, preserving the node-returned CIDs
      // even when they differ from the original locally computed `file.cid`.
      if (completed[index]) {
        resolvedCids[index] = completed[index]
        continue
      }

      if (getProgress(originalCid) === 100) {
        completed[index] = resolvedCids[index]
        continue
      }

      setUploadProgress(originalCid, 0)

      const controller = new AbortController()
      activeUploadControllers.add(controller)
      const unsubscribe = subscribeOffline(() => {
        controller.abort()
      })

      try {
        const { cids: newCids } = await uploadFile(
          file,
          (progress) => setUploadProgress(originalCid, progress),
          controller.signal
        )

        if (!session.isActive()) {
          return {
            newCids: resolvedCids,
            uploadedCids: completed,
            error: new SessionChangedError()
          }
        }

        commit('attachment/resetUploadProgress', { cid: originalCid }, { root: true })
        completed[index] = newCids
        resolvedCids[index] = newCids
      } catch (error) {
        if (session.isActive()) {
          setUploadProgress(originalCid, 0)
        }

        const errorToThrow = !session.isActive()
          ? new SessionChangedError()
          : controller.signal.aborted || isAllNodesOfflineError(error)
            ? new AllNodesOfflineError('adm')
            : error

        return {
          newCids: resolvedCids,
          uploadedCids: completed,
          error: errorToThrow
        }
      } finally {
        activeUploadControllers.delete(controller)
        unsubscribe()
      }
    }

    return { newCids: resolvedCids, uploadedCids: completed }
  },

  registerPendingMessage({ commit }, { messageId, recipientId, transactionId }) {
    commit('updateMessage', {
      id: messageId,
      realId: transactionId,
      status: TS.REGISTERED,
      partnerId: recipientId
    })

    commit('deletePendingMessage', messageId)
  },

  rejectPendingMessage({ commit }, { messageId, recipientId }) {
    commit('updateMessage', {
      id: messageId,
      status: TS.REJECTED,
      partnerId: recipientId
    })

    commit('deletePendingMessage', messageId)
  },

  /**
   * React to a message with emoji.
   * After confirmation, `id` and `status` will be updated.
   *
   * @param {string} recipientId
   * @param {string} reactToId
   * @param {string} reactMessage Emoji
   * @returns {Promise}
   */
  sendReaction({ commit, rootState }, { recipientId, reactToId, reactMessage }) {
    const session = createSessionGuard()
    const messageObject = createReaction({
      recipientId,
      senderId: rootState.address,
      reactToId,
      reactMessage
    })

    commit('pushMessage', {
      message: messageObject,
      userId: rootState.address
    })

    const type = MessageType.RICH_CONTENT_MESSAGE
    return queueMessage(messageObject.asset, recipientId, type)
      .then((res) => {
        session.assertActive()
        // @todo this check must be performed on the server
        if (!res.success) {
          throw new Error(i18n.global.t('chats.message_rejected'))
        }

        // update `message.status` to 'REGISTERED'
        // and `message.id` with `realId` from server
        commit('updateMessage', {
          id: messageObject.id,
          realId: res.transactionId,
          status: TS.REGISTERED, // not confirmed yet, wait to be stored in the blockchain (optional line)
          partnerId: recipientId
        })

        return res
      })
      .catch((err) => {
        if (!session.isActive()) {
          throw err
        }
        // update `message.status` to 'REJECTED'
        commit('updateMessage', {
          id: messageObject.id,
          status: TS.REJECTED,
          partnerId: recipientId
        })

        throw err // call the error again so that it can be processed inside view
      })
  },

  /**
   * Fast crypto-transfer, to display transaction in chat
   * before confirmation.
   * @param {number} transactionId
   * @param {string} recipientId
   * @param {string} type ADM, ETH...
   * @param {string} status Can be: `sent`, `confirmed`, 'REJECTED'
   * @param {number} amount
   * @param {string} hash Transaction hash
   * @param {string} comment Transaction comment
   * @returns {number} Transaction ID
   */
  pushTransaction({ commit, rootState }, payload) {
    const {
      transactionId,
      recipientId,
      type,
      status,
      amount,
      hash,
      comment = '',
      replyToId
    } = payload

    const transactionObject = createTransaction({
      transactionId,
      recipientId,
      type,
      status,
      amount,
      hash,
      comment,
      senderId: rootState.address,
      replyToId
    })

    commit('pushMessage', {
      message: transactionObject,
      userId: rootState.address
    })

    // reset scroll position
    commit('updateScrollPosition', {
      contactId: recipientId,
      scrollPosition: undefined
    })

    return transactionObject.id
  },

  startInterval: {
    root: true,
    handler({ dispatch, getters }) {
      // Start a new polling session and cancel the previously scheduled tick.
      const currentSessionId = ++pollingSessionId
      clearTimeout(interval)

      function repeat() {
        // Polling has been stopped/restarted, ignore stale loop.
        if (currentSessionId !== pollingSessionId) return

        dispatch('getNewMessages')
          .catch((err) => {
            // Skip stale async completion after stop/logout.
            if (currentSessionId !== pollingSessionId) return
            logger.log('chat', 'warn', err)
          })
          .then(() => {
            // Do not schedule next timeout for stale session.
            if (currentSessionId !== pollingSessionId) return
            const timeout = getters.chatsPollingTimeout
            interval = setTimeout(repeat, timeout)
          })
      }

      repeat()
    }
  },

  stopInterval: {
    root: true,
    handler() {
      // Invalidate current session so in-flight promise chain cannot re-schedule polling.
      pollingSessionId++
      clearTimeout(interval)
    }
  },

  /** Resets module state **/
  reset: {
    root: true,
    handler({ commit }) {
      commit('reset')
    }
  }
}

export default {
  state,
  getters,
  mutations,
  actions,
  namespaced: true
}
