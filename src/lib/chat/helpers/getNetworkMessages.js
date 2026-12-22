import { TransactionStatus as TS } from '@/lib/constants'
import { isVirtualChat, isWelcomeMessage } from '@/lib/chat/meta/utils'

/**
 * Messages that have been received from the network, including the previews of the chat list.
 * Skips the built-in messages of the ADAMANT chats, which every account has, and the messages of
 * this device that have not been sent.
 * @param {Record<string, {messages: object[]}>} chats
 * @returns {object[]}
 */
export function getNetworkMessages(chats) {
  return Object.entries(chats || {}).flatMap(([partnerId, chat]) => {
    if (isVirtualChat(partnerId) || !Array.isArray(chat?.messages)) return []

    return chat.messages.filter(
      (message) =>
        message &&
        !isWelcomeMessage(message) &&
        message.status !== TS.PENDING &&
        message.status !== TS.REJECTED
    )
  })
}
