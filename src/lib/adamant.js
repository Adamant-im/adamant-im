'use strict'

import { sha256 } from '@noble/hashes/sha2.js'
import { Buffer } from 'buffer'
import nacl from 'tweetnacl/nacl-fast'
import ed2curve from 'ed2curve'
import { BigNumber } from './bignumber.js'
import ByteBuffer from 'bytebuffer'
import constants from './constants'
import { hexToBytes, bytesToHex } from './hex'
import cache from '@/store/cache'

/**
 * Crypto functions that implements sodium.
 * @memberof module:helpers
 * @requires sodium
 * @namespace
 */
const adamant = {}
const textDecoder = new TextDecoder()
const strictTextDecoder = new TextDecoder('utf-8', { fatal: true })
const textEncoder = new TextEncoder()

// TweetNaCl rejects cross-realm typed arrays. Normalize imported Buffer instances and
// cross-realm Uint8Arrays at the cryptographic boundary without accepting strings or other
// values that Uint8Array.from() would silently coerce.
const toNaclBytes = (value) => {
  if (
    !ArrayBuffer.isView(value) ||
    Object.prototype.toString.call(value) !== '[object Uint8Array]'
  ) {
    throw new TypeError('Expected a Uint8Array at the cryptographic boundary')
  }

  return Uint8Array.from(value)
}

const isHexadecimalString = (value) => {
  if (value.length === 0 || value.length % 2 !== 0) return false

  return Array.from(value).every((character) => {
    const code = character.charCodeAt(0)

    return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102)
  })
}

// Public crypto helpers historically accept both the hex representation used by the API and
// byte arrays used internally. Normalize that documented boundary explicitly: Uint8Array.from()
// would otherwise turn a hex string into zeroes instead of rejecting it.
const normalizeCryptoBytes = (value, label) => {
  if (typeof value === 'string') {
    if (!isHexadecimalString(value)) {
      throw new TypeError(`${label} must be an even-length hexadecimal string or Uint8Array`)
    }

    return toNaclBytes(hexToBytes(value))
  }

  return toNaclBytes(value)
}

const ED25519_PUBLIC_KEY_BYTE_LENGTH = 32

// Low-order Curve25519 u-coordinates (with bit 255 cleared) corresponding to Ed25519
// small-order points (orders 1, 2, 4, and 8), twist low-order u = p - 1, and the
// non-canonical +p encodings p and p + 1. Matches adamant-api-jsclient and the
// small-order rejection in libsodium's crypto_sign_ed25519_pk_to_curve25519 (mixed-order
// points are still accepted because no main-subgroup multiplication is performed).
const LOW_ORDER_CURVE25519_U_COORDINATES = new Set([
  '0000000000000000000000000000000000000000000000000000000000000000', // 0 (identity / order 2)
  '0100000000000000000000000000000000000000000000000000000000000000', // 1 (order 4)
  'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800', // order 8
  '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157', // order 8
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', // p - 1
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', // p
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f' // p + 1
])

// Rejects keys that are not 32 bytes, encode a non-canonical coordinate (y >= 2^255 - 19),
// do not lie on Ed25519, or map to a low-order Curve25519 point (which would yield an
// all-zero X25519 shared secret). Returns null for any such key.
const toBoxPublicKey = (edPublicKey) => {
  if (edPublicKey.length !== ED25519_PUBLIC_KEY_BYTE_LENGTH) return null

  // p = 2^255 - 19 is ed ff .. ff 7f little-endian; the top bit is the x sign, not part of y
  const isNonCanonical =
    (edPublicKey[31] & 0x7f) === 0x7f &&
    edPublicKey.subarray(1, 31).every((byte) => byte === 0xff) &&
    edPublicKey[0] >= 0xed
  if (isNonCanonical) return null

  const dhPublicKey = ed2curve.convertPublicKey(edPublicKey)
  if (!dhPublicKey) return null

  const normalized = Uint8Array.from(dhPublicKey)
  normalized[31] &= 0x7f

  return LOW_ORDER_CURVE25519_U_COORDINATES.has(bytesToHex(normalized)) ? null : dhPublicKey
}

