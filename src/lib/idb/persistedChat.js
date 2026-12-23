import { TransactionStatus as TS } from '@/lib/constants'
import { isStringEqualCI } from '@/lib/textHelpers'

/** Messages created on this device, as opposed to transfers, which are tracked by their hash */
const CHAT_MESSAGE_TYPES = ['message', 'reaction', 'attachment']

/**
 * What a chat looks like in IndexedDB.
 *
 * The files of a sent attachment are only needed until they are uploaded. They are not saved: as
 * JSON they take 14 times their size, and a `File` cannot be restored from it.
 * @param {object} chat
 * @returns {object}
 */
export function toPersistedChat(chat) {
  if (!Array.isArray(chat?.messages) || !chat.messages.some((message) => message?.localFiles)) {
    return chat
  }

  return {
    ...chat,
    messages: chat.messages.map((message) => {
      if (!message?.localFiles) return message

      const persistedMessage = { ...message }
      delete persistedMessage.localFiles
      return persistedMessage
    })
  }
}

/**
 * Pending messages that can be sent after a restart. The ones with files cannot, see
 * `toPersistedChat()`.
 * @param {Record<string, object>} pendingMessages
 * @returns {Record<string, object>}
 */
export function toPersistedPendingMessages(pendingMessages) {
  return Object.fromEntries(
    Object.entries(pendingMessages ?? {}).filter(([, message]) => message && !message.files)
  )
}

/**
 * Marks the messages that were being sent when the app was closed as rejected. Otherwise they would
 * stay pending forever. If a message did reach the network, its status is updated by the next poll.
 * @param {object} chat restored chat
 * @param {{address: string, pendingMessages: Record<string, object>}} account
 * @returns {object}
 */
export function rejectInterruptedMessages(chat, { address, pendingMessages }) {
  if (!Array.isArray(chat?.messages) || !address) return chat

  return {
    ...chat,
    messages: chat.messages.map((message) =>
      message?.status === TS.PENDING &&
      CHAT_MESSAGE_TYPES.includes(message.type) &&
      isStringEqualCI(message.senderId, address) &&
      !Object.hasOwn(pendingMessages, message.id)
        ? { ...message, status: TS.REJECTED }
        : message
    )
  }
}
