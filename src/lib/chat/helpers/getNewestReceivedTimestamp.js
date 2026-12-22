import { getNetworkMessages } from './getNetworkMessages'

/**
 * Time of the newest message received from the network, not counting the previews of the chat list.
 * @param {Record<string, {messages: object[]}>} chats
 * @returns {number} `0` if there are no such messages
 */
export function getNewestReceivedTimestamp(chats) {
  return getNetworkMessages(chats)
    .filter(({ isSignatureVerified }) => isSignatureVerified !== false)
    .reduce((newest, { timestamp }) => Math.max(newest, Number(timestamp) || 0), 0)
}