/**
 * Converts provided `time` to Adamant's epoch timestamp
 * @param {number=} time timestamp to convert
 * @returns {number}
 */
adamant.epochTime = function (time) {
  if (!time) {
    time = Date.now()
  }

  return Math.floor((time - constants.EPOCH) / 1000)
}

/**
 * Converts ADM epoch timestamp to a Unix timestamp
 * @param {number} epochTime timestamp to convert
 * @returns {number}
 */
adamant.toTimestamp = function (epochTime) {
  return epochTime * 1000 + constants.EPOCH
}

/**
 * Replaced by uri.js
 * Parses URI, return false on fails or object with fields if valid
 * @param uri
 * @returns {*}
 */
/*
adamant.parseURIasAIP = function (uri) {
  const r = /^adm:(U[0-9]{17,22})(?:\?(.*))?$/
  const match = r.exec(uri)
  if (!match) {
    return false
  }
  const parsed = { url: uri }
  if (match[2]) {
    const queries = match[2].split('&')
    for (let i = 0; i < queries.length; i++) {
      const query = queries[i].split('=')
      if (query.length === 2) {
        parsed[query[0]] = decodeURIComponent(query[1].replace(/\+/g, '%20'))
      }
    }
  }
  parsed.address = match[1]
  return parsed
}
*/

/**
 * Creates a hash based on a passphrase.
 * bip39.mnemonicToSeedSync is time consuming, so we use cached value, if possible
 * @param {string} passphrase
 * @return {string} hash
 */
adamant.createPassphraseHash = function (passphrase) {
  return Buffer.from(sha256(toNaclBytes(cache.mnemonicToSeedSync(passphrase))))
}

/**
 * Creates a keypair based on a hash.
 * @implements {sodium}
 * @param {hash} hash
 * @return {Object} publicKey, privateKey
 */
adamant.makeKeypair = function (hash) {
  const keypair = nacl.sign.keyPair.fromSeed(toNaclBytes(hash))

  return {
    publicKey: Buffer.from(keypair.publicKey),
    privateKey: Buffer.from(keypair.secretKey)
  }
}

/**
 * Calculates tx id
 * @param {object} transaction
 * @returns {string}
 */
adamant.getTransactionId = function (transaction) {
  if (!transaction.signature) {
    throw new Error('Transaction Signature is required')
  }

  const hash = adamant.getHash(transaction, false, false)

  const temp = Buffer.alloc(8)
  for (let i = 0; i < 8; i++) {
    temp[i] = hash[7 - i]
  }

  return BigNumber.fromBuffer(temp).toString()
}

/**
 * Calculates ADM address based on the public key specified
 * @param {any} publicKey public key to derive ADM address from
 * @returns {string}
 */
adamant.getAddressFromPublicKey = function (publicKey) {
  const publicKeyHash = sha256(normalizeCryptoBytes(publicKey, 'Public key'))
  const temp = Buffer.alloc(8)

  for (let i = 0; i < 8; i++) {
    temp[i] = publicKeyHash[7 - i]
  }

  return 'U' + BigNumber.fromBuffer(temp).toString()
}

/**
 * Creates hash based on transaction bytes.
 * @implements {getBytes}
 * @implements {sha256}
 * @param {transaction} trs
 * @return {hash} sha256 crypto hash
 */
const MAX_UINT64 = 18446744073709551615n
const MAX_INT32 = 0x7fffffff
const CANONICAL_UNSIGNED_INT_PATTERN = /^(0|[1-9][0-9]*)$/
const CANONICAL_ADM_ADDRESS_PATTERN = /^[Uu][1-9][0-9]*$/
const ED25519_ORDER_L = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn

function assertCanonicalInt32(value, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_INT32) {
    throw new RangeError(`Invalid ${label}: ${value}`)
  }

  return value
}

