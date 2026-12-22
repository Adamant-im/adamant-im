import { getRealTimestamp } from './utils/getRealTimestamp'
import { isFileAsset } from '@/lib/files/guards'
import { isNumeric } from '@/lib/numericHelpers'
import { TransactionStatus as TS, Transactions, RECEIVED_MAX_FILE_COUNT } from '@/lib/constants'
import { KnownCryptos, UnsupportedCryptos } from './constants'

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)

const asString = (value) => (typeof value === 'string' ? value : '')

const isFileList = (files) => Array.isArray(files) && files.length > 0 && files.every(isFileAsset)

/**
 * Transform message for better integration into Vue components.
 * @param {Object} abstract Message object returned by the server.
 * @returns {Message} See `components/AChat/types.ts`
 */
export function normalizeMessage(abstract) {
  if (!abstract || typeof abstract !== 'object') {
    throw new TypeError('Invalid transaction object')
  }

  // Direct transfers cannot contain rich chat payloads, including replies and reactions.
  if (abstract.type === Transactions.SEND) {
    abstract = { ...abstract, message: '', i18n: false }
  }

  const transaction = {}

  // common properties for all transaction types
  transaction.id = abstract.id
  transaction.senderId = abstract.senderId
  transaction.recipientId = abstract.recipientId
  transaction.admTimestamp = abstract.timestamp
  transaction.timestamp = getRealTimestamp(abstract.timestamp)
  transaction.confirmations = abstract.confirmations
  transaction.status =
    abstract.isSignatureVerified === false
      ? TS.REGISTERED
      : abstract.height || abstract.confirmations > 0
        ? TS.CONFIRMED
        : abstract.status
          ? abstract.status
          : TS.REGISTERED
  if (abstract.isSignatureVerified === false) {
    transaction.isSignatureVerified = false
  }
  transaction.i18n = !!abstract.i18n
  const isUnsignedPreview = abstract.isSignatureVerified === false
  // Unsigned `/api/chatrooms/{address}` previews must never act as ADM payment evidence or show
  // an unverified ADM amount; rich encrypted transfer messages still derive their amount below.
  transaction.amount = isUnsignedPreview ? 0 : abstract.amount ? abstract.amount : 0
  transaction.message = ''
  transaction.height = abstract.height
  transaction.asset = {}

  const msg = abstract.message
  const isObjectMessage = Boolean(msg && typeof msg === 'object' && !Array.isArray(msg))

  if (
    isObjectMessage &&
    typeof msg.reactto_id === 'string' &&
    msg.reactto_id.length > 0 &&
    typeof msg.react_message === 'string'
  ) {
    transaction.asset = msg
    transaction.hash = abstract.id
    transaction.type = 'reaction'
  } else if (isObjectMessage && msg.replyto_id && msg.reply_message) {
    const replyMessage = msg.reply_message
    const isObjectReply = Boolean(
      replyMessage && typeof replyMessage === 'object' && !Array.isArray(replyMessage)
    )

    // AIP-16: Reply message
    if (typeof replyMessage === 'string') {
      // reply with a message
      transaction.asset = msg
      transaction.message = replyMessage || ''
      transaction.hash = abstract.id

      if (abstract.amount > 0 && !isUnsignedPreview) {
        transaction.type = 'ADM'
      } else {
        transaction.type = 'message'
      }
    } else if (isObjectReply && typeof replyMessage.type === 'string' && replyMessage.type) {
      // reply with a crypto transfer
      transaction.asset = msg
      transaction.message = asString(replyMessage.comments)
      transaction.amount = isNumeric(replyMessage.amount) ? +replyMessage.amount : 0
      transaction.status = TS.PENDING
      transaction.hash = asString(replyMessage.hash)

      const cryptoType = replyMessage.type.toLowerCase()
      const knownCrypto = hasOwn(KnownCryptos, cryptoType) ? KnownCryptos[cryptoType] : undefined
      const notSupportedYetCrypto = hasOwn(UnsupportedCryptos, cryptoType)
        ? UnsupportedCryptos[cryptoType]
        : undefined
      if (knownCrypto) {
        transaction.type = knownCrypto
      } else {
        transaction.type = notSupportedYetCrypto || 'UNKNOWN_CRYPTO'
        transaction.status = TS.UNKNOWN
      }
    } else if (isObjectReply && isFileList(replyMessage.files)) {
      transaction.asset = {
        ...replyMessage,
        files: replyMessage.files.slice(0, RECEIVED_MAX_FILE_COUNT),
        replyto_id: msg.replyto_id
      }
      transaction.recipientPublicKey = abstract.recipientPublicKey
      transaction.senderPublicKey = abstract.senderPublicKey
      transaction.message = asString(replyMessage.comment)
      transaction.hash = abstract.id
      transaction.type = 'attachment'
    } else {
      // Unsupported transaction type. May require updating the PWA version.
      transaction.message = 'chats.unsupported_transaction_type'
      transaction.i18n = true
      transaction.hash = abstract.id // adm transaction id (hash)
      transaction.type = 'message'
    }

    transaction.isReply = true
  } else if (isObjectMessage && typeof msg.type === 'string' && msg.type) {
    // cryptos
    transaction.asset = msg
    transaction.message = asString(msg.comments)
    transaction.amount = isNumeric(msg.amount) ? +msg.amount : 0
    transaction.status = TS.PENDING
    transaction.hash = asString(msg.hash)

    const cryptoType = msg.type.toLowerCase()
    const knownCrypto = hasOwn(KnownCryptos, cryptoType) ? KnownCryptos[cryptoType] : undefined
    const notSupportedYetCrypto = hasOwn(UnsupportedCryptos, cryptoType)
      ? UnsupportedCryptos[cryptoType]
      : undefined
    if (knownCrypto) {
      transaction.type = knownCrypto
    } else {
      transaction.type = notSupportedYetCrypto || 'UNKNOWN_CRYPTO'
      transaction.status = TS.UNKNOWN
    }
  } else if (
    typeof msg === 'string' ||
    abstract.type === Transactions.SEND ||
    abstract.amount > 0
  ) {
    // ADM transaction or Message
    // A direct transfer has no on-chain chat comment. Ignore any `message` field supplied by a
    // non-canonical projection instead of presenting it as part of the transfer.
    const text = abstract.type === Transactions.SEND ? '' : asString(msg)
    const isUnverifiedAdmTransfer =
      isUnsignedPreview && (abstract.type === Transactions.SEND || Number(abstract.amount) > 0)

    transaction.hash = abstract.id // adm transaction id (hash)
    transaction.type = abstract.amount > 0 && !isUnsignedPreview ? 'ADM' : 'message'

    if (isUnverifiedAdmTransfer) {
      transaction.isUnverifiedTransfer = true
    }

    if (isUnverifiedAdmTransfer && !text) {
      // Never show an unverified ADM amount from `/api/chatrooms/{address}`, while keeping
      // transfer-only chats readable with a neutral localized placeholder until signed data arrives.
      transaction.message = 'chats.adm_transfer_preview'
      transaction.i18n = true
    } else {
      transaction.message = text
    }
  } else if (isObjectMessage && isFileList(msg.files)) {
    transaction.recipientPublicKey = abstract.recipientPublicKey
    transaction.senderPublicKey = abstract.senderPublicKey
    transaction.asset = {
      ...msg,
      files: msg.files.slice(0, RECEIVED_MAX_FILE_COUNT)
    }
    transaction.hash = abstract.id
    transaction.message = asString(msg.comment)
    transaction.type = 'attachment'
  } else {
    // Unsupported transaction type. May require updating the PWA version.
    transaction.message = 'chats.unsupported_transaction_type'
    transaction.i18n = true
    transaction.hash = abstract.id // adm transaction id (hash)
    transaction.type = 'message'
  }

  if (transaction.type === 'ADM' && Number(abstract.amount) > 0) {
    // A single node's `confirmations` count is advisory. Reserve CONFIRMED for independently
    // corroborated inclusion; keep single-node and unsigned preview transfers provisional (REGISTERED).
    const isCorroborated =
      abstract.isSignatureVerified !== false &&
      abstract.isInclusionCorroborated === true &&
      Number(abstract.confirmations) >= 1
    transaction.status = isCorroborated ? TS.CONFIRMED : TS.REGISTERED
    if (isCorroborated) {
      transaction.isInclusionCorroborated = true
    }
  }

  return transaction
}
