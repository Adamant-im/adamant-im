import ed2curve from 'ed2curve'
import nacl from 'tweetnacl/nacl-fast'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'

import { bytesToHex, hexToBytes } from '@/lib/hex'
import store from '@/store'
import { Buffer } from 'buffer'
import { derivePasswordHash } from './passwordKdf'

const NONCE_LENGTH = 24
const textDecoder = new TextDecoder('utf-8', { fatal: true })
const textEncoder = new TextEncoder()

function getPasswordHash(password) {
  if (password && typeof password === 'object' && password.hash) {
    return password.hash
  }

  return password
}

function getSecretKey(passwordOverride) {
  const passwordHash = getPasswordHash(
    passwordOverride !== undefined ? passwordOverride : store.state.password
  )

  if (typeof passwordHash !== 'string' || !/^[0-9a-f]{64}$/.test(passwordHash)) {
    throw new Error('Invalid password hash')
  }

  const secretKey = ed2curve.convertSecretKey(hexToBytes(passwordHash))

  if (!secretKey) {
    throw new Error('Failed to derive the IDB encryption key')
  }

  return secretKey
}

/**
 * Derives a deterministic, keyed storage identifier for IndexedDB object store keys.
 * Allows `put()` to overwrite existing records in place without exposing plaintext IDs.
 * @param {string} namespace
 * @param {string} key
 * @param {string} [passwordOverride]
 * @returns {string}
 */
export function deriveStorageKey(namespace, key, passwordOverride) {
  const secretKey = getSecretKey(passwordOverride)
  return bytesToHex(hmac(sha256, secretKey, textEncoder.encode(`${namespace}:${String(key)}`)))
}

/**
 * Stored layout is `nonce || ciphertext`.
 *
 * There is deliberately no support for the previous layout, which shared one nonce across
 * every record. Records written before this change simply fail to decrypt, the database is
 * cleared, and the user signs in with the passphrase once — only cached blockchain data is
 * lost. A compatibility path would be more code than the data is worth at this point.
 * @param {string|number|Object} data
 * @param {string} [passwordOverride]
 * @returns {Buffer}
 */
export function encrypt(data, passwordOverride) {
  const stringified = JSON.stringify(data)
  const secretKey = getSecretKey(passwordOverride)

  // A fresh nonce per record. One shared nonce means every record is encrypted with the same
  // keystream, so XOR of any two of them cancels the keystream out, and the known JSON
  // structure of the plaintext is enough to recover both. It also voids Poly1305
  // authentication, which makes stored records forgeable.
  const nonce = nacl.randomBytes(NONCE_LENGTH)
  const box = nacl.secretbox(Buffer.from(stringified), nonce, secretKey)

  return Buffer.concat([Buffer.from(nonce), Buffer.from(box)])
}

/**
 * @param {Buffer|Uint8Array} encryptedData
 * @param {string} [passwordOverride]
 * @returns {string|number|Object}
 */
export function decrypt(encryptedData, passwordOverride) {
  const secretKey = getSecretKey(passwordOverride)
  const bytes = encryptedData instanceof Uint8Array ? encryptedData : new Uint8Array(encryptedData)

  const nonce = bytes.subarray(0, NONCE_LENGTH)
  const box = bytes.subarray(NONCE_LENGTH)
  const decrypted = bytes.length > NONCE_LENGTH ? nacl.secretbox.open(box, nonce, secretKey) : null

  if (decrypted === null) {
    throw new Error('Failed to decrypt IDB record: wrong password, old format, or corrupted data')
  }

  return JSON.parse(textDecoder.decode(decrypted))
}

export function encryptPassword(password, descriptor) {
  return derivePasswordHash(password, descriptor)
}