function parseCanonicalUint64Amount(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Invalid ADM amount: ${value}`)
    }
    return BigInt(value)
  }

  if (typeof value === 'string' && CANONICAL_UNSIGNED_INT_PATTERN.test(value)) {
    const parsed = BigInt(value)
    if (parsed <= MAX_UINT64) {
      return parsed
    }
  }

  throw new RangeError(`Invalid ADM amount: ${value}`)
}

function hasCanonicalEd25519Scalar(signatureBytes) {
  if (signatureBytes.length !== 64) return false

  let scalar = 0n
  for (let i = 63; i >= 32; i--) {
    scalar = (scalar << 8n) | BigInt(signatureBytes[i])
  }

  return scalar < ED25519_ORDER_L
}

adamant.getHash = function (trs, skipSignature = false, skipSecondSignature = true) {
  return Buffer.from(sha256(toNaclBytes(this.getBytes(trs, skipSignature, skipSecondSignature))))
}

/**
 * Calls `getBytes` based on trs type (see privateTypes)
 * @see privateTypes
 * @implements {ByteBuffer}
 * @param {transaction} trs
 * @param {boolean} skipSignature
 * @param {boolean} skipSecondSignature
 * @return {!Array} Contents as an ArrayBuffer.
 * @throws {error} If buffer fails.
 */

adamant.getBytes = function (transaction, skipSignature = false, skipSecondSignature = true) {
  let assetSize = 0
  let assetBytes = null

  switch (transaction.type) {
    case constants.Transactions.SEND:
      break
    case constants.Transactions.SIGNATURE:
      assetBytes = this.signatureGetBytes(transaction)
      assetSize = assetBytes.length
      break
    case constants.Transactions.CHAT_MESSAGE:
      assetBytes = this.chatGetBytes(transaction)
      assetSize = assetBytes.length
      break
    case constants.Transactions.STATE:
      assetBytes = this.stateGetBytes(transaction)
      assetSize = assetBytes.length
      break
    case constants.Transactions.DELEGATE:
      assetBytes = this.delegateGetBytes(transaction)
      assetSize = assetBytes.length
      break
    case constants.Transactions.VOTE:
      assetBytes = this.voteGetBytes(transaction)
      assetSize = assetBytes.length
      break
    default:
      // Falling through here used to produce bytes with an empty asset, so an unknown
      // transaction type would be signed over an incomplete representation of itself.
      throw new Error(`Unsupported transaction type: ${transaction.type}`)
  }

  const timestamp = assertCanonicalInt32(transaction.timestamp, 'transaction timestamp')
  const amount = parseCanonicalUint64Amount(transaction.amount)

  const bb = new ByteBuffer(1 + 4 + 32 + 8 + 8 + 64 + 64 + assetSize, true)

  bb.writeByte(transaction.type)
  bb.writeInt(timestamp)

  const senderPublicKeyBuffer = Buffer.from(transaction.senderPublicKey, 'hex')
  for (let i = 0; i < senderPublicKeyBuffer.length; i++) {
    bb.writeByte(senderPublicKeyBuffer[i])
  }

  if (transaction.requesterPublicKey) {
    const requesterPublicKey = Buffer.from(transaction.requesterPublicKey, 'hex')

    for (let i = 0; i < requesterPublicKey.length; i++) {
      bb.writeByte(requesterPublicKey[i])
    }
  }

  if (transaction.recipientId) {
    const recipientId = String(transaction.recipientId)
    if (!CANONICAL_ADM_ADDRESS_PATTERN.test(recipientId)) {
      throw new Error(`Invalid ADM recipientId: ${transaction.recipientId}`)
    }

    const recipient = recipientId.slice(1)
    if (BigInt(recipient) > MAX_UINT64) {
      throw new Error(`Invalid ADM recipientId: ${transaction.recipientId}`)
    }

    const recipientBytes = new BigNumber(recipient).toBuffer({ size: 8 })

    for (let i = 0; i < 8; i++) {
      bb.writeByte(recipientBytes[i] || 0)
    }
  } else {
    for (let i = 0; i < 8; i++) {
      bb.writeByte(0)
    }
  }

  for (let i = 0; i < 8; i++) {
    bb.writeByte(Number((amount >> BigInt(i * 8)) & 0xffn))
  }

  if (assetSize > 0) {
    for (let i = 0; i < assetSize; i++) {
      bb.writeByte(assetBytes[i])
    }
  }

  if (!skipSignature && transaction.signature) {
    const signatureBuffer = Buffer.from(transaction.signature, 'hex')
    for (let i = 0; i < signatureBuffer.length; i++) {
      bb.writeByte(signatureBuffer[i])
    }
  }

  if (!skipSecondSignature && transaction.signSignature) {
    if (
      typeof transaction.signSignature !== 'string' ||
      !/^[0-9a-fA-F]{128}$/.test(transaction.signSignature)
    ) {
      throw new Error('Invalid ADM transaction second signature')
    }
    const signSignatureBuffer = Buffer.from(transaction.signSignature, 'hex')
    for (let i = 0; i < signSignatureBuffer.length; i++) {
      bb.writeByte(signSignatureBuffer[i])
    }
  }

  bb.flip()
  const arrayBuffer = new Uint8Array(bb.toArrayBuffer())
  const buffer = []

  for (let i = 0; i < arrayBuffer.length; i++) {
    buffer[i] = arrayBuffer[i]
  }

  return Buffer.from(buffer)
}

adamant.transactionSign = function (trs, keypair) {
  const hash = this.getHash(trs, true, true)
  return this.sign(hash, keypair).toString('hex')
}

/**
 * Verifies a signed ADM transaction offline: sender public key <-> senderId binding,
 * Ed25519 signature over unsigned transaction bytes, optional second signature verification
 * against an explicitly provided trusted `secondPublicKey`, and recomputed transaction ID.
 *
 * Transactions with an unverifiable `signSignature` or unsupported `requesterPublicKey` are
 * rejected: the primary signature does not cover `signSignature`, while `getTransactionId()`
 * hashes it, so accepting an unverified `signSignature` would allow a node to mint forged IDs
 * from any genuine signed transaction.
 * @param {object} transaction
 * @param {{ secondPublicKey?: string | Uint8Array }} [options]
 * @returns {boolean}
 */
adamant.verifyTransaction = function (transaction, options = {}) {
  if (!transaction || typeof transaction !== 'object') return false
  if (typeof transaction.signature !== 'string' || transaction.signature.length !== 128) {
    return false
  }
  if (
    typeof transaction.senderPublicKey !== 'string' ||
    transaction.senderPublicKey.length !== 64
  ) {
    return false
  }
  if (
    transaction.requesterPublicKey !== undefined &&
    transaction.requesterPublicKey !== null &&
    transaction.requesterPublicKey !== ''
  ) {
    return false
  }
  if (transaction.id === undefined || transaction.id === null || String(transaction.id) === '') {
    return false
  }

  try {
    if (typeof transaction.senderId !== 'string' || transaction.senderId.length === 0) {
      return false
    }

    const derivedSenderId = this.getAddressFromPublicKey(transaction.senderPublicKey)
    if (derivedSenderId.toUpperCase() !== transaction.senderId.toUpperCase()) {
      return false
    }

    if (
      transaction.recipientId !== undefined &&
      transaction.recipientId !== null &&
      transaction.recipientId !== ''
    ) {
      if (
        typeof transaction.recipientId !== 'string' ||
        !CANONICAL_ADM_ADDRESS_PATTERN.test(transaction.recipientId)
      ) {
        return false
      }
    }

    const unsignedHash = this.getHash(transaction, true, true)
    const isValidSignature = this.verify(
      unsignedHash,
      normalizeCryptoBytes(transaction.signature, 'Signature'),
      normalizeCryptoBytes(transaction.senderPublicKey, 'Sender public key')
    )

    if (!isValidSignature) return false

    if (
      transaction.signSignature !== undefined &&
      transaction.signSignature !== null &&
      transaction.signSignature !== ''
    ) {
      if (
        typeof transaction.signSignature !== 'string' ||
        !/^[0-9a-fA-F]{128}$/.test(transaction.signSignature) ||
        !options?.secondPublicKey
      ) {
        return false
      }

      const secondPublicKeyBytes = normalizeCryptoBytes(
        options.secondPublicKey,
        'Second public key'
      )
      if (secondPublicKeyBytes.length !== ED25519_PUBLIC_KEY_BYTE_LENGTH) {
        return false
      }

      // Per ADAMANT node (`logic/transaction.js#verifySecondSignature`), `signSignature`
      // signs the transaction bytes with `signature` included and `signSignature` excluded.
      const secondSignatureHash = this.getHash(transaction, false, true)
      const isValidSecondSignature = this.verify(
        secondSignatureHash,
        normalizeCryptoBytes(transaction.signSignature, 'Second signature'),
        secondPublicKeyBytes
      )

      if (!isValidSecondSignature) return false
    }

    return this.getTransactionId(transaction) === String(transaction.id)
  } catch {
    return false
  }
}
adamant.signatureGetBytes = function (trs) {
  const publicKey = trs?.asset?.signature?.publicKey
  if (typeof publicKey !== 'string' || !/^[0-9a-fA-F]{64}$/.test(publicKey)) {
    throw new Error('Invalid ADM signature registration asset')
  }

  return Buffer.from(publicKey, 'hex')
}

