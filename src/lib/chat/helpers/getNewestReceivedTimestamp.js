import { TransactionStatus as TS } from '@/lib/constants'
import { isVirtualChat } from '@/lib/chat/meta/utils'

/**
 * Time of the newest message received from the network, not counting the previews of the chat list.
 * @param {Record<string, {messages: object[]}>} chats
 * @returns {number} `0` if there are no such messages
 */
export function getNewestReceivedTimestamp(chats) {
  let newest = 0

  Object.entries(chats || {}).forEach(([partnerId, chat]) => {
    if (isVirtualChat(partnerId) || !Array.isArray(chat?.messages)) return

    chat.messages.forEach((message) => {
      if (!message || message.isSignatureVerified === false) return
      if (message.status === TS.PENDING || message.status === TS.REJECTED) return

      newest = Math.max(newest, Number(message.timestamp) || 0)
    })
  })

  return newest
}
