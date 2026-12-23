import {
  attachmentAsset,
  replyMessageAsset,
  replyWithAttachmentAsset
} from '@/lib/adamant-api/asset'
import type { FileData } from '@/lib/files'

/** Limit of ADM nodes for the encrypted message, in hex characters */
const MAX_ENCRYPTED_MESSAGE_LENGTH = 20480

/** Authentication tag that `nacl.box` adds to the message, in bytes */
const ENCRYPTION_OVERHEAD = 16

type OutgoingMessage = {
  message: string
  replyToId?: string
  files?: FileData[]
}

const getPayload = ({ message, replyToId, files }: OutgoingMessage) => {
  if (files?.length) {
    const asset = attachmentAsset(files, message)

    return JSON.stringify(replyToId ? replyWithAttachmentAsset(replyToId, asset) : asset)
  }

  return replyToId
    ? JSON.stringify(replyMessageAsset({ replyToId, replyMessage: message }))
    : message
}

/**
 * Whether ADM nodes would refuse a message because of its length. The limit applies to the encrypted
 * bytes, so a text in Cyrillic or with emojis reaches it earlier than one in English.
 */
export function isMessageTooLong(message: OutgoingMessage) {
  const byteLength = new TextEncoder().encode(getPayload(message)).length

  return (byteLength + ENCRYPTION_OVERHEAD) * 2 > MAX_ENCRYPTED_MESSAGE_LENGTH
}