adamant.chatGetBytes = function (trs) {
  let buf

  buf = Buffer.from([])
  const messageBuf = Buffer.from(trs.asset.chat.message, 'hex')
  buf = Buffer.concat([buf, messageBuf])

  if (trs.asset.chat.own_message) {
    const ownMessageBuf = Buffer.from(trs.asset.chat.own_message, 'hex')
    buf = Buffer.concat([buf, ownMessageBuf])
  }
  const chatType = assertCanonicalInt32(trs.asset.chat.type, 'chat type')
  const bb = new ByteBuffer(4 + 4, true)
  bb.writeInt(chatType)
  bb.flip()
  buf = Buffer.concat([buf, Buffer.from(bb.toBuffer())])

  return buf
}

adamant.delegateGetBytes = function (trs) {
  if (!trs.asset.delegate.username) {
    return null
  }
  let buf

  buf = Buffer.from(trs.asset.delegate.username, 'utf8')

  return buf
}

adamant.voteGetBytes = function (trs) {
  if (!trs.asset.votes || trs.asset.votes.length === 0) {
    return null
  }
  let buf

  buf = Buffer.from([])
  for (const i in trs.asset.votes) {
    buf = Buffer.concat([buf, Buffer.from(trs.asset.votes[i], 'utf8')])
  }
  return buf
}

