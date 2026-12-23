import type { NormalizedChatMessageTransaction } from './normalizeMessage'
import { TransactionStatus as TS } from '@/lib/constants'
import { isLocalFile } from '@/lib/files/guards'
import { isStringEqualCI } from '@/lib/textHelpers'

type Message = NormalizedChatMessageTransaction

/** Own message that could not be sent */
export function isRejectedOutgoingMessage(message: Message, address: string) {
  return (
    ['message', 'attachment'].includes(message.type) &&
    message.status === TS.REJECTED &&
    isStringEqualCI(message.senderId, address)
  )
}

/** The files of an attachment are kept only until the app is closed */
export function canRetryMessage(message: Message, address: string) {
  return (
    isRejectedOutgoingMessage(message, address) &&
    (message.type !== 'attachment' || Boolean(message.localFiles?.some(isLocalFile)))
  )
}

/**
 * Whether other messages can refer to this one. An attachment gets a transaction ID only after its
 * files are uploaded, so until then a reply or a reaction would point to nothing.
 */
export function canReferToMessage(message: Message, address: string) {
  if (isRejectedOutgoingMessage(message, address)) return false

  return !(
    message.type === 'attachment' &&
    message.status === TS.PENDING &&
    isStringEqualCI(message.senderId, address)
  )
}
