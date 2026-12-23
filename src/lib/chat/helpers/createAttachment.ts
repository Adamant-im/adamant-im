import { FileData } from '@/lib/files'
import { EncodedFile } from '@/lib/adamant-api'
import { NormalizedChatMessageTransaction } from '@/lib/chat/helpers/normalizeMessage'
import { TransactionStatus as TS, TransactionStatusType } from '@/lib/constants'
import { attachmentAsset } from '@/lib/adamant-api/asset'
import { createLocalId } from './createLocalId'

type Params = {
  recipientId: string
  senderId: string
  recipientPublicKey: string
  senderPublicKey: string
  files: FileData[]
  nonces?: [string, string]
  ids?: [string, string]
  encodedFiles?: EncodedFile[]
  message?: string
  replyToId?: string
  status?: TransactionStatusType
}

/**
 * Creates the asset of an attachment message shown on this device. It has the same shape that
 * `normalizeMessage` gives to a received message, also when the message is a reply.
 */
export function createLocalAttachmentAsset({
  files,
  message,
  replyToId,
  cids
}: Pick<Params, 'files' | 'message' | 'replyToId'> & { cids?: [string, string][] }) {
  const asset = attachmentAsset(files, message, cids)

  return replyToId ? { ...asset, replyto_id: replyToId } : asset
}

/**
 * Creates a message object with uniq ID.
 */
export function createAttachment({
  recipientId,
  senderId,
  files,
  message,
  replyToId,
  recipientPublicKey,
  senderPublicKey,
  status = TS.PENDING
}: Params) {
  const timestamp = Date.now()
  const id = createLocalId()

  const transaction: NormalizedChatMessageTransaction = {
    id,
    hash: id,
    recipientId,
    senderId,
    recipientPublicKey,
    senderPublicKey,
    message: message || '',
    status,
    timestamp: Date.now(),
    type: 'attachment',
    asset: createLocalAttachmentAsset({ files, message, replyToId }),
    /**
     * When sending a message, we need to store the files locally.
     */
    localFiles: files.map((file) => {
      return {
        file,
        loading: true,
        error: null
      }
    }),
    isReply: !!replyToId,
    confirmations: 0,
    height: 0,
    admTimestamp: Math.floor(timestamp / 1000),
    i18n: false,
    amount: 0
  }

  return transaction
}