adamant.stateGetBytes = function (trs) {
  if (!trs.asset.state.value) {
    return null
  }
  let buf

  buf = Buffer.from([])
  const stateBuf = Buffer.from(trs.asset.state.value)
  buf = Buffer.concat([buf, stateBuf])

  if (trs.asset.state.key) {
    const keyBuf = Buffer.from(trs.asset.state.key)
    buf = Buffer.concat([buf, keyBuf])
  }

  const stateType = assertCanonicalInt32(trs.asset.state.type, 'state type')
  const bb = new ByteBuffer(4 + 4, true)
  bb.writeInt(stateType)
  bb.flip()

  buf = Buffer.concat([buf, Buffer.from(bb.toBuffer())])

  return buf
}

/**
 * Creates a signature based on a hash and a keypair.
 * @implements {sodium}
 * @param {hash} hash
 * @param {keypair} keypair
 * @return {signature} signature
 */
adamant.sign = function (hash, keypair) {
  return Buffer.from(
    nacl.sign.detached(toNaclBytes(hash), toNaclBytes(Buffer.from(keypair.privateKey, 'hex')))
  )
}

/**
 * Verifies a signature based on a hash and a publicKey.
 * @implements {sodium}
 * @param {hash} hash
 * @param {keypair} keypair
 * @return {Boolean} true id verified
 */
adamant.verify = function (hash, signatureBuffer, publicKeyBuffer) {
  const sigBytes = toNaclBytes(signatureBuffer)
  if (!hasCanonicalEd25519Scalar(sigBytes)) {
    return false
  }

  return nacl.sign.detached.verify(toNaclBytes(hash), sigBytes, toNaclBytes(publicKeyBuffer))
}

/**
 * Encodes a text message for sending to ADM
 * @param {string|Uint8Array} msg message to encode
 * @param {string|Uint8Array} recipientPublicKey recipient's public key
 * @param {string|Uint8Array} privateKey our private key
 * @returns {{message: string, nonce: string}}
 */
adamant.encodeMessage = function (msg, recipientPublicKey, privateKey) {
  const nonce = nacl.randomBytes(24)

  const plainText = typeof msg === 'string' ? textEncoder.encode(msg) : toNaclBytes(msg)
  const DHPublicKey = toBoxPublicKey(
    normalizeCryptoBytes(recipientPublicKey, 'Recipient public key')
  )

  if (!DHPublicKey) {
    throw new Error('Recipient public key is not a valid public key for encryption')
  }

  const DHSecretKey = ed2curve.convertSecretKey(normalizeCryptoBytes(privateKey, 'Private key'))

  const encrypted = nacl.box(
    toNaclBytes(plainText),
    toNaclBytes(nonce),
    toNaclBytes(DHPublicKey),
    toNaclBytes(DHSecretKey)
  )

  return {
    message: bytesToHex(encrypted),
    nonce: bytesToHex(nonce)
  }
}

/**
 * Decodes the incoming message
 * @param {string|Uint8Array} msg encoded message
 * @param {string|Uint8Array} senderPublicKey sender public key
 * @param {string|Uint8Array} privateKey our private key
 * @param {string|Uint8Array} nonce nonce
 * @param {{ nullOnFailure?: boolean }} [options]
 * @returns {string|null}
 */
adamant.decodeMessage = function (
  msg,
  senderPublicKey,
  privateKey,
  nonce,
  { nullOnFailure = false } = {}
) {
  const failureValue = nullOnFailure ? null : ''
  const DHPublicKey = toBoxPublicKey(normalizeCryptoBytes(senderPublicKey, 'Sender public key'))

  if (!DHPublicKey) return failureValue

  const DHSecretKey = ed2curve.convertSecretKey(normalizeCryptoBytes(privateKey, 'Private key'))

  const decrypted = nacl.box.open(
    normalizeCryptoBytes(msg, 'Encrypted message'),
    normalizeCryptoBytes(nonce, 'Nonce'),
    toNaclBytes(DHPublicKey),
    toNaclBytes(DHSecretKey)
  )

  return decrypted !== null ? textDecoder.decode(decrypted) : failureValue
}

/**
 * Decodes the incoming message, returning `null` on authentication failure instead of `''`
 * so callers can distinguish failed authentication from a valid empty comment.
 * @param {string|Uint8Array} msg encoded message
 * @param {string|Uint8Array} senderPublicKey sender public key
 * @param {string|Uint8Array} privateKey our private key
 * @param {string|Uint8Array} nonce nonce
 * @returns {string|null}
 */
adamant.decodeMessageStrict = function (msg, senderPublicKey, privateKey, nonce) {
  return this.decodeMessage(msg, senderPublicKey, privateKey, nonce, { nullOnFailure: true })
}

/**
 * Encodes a secret value (available for the owner only)
 * @param {string} value value to encode
 * @param {Uint8Array} privateKey private key
 * @returns {{message: string, nonce: string}} encoded value and nonce (both as HEX-strings)
 */
adamant.encodeValue = function (value, privateKey) {
  // The padding hides the length of the payload, so it has to come from a CSPRNG.
  const randomString = () => {
    const lengthBuffer = new Uint8Array(1)
    globalThis.crypto.getRandomValues(lengthBuffer)

    const length = (lengthBuffer[0] % 10) + 1
    const charactersBuffer = new Uint8Array(length)
    globalThis.crypto.getRandomValues(charactersBuffer)

    return (
      Array.from(charactersBuffer)
        // 97 is the ASCII code of 'a', 26 is the number of letters in the English alphabet
        .map((byte) => String.fromCharCode(97 + (byte % 26)))
        .join('')
    )
  }

  const nonce = nacl.randomBytes(24)

  // for some reason calling `JSON.stringify` directly breaks the module compilation.
  const padded = randomString() + JSON.stringify({ payload: value }) + randomString()

  const plainText = textEncoder.encode(padded)
  const secretKey = ed2curve.convertSecretKey(sha256(toNaclBytes(privateKey)))

  const encrypted = nacl.secretbox(
    toNaclBytes(plainText),
    toNaclBytes(nonce),
    toNaclBytes(secretKey)
  )

  return {
    message: bytesToHex(encrypted),
    nonce: bytesToHex(nonce)
  }
}

/**
 * Decodes a secret value
 * @param {string|Uint8Array} source source to decrypt
 * @param {Uint8Array} privateKey private key
 * @param {string|Uint8Array} nonce nonce
 * @returns {string} decoded value
 */
adamant.decodeValue = function (source, privateKey, nonce) {
  const secretKey = ed2curve.convertSecretKey(sha256(toNaclBytes(privateKey)))
  const decrypted = nacl.secretbox.open(
    normalizeCryptoBytes(source, 'Encrypted value'),
    normalizeCryptoBytes(nonce, 'Nonce'),
    toNaclBytes(secretKey)
  )

  const strValue = decrypted ? strictTextDecoder.decode(decrypted) : ''
  if (!strValue) return null

  const from = strValue.indexOf('{')
  const to = strValue.lastIndexOf('}')

  if (from < 0 || to < 0) {
    throw new Error('Could not determine JSON boundaries in the encoded value')
  }

  let json
  try {
    json = JSON.parse(strValue.substr(from, to - from + 1))
  } catch {
    // Re-throw without raw JSON.parse error message, which may echo decrypted KVS content.
    throw new SyntaxError('Invalid encoded value JSON')
  }
  return json.payload
}

/**
 * Encodes a secret binary (available for the owner only)
 * @param {Uint8Array} source value to encode
 * @param {string|Uint8Array} recipientPublicKey recipient's public key
 * @param {string|Uint8Array} privateKey private key
 * @returns {{binary: Uint8Array, nonce: string}} encoded binary and hex-encoded nonce
 */
adamant.encodeBinary = function (source, recipientPublicKey, privateKey) {
  const nonce = nacl.randomBytes(24)

  const DHPublicKey = toBoxPublicKey(
    normalizeCryptoBytes(recipientPublicKey, 'Recipient public key')
  )

  if (!DHPublicKey) {
    throw new Error('Recipient public key is not a valid public key for encryption')
  }

  const DHSecretKey = ed2curve.convertSecretKey(normalizeCryptoBytes(privateKey, 'Private key'))

  const encrypted = nacl.box(
    toNaclBytes(source),
    toNaclBytes(nonce),
    toNaclBytes(DHPublicKey),
    toNaclBytes(DHSecretKey)
  )

  return {
    binary: encrypted,
    nonce: bytesToHex(nonce)
  }
}

/**
 * Decodes a secret binary
 * @param {Uint8Array} source source to decrypt
 * @param {string|Uint8Array} senderPublicKey sender's public key
 * @param {Uint8Array|Buffer} privateKey private key
 * @param {string|Uint8Array} nonce nonce
 * @returns {string} decoded value
 */
adamant.decodeBinary = function (source, senderPublicKey, privateKey, nonce) {
  const DHPublicKey = toBoxPublicKey(normalizeCryptoBytes(senderPublicKey, 'Sender public key'))

  if (!DHPublicKey) return null

  const DHSecretKey = ed2curve.convertSecretKey(toNaclBytes(privateKey))

  return nacl.box.open(
    toNaclBytes(source),
    normalizeCryptoBytes(nonce, 'Nonce'),
    toNaclBytes(DHPublicKey),
    toNaclBytes(DHSecretKey)
  )
}

/**
 * Converts ADM amount to its internal representation
 * @param {number|string} admAmount amount to convert
 * @returns {number}
 */
adamant.prepareAmount = function (admAmount) {
  const amount = new BigNumber(admAmount)
  if (!amount.isFinite() || amount.isNegative()) {
    throw new RangeError(`Invalid ADM amount: ${admAmount}`)
  }

  const raw = amount.times(100000000).integerValue(BigNumber.ROUND_HALF_UP)
  const numeric = Number(raw.toFixed(0))
  if (!Number.isSafeInteger(numeric)) {
    throw new RangeError(`ADM amount exceeds safe integer range: ${admAmount}`)
  }

  return numeric
}

adamant.toAdm = function (rawAmount) {
  return Number(rawAmount) / 100000000
}

export default adamant
