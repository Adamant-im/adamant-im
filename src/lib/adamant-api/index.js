import Queue from 'promise-queue'
import { Base64 } from 'js-base64'

import constants, { Transactions, Delegates, MessageType } from '@/lib/constants'
import utils from '@/lib/adamant'
import client from '@/lib/nodes/adm'
import { encryptPassword } from '@/lib/idb/crypto'
import { loadPasswordKdfDescriptor } from '@/lib/idb/passwordKdf'
import { applyPersistedState, readPersistedState } from '@/lib/idb/state'
import {
  isAllNodesDisabledError,
  isAllNodesOfflineError,
  isNodeOfflineError
} from '@/lib/nodes/utils/errors'
import { createSessionGuard, SessionChangedError } from '@/lib/accountSession'
import { i18n } from '@/i18n'
import store from '@/store'
import { isStringEqualCI } from '@/lib/textHelpers'
import { parseCryptoAddressesKVStxs } from '@/lib/store-crypto-address'
import { DEFAULT_TIME_DELTA } from '@/lib/nodes/constants.js'
import { getConnectionAwareTimeout } from '@/lib/network/connection'
import { logger } from '@/utils/devTools/logger'
import { isChatTransactionVisible } from '@/lib/chat/helpers/isChatTransactionVisible'
import { walkOffsetPages } from '@/lib/walkOffsetPages'

Queue.configure(Promise)

/** Promises queue to execute them sequentially */
const queue = new Queue(1, Infinity)

/** @type {{privateKey: Buffer, publicKey: Buffer}} */
let myKeypair = {}
let myAddress = null

/** Lists cryptos for which addresses are currently being stored to the KVS */
const pendingAddresses = {}
export const TX_CHUNK_SIZE = 25

/**
 * Creates a new transaction with the common fields pre-filled
 * @param {number} type transaction type
 * @returns {{type: number, senderId: string, senderPublicKey: string, timestamp: number}}
 */
function newTransaction(type) {
  return {
    type,
    amount: 0,
    senderId: myAddress,
    senderPublicKey: myKeypair.publicKey.toString('hex')
  }
}

/**
 * Sets transaction timestamp and signature and returns it.
 * @param {object} transaction ADM transaction
 * @param {number} timeDelta server endpoint time delta
 * @returns {object}
 */
function signTransaction(transaction, timeDelta) {
  if (transaction.signature) {
    delete transaction.signature
  }

  const epochTime = ((Date.now() - constants.EPOCH) / 1000).toFixed(3)

  transaction.timestamp = Math.floor(epochTime - timeDelta)
  transaction.signature = utils.transactionSign(transaction, myKeypair)

  return transaction
}

const MAX_CHATROOM_RECURSIVE_PAGES = 20
const MAX_HEIGHT_WATERMARK_SLACK = 1000
const WATERMARK_CORROBORATION_BUDGET_MS = 4_000
const ED25519_PUBLIC_KEY_HEX_PATTERN = /^[0-9a-fA-F]{64}$/

const ALLOWED_CHAT_TX_TYPES = new Set([Transactions.SEND, Transactions.CHAT_MESSAGE])
const verifiedSecondPublicKeys = new Map()
const pendingSecondPublicKeyLookups = new Map()

/** The signed registration of a second key could not be fetched, so nothing is known about the signature */
class SecondPublicKeyUnavailableError extends Error {
  constructor() {
    super('The second public key is unavailable')
    this.name = 'SecondPublicKeyUnavailableError'
  }
}

function hasSecondSignature(transaction) {
  return typeof transaction?.signSignature === 'string' && transaction.signSignature.length > 0
}

/**
 * Resolves a sender's on-chain second public key by verifying their signed type-1 (`SIGNATURE`)
 * registration transaction locally. Never trusts an unsigned `/api/accounts` projection.
 * @param {string} senderId
 * @param {string} senderPublicKey
 * @returns {Promise<string | null>} `null` if the sender has no valid registration
 * @throws {SecondPublicKeyUnavailableError} if the registration could not be fetched
 */
async function resolveVerifiedSecondPublicKey(senderId, senderPublicKey) {
  if (
    typeof senderId !== 'string' ||
    !senderId ||
    typeof senderPublicKey !== 'string' ||
    !ED25519_PUBLIC_KEY_HEX_PATTERN.test(senderPublicKey) ||
    !isPublicKeyBoundToAddress(senderId, senderPublicKey)
  ) {
    return null
  }

  const cacheKey = senderId.toUpperCase()
  if (verifiedSecondPublicKeys.has(cacheKey)) {
    return verifiedSecondPublicKeys.get(cacheKey)
  }

  if (pendingSecondPublicKeyLookups.has(cacheKey)) {
    return pendingSecondPublicKeyLookups.get(cacheKey)
  }

  let lookupPromise
  lookupPromise = (async () => {
    try {
      const response = await client.get('/api/transactions', {
        senderId,
        'and:type': Transactions.SIGNATURE,
        orderBy: 'timestamp:asc',
        limit: 5,
        returnAsset: 1
      })

      const registrations = getResponseList(response, 'transactions')
      for (const registration of registrations) {
        if (
          !registration ||
          Number(registration.type) !== Transactions.SIGNATURE ||
          hasSecondSignature(registration) ||
          !isStringEqualCI(registration.senderId, senderId) ||
          !isStringEqualCI(registration.senderPublicKey, senderPublicKey)
        ) {
          continue
        }

        const candidateKey = registration.asset?.signature?.publicKey
        if (
          typeof candidateKey !== 'string' ||
          !ED25519_PUBLIC_KEY_HEX_PATTERN.test(candidateKey)
        ) {
          continue
        }

        if (!utils.verifyTransaction(registration)) {
          continue
        }

        if (pendingSecondPublicKeyLookups.get(cacheKey) === lookupPromise) {
          verifiedSecondPublicKeys.set(cacheKey, candidateKey)
        }
        return candidateKey
      }

      return null
    } catch {
      throw new SecondPublicKeyUnavailableError()
    } finally {
      if (pendingSecondPublicKeyLookups.get(cacheKey) === lookupPromise) {
        pendingSecondPublicKeyLookups.delete(cacheKey)
      }
    }
  })()

  pendingSecondPublicKeyLookups.set(cacheKey, lookupPromise)
  return lookupPromise
}

/**
 * Returns the rows of a list response.
 *
 * A node can answer HTTP 200 with `{ success: false, error }`. It must not look like an empty
 * page, because an empty page means the end of the history.
 * @param {{success?: boolean}} response
 * @param {'transactions' | 'messages' | 'chats'} field
 * @returns {object[]}
 */
function getResponseList(response, field) {
  if (response?.success === false || !Array.isArray(response?.[field])) {
    throw new Error(`The node has not returned a list of ${field}`)
  }

  return response[field]
}

/** Position of an authentic transaction in a list, see `walkOffsetPages()` */
function getOffsetRow(transaction) {
  return {
    id: String(transaction.id),
    timestamp: Number(transaction.timestamp) || 0,
    height: sanitizeBoundedHeight(transaction.height)
  }
}

function sanitizeBoundedHeight(rawHeight) {
  const height = Number(rawHeight)
  if (!Number.isSafeInteger(height) || height <= 0) return null

  const syncedHeight = typeof client.getSyncedHeight === 'function' ? client.getSyncedHeight() : 0
  if (syncedHeight > 0 && height > syncedHeight + MAX_HEIGHT_WATERMARK_SLACK) {
    return null
  }

  return height
}

export function isTransactionParticipant(transaction, address) {
  if (!transaction || !address) return false

  return (
    isStringEqualCI(transaction.senderId, address) ||
    isStringEqualCI(transaction.recipientId, address)
  )
}

export function isTransactionBetweenPair(transaction, address1, address2) {
  if (!transaction || !address1 || !address2) return false

  return (
    (isStringEqualCI(transaction.senderId, address1) &&
      isStringEqualCI(transaction.recipientId, address2)) ||
    (isStringEqualCI(transaction.senderId, address2) &&
      isStringEqualCI(transaction.recipientId, address1))
  )
}

/**
 * Confirms the height of a chat transaction with independent nodes.
 *
 * Height is not covered by the ADM signature, so the polling height never advances from a single
 * node's claim. The check has a time limit of its own and never rejects.
 * @param {{id: string, height: number}} transaction
 * @returns {Promise<number>} confirmed height, or `0` if it could not be confirmed
 */
export async function confirmChatHeight(transaction) {
  if (!transaction?.id) return 0

  const boundedHeight = sanitizeBoundedHeight(transaction.height)
  if (boundedHeight === null) return 0

  if (typeof client.getTransactionWithCorroboration !== 'function') {
    return boundedHeight
  }

  const isRequestedTransaction = (tx) => {
    if (String(tx?.id) !== String(transaction.id)) return false
    if (!hasSecondSignature(tx)) return isTransactionSignatureValid(tx)
    return verifyTransactionSignature(tx)
  }

  try {
    const { transaction: corroborated, isInclusionCorroborated } =
      await client.getTransactionWithCorroboration(String(transaction.id), isRequestedTransaction, {
        timeoutMs: getConnectionAwareTimeout(WATERMARK_CORROBORATION_BUDGET_MS),
        returnOnTimeout: true
      })

    if (!isInclusionCorroborated || !corroborated) {
      return 0
    }

    return sanitizeBoundedHeight(corroborated.height) ?? 0
  } catch {
    return 0
  }
}

/**
 * Clears and zeroes in-memory account key material so nothing can sign or decrypt after logout
 * or a failed login attempt.
 */
export function lock() {
  if (myKeypair?.privateKey && ArrayBuffer.isView(myKeypair.privateKey)) {
    new Uint8Array(
      myKeypair.privateKey.buffer,
      myKeypair.privateKey.byteOffset,
      myKeypair.privateKey.byteLength
    ).fill(0)
  }

  if (myKeypair?.publicKey && ArrayBuffer.isView(myKeypair.publicKey)) {
    new Uint8Array(
      myKeypair.publicKey.buffer,
      myKeypair.publicKey.byteOffset,
      myKeypair.publicKey.byteLength
    ).fill(0)
  }

  myKeypair = {}
  myAddress = null

  Object.keys(pendingAddresses).forEach((key) => {
    delete pendingAddresses[key]
  })
  verifiedSecondPublicKeys.clear()
  pendingSecondPublicKeyLookups.clear()
}

export function unlock(passphrase) {
  const hash = utils.createPassphraseHash(passphrase)
  myKeypair = utils.makeKeypair(hash)
  myAddress = utils.getAddressFromPublicKey(myKeypair.publicKey)
  Object.keys(pendingAddresses).forEach((key) => {
    delete pendingAddresses[key]
  })
  verifiedSecondPublicKeys.clear()
  pendingSecondPublicKeyLookups.clear()
  return myAddress
}

/**
 * Retrieves current account details, creating it if necessary.
 * Rejects any node-returned address that does not match the locally derived ADM address.
 * @returns {Promise<any>}
 */
export function getCurrentAccount() {
  if (!isReady()) {
    return Promise.reject(new Error('ADM API client is locked'))
  }

  const expectedAddress = myAddress
  const publicKey = myKeypair.publicKey.toString('hex')

  const verifyAccountAddress = (account) => {
    if (!account || typeof account !== 'object') {
      throw new Error('Invalid account response from node')
    }

    if (
      typeof account.address === 'string' &&
      account.address.length > 0 &&
      !isStringEqualCI(account.address, expectedAddress)
    ) {
      throw new Error(
        `Node returned account address ${account.address}, expected locally derived ${expectedAddress}`
      )
    }

    return {
      ...account,
      address: expectedAddress
    }
  }

  return client
    .get('/api/accounts', { publicKey })
    .then((response) => {
      if (response.success) {
        return verifyAccountAddress(response.account)
      } else if (response.error === 'Account not found') {
        // Create account if it does not yet exist
        return client.post('/api/accounts/new', { publicKey }).then((response) => {
          if (response.error) throw new Error(response.error)
          const verifiedAccount = verifyAccountAddress(response.account)
          verifiedAccount.isNew = true
          return verifiedAccount
        })
      }

      throw new Error(response.error)
    })
    .then((account) => {
      account.balance = utils.toAdm(account.balance)
      account.unconfirmedBalance = utils.toAdm(account.unconfirmedBalance)
      account.publicKey = myKeypair.publicKey
      return account
    })
}

/**
 * Returns `true` if API client is unlocked and ready to process requests.
 * @returns {Boolean}
 */
export function isReady() {
  return Boolean(myAddress && myKeypair?.publicKey && myKeypair?.privateKey)
}

/**
 * Checks that a public key really belongs to an ADM address.
 *
 * An ADM address is derived from the public key: the first 8 bytes of `sha256(publicKey)`,
 * reversed, read as a decimal number and prefixed with `U`. The binding is therefore
 * verifiable offline, with a single hash and no network request.
 *
 * This closes public key substitution outright. A node cannot answer with a key of its own
 * choosing for a given address, because a different key produces a different address — and
 * finding a second key that hashes to the same address is a 64-bit preimage problem.
 * Cross-checking the answer against a second node would be both slower and weaker: a second
 * node can be compromised too, while arithmetic cannot.
 * @param {string} address ADM address
 * @param {string} publicKey public key in hex
 * @returns {boolean}
 */
export function isPublicKeyBoundToAddress(address, publicKey) {
  if (!address || !publicKey) return false

  try {
    return isStringEqualCI(utils.getAddressFromPublicKey(publicKey), address)
  } catch {
    return false
  }
}

/**
 * Caches a public key after verifying that it belongs to the address it is claimed for.
 * @returns {boolean} whether the key was accepted
 */
export function cacheVerifiedPublicKey(address, publicKey) {
  if (!isPublicKeyBoundToAddress(address, publicKey)) {
    logger.error('adamant-api', 'Rejected a public key that does not derive the claimed address', {
      address
    })

    return false
  }

  store.commit('setPublicKey', { adamantAddress: address, publicKey })

  return true
}

/**
 * Retrieves user public key by his address
 * @param {string} address ADM address
 * @returns {Promise<string>}
 */
export async function getPublicKey(address = '') {
  if (address === store.state.address && myKeypair.publicKey) {
    return myKeypair.publicKey.toString('hex')
  }

  // @todo remove returning cached keys and use getCachedPublicKey instead
  const publicKeyCached = store.getters.publicKey(address)

  if (publicKeyCached && isPublicKeyBoundToAddress(address, publicKeyCached)) {
    return publicKeyCached
  }

  const response = await client.get('/api/accounts/getPublicKey', { address })
  const publicKey = response.publicKey

  if (!publicKey) {
    throw new Error(i18n.global.t('chats.no_public_key'))
  }

  if (!cacheVerifiedPublicKey(address, publicKey)) {
    throw new Error(i18n.global.t('chats.public_key_mismatch'))
  }

  return publicKey
}

/**
 * Retrieves user public key by his address from cached ones
 * @param {string} address ADM address
 * @returns {Promise<string>}
 */
export function getCachedPublicKey(address = '') {
  const publicKeyCached = store.getters.publicKey(address)

  if (publicKeyCached && isPublicKeyBoundToAddress(address, publicKeyCached)) {
    return publicKeyCached
  }
}

/**
 * Generates and signs a chat message transaction.
 *
 * @param {object} params - The transaction parameters.
 * @param {string} params.to - The recipient's identifier.
 * @param {number} [params.amount=0] - The transaction amount.
 * @param {number} [params.type=1] - The message type.
 * @param {string|object} params.message - The message to be encrypted.
 * @returns {object} The signed transaction object or null on failure.
 */
export function signChatMessageTransaction(params) {
  const { to, amount, type = 1, message } = params

  const publicKey = getCachedPublicKey(to)

  const text = typeof message === 'string' ? message : JSON.stringify(message)
  const encoded = utils.encodeMessage(text, publicKey, myKeypair.privateKey)
  const chat = {
    message: encoded.message,
    own_message: encoded.nonce,
    type
  }

  const transaction = newTransaction(Transactions.CHAT_MESSAGE)
  transaction.amount = amount ? utils.prepareAmount(amount) : 0
  transaction.asset = { chat }
  transaction.recipientId = to

  return signTransaction(transaction, DEFAULT_TIME_DELTA)
}

/**
 * Send signed transaction
 * @param {object} signedTransaction
 * @returns {Promise<object>}
 */
export async function sendSignedTransaction(signedTransaction) {
  return client.sendChatTransaction(signedTransaction)
}

/**
 * @typedef {Object} MsgParams
 * @property {string} to target address
 * @property {string|object} message message to send (object value will be JSON-serialized)
 * @property {number} type 1 for a regular message, 2 for a special one
 * @property {number} amount ADMs to send with this message
 */

/**
 * Sends message with the specified payload
 * @param {{
 *   to: string,
 *   message?: string | any,
 *   type?: number,
 *   amount?: number
 * }} params
 * @returns {Promise<{success: boolean, transactionId: string, nodeTimestamp: number}>}
 */
export async function sendMessage(params) {
  try {
    const signedTransaction = await signChatMessageTransaction(params)

    if (signedTransaction) {
      return sendSignedTransaction(signedTransaction)
    }
  } catch (reason) {
    return reason
  }
}

/**
 * @param {Uint8Array} file
 * @param {{ to: string }} params
 */
export async function encodeFile(file, params) {
  const publicKey = await getPublicKey(params.to)
  const { binary, nonce } = utils.encodeBinary(file, publicKey, myKeypair.privateKey)

  return { binary, nonce }
}

/**
 * Sends special message with the specified payload
 * @param {string} to recipient address
 * @param {object} payload message payload
 */
export function sendSpecialMessage(to, payload) {
  return sendMessage({ to, message: payload, type: MessageType.RICH_CONTENT_MESSAGE })
}

/**
 * Stores the supplied value into the Adamant KVS under the specified key.
 * @param {string} key key for the stored value
 * @param {any} value value to store
 * @returns {Promise<{success: boolean}>}
 */
export function storeValue(key, value, encode = false) {
  if (encode) {
    const encoded = utils.encodeValue(value, myKeypair.privateKey)
    value = JSON.stringify(encoded)
  }

  const transaction = newTransaction(Transactions.STATE)
  transaction.asset = { state: { key, value, type: 0 } }
  return client.post('/api/states/store', (endpoint) => {
    return { transaction: signTransaction(transaction, endpoint.timeDelta) }
  })
}

function tryDecodeStoredValue(value, { requireEncrypted = false } = {}) {
  if (value === null || value === undefined) {
    return null
  }

  if (typeof value !== 'string') {
    if (requireEncrypted) {
      throw new Error('Expected encrypted KVS value')
    }
    return value
  }

  let json
  try {
    json = JSON.parse(value)
  } catch {
    if (requireEncrypted) {
      throw new Error('Expected encrypted KVS JSON envelope')
    }
    // Not a JSON => not an encoded value
    return value
  }

  if (
    json &&
    typeof json === 'object' &&
    typeof json.nonce === 'string' &&
    typeof json.message === 'string'
  ) {
    try {
      const decoded = utils.decodeValue(json.message, myKeypair.privateKey, json.nonce)
      if (requireEncrypted && (decoded === null || decoded === undefined)) {
        throw new Error('Failed to decrypt KVS payload')
      }
      return decoded
    } catch (e) {
      // Never log JSON.parse error text, which can echo snippets of decrypted KVS data.
      logger.log('index.js', 'warn', 'Failed to parse encoded value', e?.name || 'Error')
      throw e
    }
  }

  if (requireEncrypted) {
    throw new Error('Rejected unencrypted KVS payload')
  }

  return json
}

async function isVerifiedKvsTransaction(tx, ownerAddress, key) {
  if (!tx || typeof tx !== 'object') return false
  if (tx.type !== Transactions.STATE) return false
  if (!tx.senderId || !isStringEqualCI(tx.senderId, ownerAddress)) return false
  if (!tx.asset?.state || tx.asset.state.key !== key) return false
  if (!isPublicKeyBoundToAddress(ownerAddress, tx.senderPublicKey)) return false

  return verifyTransactionSignature(tx)
}

/**
 * Verifies a transaction's Ed25519 signature, sender and recomputed ID synchronously.
 *
 * Uses a previously verified on-chain `secondPublicKey` from cache when `signSignature` is
 * present. Every endpoint the app reads transactions from returns the signature, except the chat
 * list preview handled by `isTransactionSignatureValidOrAbsent()`. A missing signature is
 * therefore treated exactly like a broken one: otherwise a node could skip the check by omitting
 * the field.
 * @param {object} transaction transaction as returned by the node
 * @returns {boolean}
 */
export function isTransactionSignatureValid(transaction) {
  if (!transaction || typeof transaction !== 'object') return false
  if (hasSecondSignature(transaction) && typeof transaction.senderId === 'string') {
    const cachedSecondPublicKey = verifiedSecondPublicKeys.get(transaction.senderId.toUpperCase())
    if (cachedSecondPublicKey) {
      return utils.verifyTransaction(transaction, { secondPublicKey: cachedSecondPublicKey })
    }
  }

  return utils.verifyTransaction(transaction)
}

/**
 * Verifies a transaction's Ed25519 signature, sender, recomputed ID, and (when `signSignature`
 * is present) resolves the sender's signed type-1 `secondPublicKey` registration on-chain.
 *
 * Ordinary transactions without `signSignature` finish synchronously with zero network calls.
 * @param {object} transaction transaction as returned by the node
 * @returns {Promise<boolean>}
 */
export async function verifyTransactionSignature(transaction) {
  try {
    return await checkTransactionSignature(transaction)
  } catch (error) {
    if (error instanceof SecondPublicKeyUnavailableError) return false
    throw error
  }
}

/**
 * Checks everything about a transaction with a second signature, except that signature itself:
 * the sender, the first signature and the ID. The ID covers the second signature as well, so
 * nobody can put other content under the ID of such a transaction.
 * @param {object} transaction
 * @returns {boolean}
 */
function isFirstSignatureValid(transaction) {
  try {
    const { signSignature, ...firstSigned } = transaction

    return (
      Boolean(signSignature) &&
      utils.verifyTransaction({ ...firstSigned, id: utils.getTransactionId(firstSigned) }) &&
      utils.getTransactionId(transaction) === String(transaction.id)
    )
  } catch {
    return false
  }
}

/**
 * Same as `verifyTransactionSignature()`, but tells a wrong signature from one that cannot be
 * checked at the moment. In the second case the first signature and the ID are valid.
 * @throws {SecondPublicKeyUnavailableError}
 */
async function checkTransactionSignature(transaction) {
  if (!transaction || typeof transaction !== 'object') return false
  if (!hasSecondSignature(transaction)) {
    return utils.verifyTransaction(transaction)
  }

  if (isTransactionSignatureValid(transaction)) {
    return true
  }

  if (!isFirstSignatureValid(transaction)) return false

  const secondPublicKey = await resolveVerifiedSecondPublicKey(
    transaction.senderId,
    transaction.senderPublicKey
  )
  if (!secondPublicKey) {
    return false
  }

  return utils.verifyTransaction(transaction, { secondPublicKey })
}

/**
 * Same as `isTransactionSignatureValid()`, but accepts a transaction without a signature.
 *
 * Only for `/api/chatrooms/{address}`: its `lastTransaction` projection omits `signature`.
 * Such a record is a preview and never evidence of a payment.
 * @param {object} transaction transaction as returned by the node
 * @returns {boolean}
 */
export function isTransactionSignatureValidOrAbsent(transaction) {
  if (!transaction || typeof transaction !== 'object') return false
  if (transaction.signature === undefined || transaction.signature === null) return true

  return isTransactionSignatureValid(transaction)
}

/**
 * Removes the fields the app computes itself, so that a node cannot supply them.
 *
 * `isInclusionCorroborated` is set only by `getTransaction()` after several nodes agree on the
 * block, and `status` is derived from it.
 * @template T
 * @param {T} transaction transaction as returned by the node
 * @returns {T}
 */
export function omitLocalTransactionFields(transaction) {
  const sanitized = { ...transaction }
  delete sanitized.isInclusionCorroborated
  delete sanitized.hasInclusionConflict
  delete sanitized.status
  delete sanitized.message
  delete sanitized.i18n
  delete sanitized.data

  return sanitized
}

/**
 * Retrieves the stored value from the Adamant KVS or array of KVS transactions.
 * Every KVS transaction is authenticated locally via Ed25519 signature, tx ID, sender, and key.
 * @param {string} key key in the KVS
 * @param {string=} ownerAddress ADM address of the value owner
 * @param {number} records if > 1, returns array of verified KVS transactions
 * @param {{ requireEncrypted?: boolean }} [options]
 * @returns {Promise<any>}
 */
export function getStored(
  key,
  ownerAddress,
  records = 1,
  { requireEncrypted = false, throwOnUnavailable = false } = {}
) {
  if (!ownerAddress) {
    ownerAddress = myAddress
  }

  const params = {
    senderId: ownerAddress,
    key,
    orderBy: 'timestamp:desc',
    limit: records
  }

  return client.get('/api/states/get', params).then(async (response) => {
    if (response?.success && Array.isArray(response.transactions)) {
      const verificationResults = await Promise.all(
        response.transactions.map(async (tx) => ({
          tx,
          valid: await isVerifiedKvsTransaction(tx, ownerAddress, key)
        }))
      )
      const verifiedTransactions = verificationResults
        .filter((entry) => entry.valid)
        .map((entry) => entry.tx)
        .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0))

      if (
        throwOnUnavailable &&
        response.transactions.length > 0 &&
        verifiedTransactions.length === 0
      ) {
        throw new Error(`KVS response for ${key} contained no verifiable transactions`)
      }

      if (records > 1) {
        // Return only cryptographically verified KVS transactions
        return verifiedTransactions
      } else {
        if (verifiedTransactions.length === 0) {
          return null
        }

        const tx = verifiedTransactions[0]
        const storedValue = tx?.asset?.state?.value
        if (requireEncrypted && (storedValue === null || storedValue === undefined)) {
          throw new Error(`Encrypted KVS record for ${key} is missing its payload`)
        }
        return tryDecodeStoredValue(storedValue, { requireEncrypted })
      }
    }

    if (throwOnUnavailable) {
      throw new Error(`KVS read unavailable for ${key}`)
    }

    return null
  })
}

/**
 * Sends the specified amount of ADM to the specified ADM address
 * @param {string} to receiver address
 * @param {number} amount amount of ADM to send
 * @returns {Promise<{success: boolean, transactionId: string}>}
 */
export function sendTokens(to, amount) {
  const transaction = newTransaction(Transactions.SEND)
  transaction.amount = utils.prepareAmount(amount)
  transaction.recipientId = to

  return client.post('/api/transactions/process', (endpoint) => {
    return { transaction: signTransaction(transaction, endpoint.timeDelta) }
  })
}

export function getDelegates(limit, offset) {
  return client.get('/api/delegates', { limit, offset })
}

export function getDelegatesWithVotes(address) {
  return client.get('/api/accounts/delegates', { address })
}

export function getDelegatesCount() {
  return client.get('/api/delegates/count')
}

export function checkUnconfirmedTransactions() {
  return client.get('/api/transactions/unconfirmed')
}

export function voteForDelegates(votes) {
  let transaction = newTransaction(Transactions.VOTE)
  transaction = Object.assign(
    {
      asset: { votes: votes },
      recipientId: myAddress,
      amount: 0
    },
    transaction
  )
  return client.post('/api/accounts/delegates', (endpoint) =>
    signTransaction(transaction, endpoint.timeDelta)
  )
}

export function getNextForgers() {
  return client.get('/api/delegates/getNextForgers', { limit: Delegates.ACTIVE_DELEGATES })
}

export function getBlocks() {
  return client.get('/api/blocks?orderBy=height:desc&limit=100')
}

export function getForgedByAccount(accountPublicKey) {
  return client.get('/api/delegates/forging/getForgedByAccount', {
    generatorPublicKey: accountPublicKey
  })
}

/**
 * Stores user address for the specified crypto
 * Before it checks if there are any address for this crypto is already stored.
 * If stored already, the function does nothing
 * @param {string} crypto crypto
 * @param {*} address user address for `crypto`
 * @returns {Promise<boolean>}
 */
export function storeCryptoAddress(crypto, address) {
  const canProceed = crypto && address && isReady() && !pendingAddresses[crypto]
  if (!canProceed) return Promise.resolve(false)

  const key = `${crypto.toLowerCase()}:address`
  pendingAddresses[crypto] = true

  // Capture both the active session and ADM address so logout or a same-address re-login
  // cannot leak an in-flight publish or clear the new session's pending marker.
  const session = createSessionGuard()
  const localMyAddress = myAddress

  // Don't store crypto address twice, check it first in KVS.
  // Require a verified KVS read so an unavailable/malicious response never triggers a paid write.
  return getStored(key, myAddress, 20, { throwOnUnavailable: true })
    .then((stored) => {
      if (!session.isActive() || myAddress !== localMyAddress) {
        return Promise.reject(
          'Reason: Account session changed while the getStored() request was pending'
        )
      }
      // It may be empty array: no addresses stored yet for this crypto
      if (stored) {
        stored = parseCryptoAddressesKVStxs(stored, crypto)
      }
      return stored && stored.mainAddress
        ? true
        : storeValue(key, address).then((response) => response.success)
    })
    .then(
      (success) => {
        if (session.isActive()) {
          delete pendingAddresses[crypto]
        }
        return session.isActive() ? success : false
      },
      (error) => {
        logger.log('index.js', 'warn', `Failed to store crypto address for ${key}.`, error)
        if (session.isActive()) {
          delete pendingAddresses[crypto]
        }
        return false
      }
    )
}

/**
 * Retrieves ADM transactions.
 *
 * Transactions that fail verification are dropped. `fetchedCount` reflects the raw page occupancy
 * so callers can advance offset pagination if an entire page fails verification, while `minHeight`
 * and `maxHeight` are derived strictly from verified rows so a malicious unverifiable row cannot
 * collapse the lower bound or latch `bottomReached`.
 *
 * `rows` lists the verified transactions in the order of the page. It includes `postponed` ones:
 * their second signature could not be checked, because the public key could not be fetched. They
 * are not payments until `verifyPostponedTransactions()` accepts them.
 * @param {{type?: number, fromHeight?: number, toHeight?: number, minAmount?: number, orderBy?: string, offset?: number}} options
 * @returns {Promise<{success: boolean, transactions: Array, rows: Array<{id: string, timestamp: number}>, postponed: Array, fetchedCount: number, minHeight: number, maxHeight: number}>}
 */
export function getTransactions(options = {}) {
  const accountAddress = myAddress
  const query = {
    inId: accountAddress,
    limit: TX_CHUNK_SIZE,
    // The signature covers the asset: without it a transfer with a comment cannot be verified
    returnAsset: 1
  }

  if (options.minAmount) {
    query['and:minAmount'] = options.minAmount
  }
  if (options.toHeight) {
    query['and:toHeight'] = options.toHeight
  }
  if (options.fromHeight) {
    query['and:fromHeight'] = options.fromHeight
  }
  if (options.type) {
    query['and:type'] = options.type
  }
  if (options.orderBy) {
    query.orderBy = options.orderBy
  }
  if (options.offset) {
    query.offset = options.offset
  }

  return client.get('/api/transactions', query).then(async (response) => {
    const transactions = getResponseList(response, 'transactions')

    return {
      ...response,
      ...(await verifyHistoryTransactions(transactions, accountAddress)),
      fetchedCount: transactions.length
    }
  })
}

/**
 * Checks again the transactions that `getTransactions()` has returned as `postponed`.
 * @param {object[]} transactions
 * @returns {ReturnType<typeof verifyHistoryTransactions>}
 */
export function verifyPostponedTransactions(transactions) {
  return verifyHistoryTransactions(transactions, myAddress)
}

async function verifyHistoryTransactions(rawTransactions, accountAddress) {
  const rows = new Array(rawTransactions.length)
  const postponed = []

  const verificationResults = await Promise.all(
    rawTransactions.map(async (transaction, index) => {
      if (!isTransactionParticipant(transaction, accountAddress)) return null

      try {
        if (!(await checkTransactionSignature(transaction))) return null
      } catch (error) {
        if (!(error instanceof SecondPublicKeyUnavailableError)) throw error

        rows[index] = getOffsetRow(transaction)
        postponed.push(transaction)
        return null
      }

      rows[index] = getOffsetRow(transaction)
      return omitLocalTransactionFields(transaction)
    })
  )
  const transactions = verificationResults.filter(Boolean)
  const heights = transactions
    .map((tx) => sanitizeBoundedHeight(tx?.height))
    .filter((height) => height !== null)

  return {
    transactions,
    rows: rows.filter(Boolean),
    postponed,
    minHeight: heights.length > 0 ? Math.min(...heights) : Infinity,
    maxHeight: heights.length > 0 ? Math.max(...heights) : -1
  }
}

/**
 * Returns transaction with the specified ID.
 *
 * Only a record whose signature, sender and ID are valid and whose ID is the requested one is
 * accepted. Everything a node could alter about the payment itself is covered by that check, so
 * a bad answer discredits the node and never the payment: it is skipped and another node is
 * asked. What the signature does not cover is the inclusion in a block, which is confirmed by
 * at least two nodes naming the same block.
 * @param {string} id transaction ID
 * @returns {Promise<{id: string, height: number, amount: number, isInclusionCorroborated: boolean} | null>}
 */
export function getTransaction(id) {
  const isRequestedTransaction = (tx) => {
    if (String(tx?.id) !== String(id)) return false
    if (!hasSecondSignature(tx)) return isTransactionSignatureValid(tx)
    return verifyTransactionSignature(tx)
  }

  return client
    .getTransactionWithCorroboration(id, isRequestedTransaction)
    .then(({ transaction, isInclusionCorroborated }) =>
      transaction ? { ...omitLocalTransactionFields(transaction), isInclusionCorroborated } : null
    )
}

/**
 * Retrieves one page of chat messages for the current account.
 * @param {number} from Fetch messages with a greater height
 * @param {number} offset Offset (defaults to 0)
 * @param {string} orderBy Can be: `asc` || `desc`
 * @param {object} [options]
 * @param {number} [options.limit] Page size, up to 100
 * @param {(id: string) => boolean} [options.isProcessed] Tells which transactions have been
 *   received before. They are listed in `rows`, but not verified and returned again.
 * @returns {Promise<{
 *   count: number,
 *   nodeTimestamp: number,
 *   fetchedCount: number,
 *   transactions: Array,
 *   rows: Array<{id: string, timestamp: number}>,
 *   highestTransaction: {id: string, height: number} | null,
 *   postponed: Array
 * }>} see `processChatTransactions()`
 */
export function getChats(from = 0, offset = 0, orderBy = 'desc', { limit, isProcessed } = {}) {
  const accountAddress = myAddress
  const params = {
    inId: accountAddress,
    includeDirectTransfers: 1,
    orderBy: `timestamp:${orderBy}`
  }

  if (from) {
    params.fromHeight = from
  }

  if (offset) {
    params.offset = offset
  }

  if (limit) {
    params.limit = limit
  }

  return client.get('/api/chats/get', params).then(async (response) => {
    const rawTransactions = getResponseList(response, 'transactions')
    const { count, nodeTimestamp } = response

    return {
      count,
      nodeTimestamp,
      fetchedCount: rawTransactions.length,
      ...(await processChatTransactions(rawTransactions, accountAddress, isProcessed))
    }
  })
}

/**
 * Processes again the transactions that `getChats()` has returned as `postponed`.
 * @param {object[]} transactions
 * @returns {ReturnType<typeof processChatTransactions>}
 */
export function retryPostponedChats(transactions) {
  return processChatTransactions(transactions, myAddress)
}

/**
 * Verifies and decodes raw chat transactions.
 * @param {object[]} rawTransactions
 * @param {string} accountAddress
 * @param {(id: string) => boolean} [isProcessed]
 * @returns {Promise<{
 *   transactions: Array,
 *   rows: Array<{id: string, timestamp: number, height: number | null}>,
 *   highestTransaction: {id: string, height: number} | null,
 *   postponed: Array
 * }>} `rows` are the authentic transactions in the original order, including the hidden and the
 *   postponed ones. `highestTransaction` has the height claimed by the node, see
 *   `confirmChatHeight()`. `postponed` are raw transactions that could not be verified or decoded,
 *   because a public key could not be fetched.
 */
async function processChatTransactions(rawTransactions, accountAddress, isProcessed) {
  // Signatures are checked in parallel, so the rows are stored by the position in the list
  const rows = new Array(rawTransactions.length)
  const postponed = []
  let highestTransaction = null

  const postpone = (transaction) => {
    postponed.push(transaction)
    logger.log('adamant-api', 'warn', 'Postponed a transaction: public key is unavailable', {
      id: transaction.id
    })
    return null
  }

  const processTransaction = async (receivedTransaction, index) => {
    if (!ALLOWED_CHAT_TX_TYPES.has(Number(receivedTransaction?.type))) {
      return null
    }

    const isReceivedBefore = Boolean(isProcessed?.(String(receivedTransaction.id)))
    if (!isReceivedBefore) {
      let isValid
      try {
        isValid =
          isTransactionParticipant(receivedTransaction, accountAddress) &&
          (await checkTransactionSignature(receivedTransaction))
      } catch (error) {
        if (!(error instanceof SecondPublicKeyUnavailableError)) throw error

        rows[index] = getOffsetRow(receivedTransaction)
        return postpone(receivedTransaction)
      }

      if (!isValid) {
        logger.error('adamant-api', 'Dropped transaction with invalid signature or participant', {
          id: receivedTransaction?.id
        })
        return null
      }
    }

    rows[index] = getOffsetRow(receivedTransaction)

    // The highest transaction is taken only from the verified ones that belong to this account,
    // including hidden AIP-6 signal messages, so that polling never stalls on them
    const height = sanitizeBoundedHeight(receivedTransaction.height)
    if (height !== null && height > (highestTransaction?.height ?? 0)) {
      highestTransaction = { id: String(receivedTransaction.id), height }
    }

    if (isReceivedBefore || !isChatTransactionVisible(receivedTransaction)) {
      return null
    }

    const transaction = omitLocalTransactionFields(receivedTransaction)

    if (transaction.type === Transactions.SEND) {
      return transaction
    }

    let publicKey
    if (isStringEqualCI(transaction.recipientId, accountAddress)) {
      // The polling path accepts keys from the node just like the socket does, so it needs the
      // same binding check. Without it a compromised node could substitute its own key together
      // with a matching ciphertext here, and the message would decode as if a trusted contact
      // had sent it. The check is local, so this stays at zero extra requests.
      if (!cacheVerifiedPublicKey(transaction.senderId, transaction.senderPublicKey)) {
        logger.log('index.js', 'warn', 'Public key does not match the address of the sender', {
          id: transaction.id
        })
        return null
      }
      publicKey = transaction.senderPublicKey
    } else {
      // The message is encrypted with this key, so it exists. A refusal, an API error or a key of
      // another account is a problem of the node, and the next one may answer correctly
      try {
        publicKey = await queue.add(() => getPublicKey(transaction.recipientId))
      } catch {
        return postpone(receivedTransaction)
      }
    }

    try {
      return decodeChat(transaction, publicKey)
    } catch (err) {
      logger.log('index.js', 'warn', 'Failed to parse chat message', {
        id: transaction?.id,
        err: err?.name || 'Error'
      })
      return null
    }
  }

  const processed = await Promise.all(rawTransactions.map(processTransaction))

  return {
    transactions: processed.filter(Boolean),
    rows: rows.filter(Boolean),
    highestTransaction,
    postponed
  }
}

/**
 * Decodes chat transaction message setting the `message` property of the `transaction`. If the message is a
 * pre-defined I18N-one, `isI18n` property is also set to `true`.
 * @param {{senderId: string, asset: object}} transaction chat transaction
 * @param {Buffer} key sender public key
 * @returns {{senderId: string, asset: object, message: any, isI18n: boolean}}
 */
export function decodeChat(transaction, key) {
  // Never trust any node-supplied top-level `message` or `i18n` fields on a type 8 transaction.
  // Only authenticated NaCl plaintext may populate the decoded message.
  const decoded = { ...transaction }
  delete decoded.message
  delete decoded.i18n

  const chat = decoded.asset?.chat
  if (!chat || typeof chat !== 'object') {
    logger.log('index.js', 'warn', 'Missing chat asset for Tx', decoded.id)
    return decoded
  }

  // The user may not have a public key, so the message cannot be decoded.
  // Display a special message instead.
  if (!key) {
    decoded.message = 'chats.unable_to_retrieve_no_public_key'
    decoded.i18n = true
    logger.log(
      'index.js',
      'warn',
      "Error while retrieving a message (no partner's public key) for Tx",
      decoded.id
    )

    return decoded
  }

  const message = utils.decodeMessage(chat.message, key, myKeypair.privateKey, chat.own_message, {
    nullOnFailure: true
  })

  if (message === null) {
    // Keep the verified transaction without `message` so payments with undecryptable comments
    // and undecryptable chat transactions remain visible instead of vanishing with the room.
    logger.log('index.js', 'warn', 'Failed to authenticate chat message for Tx', decoded.id)
    return decoded
  }

  if (chat.type === MessageType.RICH_CONTENT_MESSAGE) {
    // So-called rich-text messages of type 2 are actually JSON objects
    try {
      decoded.message = JSON.parse(message)
    } catch {
      // Never propagate raw V8 JSON.parse messages, which may echo decrypted chat text.
      logger.log('index.js', 'warn', 'Invalid rich chat JSON payload for Tx', decoded.id)
      return decoded
    }
  } else {
    // Text message may actually be an internationalizable auto-generated message (we used to have those
    // at the beginning)
    const i18nMsg = getI18nMessage(message, decoded.senderId)
    if (i18nMsg) {
      // Yeap, that's a i18n one
      decoded.message = i18nMsg
      decoded.i18n = true
    } else {
      decoded.message = message
    }
  }

  return decoded
}

/**
 * Returns the counterparty public key carried by a transaction, after checking that it derives
 * the address it is attributed to.
 *
 * Single-transaction fetches (`/api/transactions/get`) take the key straight from the node's
 * answer, exactly as the chat list and the socket handler used to. Without this check a node
 * can supply its own key together with a ciphertext it encrypted itself, and the result decodes
 * cleanly — the message renders as if the counterparty had written it. The check is local, so it
 * costs no request.
 *
 * @param transaction transaction as returned by the node
 * @param address ADM address of the current user account
 * @returns {string} the verified public key
 * @throws {Error} when the key does not belong to the address it is claimed for
 */
export function getVerifiedCounterpartyPublicKey(transaction, address) {
  const isOutgoing = isStringEqualCI(transaction.senderId, address)
  const publicKey = isOutgoing ? transaction.recipientPublicKey : transaction.senderPublicKey
  const claimedAddress = isOutgoing ? transaction.recipientId : transaction.senderId

  if (!isPublicKeyBoundToAddress(claimedAddress, publicKey)) {
    throw new Error(
      `Public key does not derive the address it is claimed for: ${claimedAddress} (tx ${transaction.id})`
    )
  }

  return publicKey
}

/**
 * Decode transaction.
 * This function must be used in favor of `decodeChat` since it also handles ADM transfers.
 * @param transaction Transaction
 * @param address ADM address of the current user account
 */
export function decodeTransaction(transaction, address) {
  if (!isTransactionSignatureValid(transaction)) {
    throw new Error(`Invalid transaction signature or ID for tx ${transaction?.id}`)
  }

  if (address && !isTransactionParticipant(transaction, address)) {
    throw new Error(`Transaction ${transaction?.id} does not belong to account ${address}`)
  }

  const sanitized = {
    ...omitLocalTransactionFields(transaction),
    isInclusionCorroborated: transaction.isInclusionCorroborated === true
  }

  if (sanitized.type === Transactions.SEND) {
    // ADM transfer transaction doesn't have `asset` property, nothing to decode
    return sanitized
  }

  return decodeChat(sanitized, getVerifiedCounterpartyPublicKey(sanitized, address))
}

/**
 * Checks if the specified `message` is an auto-generated i18n message. If it is, its respective i18n code is returned.
 * Otherwise returns an empty string.
 * @param {string} message message to check
 * @param {string} senderId message sender address
 * @returns {string}
 */
function getI18nMessage(message, senderId) {
  // At the beginning of the project we used to send auto-generated welcome messages to the new users.
  // These messages have i18n codes as their content and known senders listed below.
  // P.S. I hate this function, but there's no way to get rid of it now.

  const isI18n =
    (message.indexOf('chats.welcome_message') > -1 && senderId === 'U15423595369615486571') ||
    (message.indexOf('chats.ico_message') > -1 && senderId === 'U7047165086065693428')

  if (isI18n) {
    if (senderId === 'U15423595369615486571' || senderId === 'U7047165086065693428') {
      return 'chats.virtual.welcome_message'
    }
  }

  return ''
}

/**
 * Performs application login
 * @param {string} Passphrase
 * @return Promise<string> User address
 */
export function loginOrRegister(passphrase, { isAttemptActive } = {}) {
  if (isAttemptActive && !isAttemptActive()) {
    return Promise.reject(new SessionChangedError())
  }

  try {
    unlock(passphrase)
  } catch (e) {
    if (!isAttemptActive || isAttemptActive()) {
      lock()
    }
    return Promise.reject(e)
  }

  return getCurrentAccount().catch((err) => {
    if (!isAttemptActive || isAttemptActive()) {
      lock()
    }
    throw err
  })
}

/**
 * Whether the request failed only because no ADM node could be reached.
 * @param {unknown} error
 * @returns {boolean}
 */
function isNoNodeAvailableError(error) {
  return Boolean(
    error &&
    (isAllNodesOfflineError(error) || isAllNodesDisabledError(error) || isNodeOfflineError(error))
  )
}

/**
 * Login via password.
 *
 * The decrypted state reaches the store only after the login is accepted: by a node, or offline
 * when no node is available. A rejected login therefore leaves neither the passphrase nor the
 * chats in memory. The encrypted data on disk is not changed in either case.
 * @param {string} password
 * @param {any} store
 * @returns {Promise<object>} account data with the decrypted passphrase
 * @throws when the login is rejected. `idbUnlocked` is set on the error if the account was
 *   unlocked offline.
 */
export async function loginViaPassword(password, store, { isAttemptActive, onOfflineUnlock } = {}) {
  const descriptor = loadPasswordKdfDescriptor()

  if (!descriptor) {
    throw new Error('Password login data is unavailable')
  }

  const encryptedPassword = await encryptPassword(password, descriptor)
  if (isAttemptActive && !isAttemptActive()) {
    throw new SessionChangedError()
  }

  const persistedState = await readPersistedState(encryptedPassword)
  if (isAttemptActive && !isAttemptActive()) {
    throw new SessionChangedError()
  }

  const passphrase = Base64.decode(persistedState.passphrase || '')
  if (!passphrase) {
    throw new Error('Restored password snapshot is missing passphrase')
  }

  let derivedAddress
  const commitLogin = () => {
    const stateToApply = {
      ...persistedState,
      address: derivedAddress
    }
    applyPersistedState(store, stateToApply)
    store.commit('setPassword', encryptedPassword)
  }

  try {
    if (isAttemptActive && !isAttemptActive()) {
      throw new SessionChangedError()
    }

    derivedAddress = unlock(passphrase)

    if (
      typeof persistedState.address === 'string' &&
      persistedState.address.length > 0 &&
      !isStringEqualCI(persistedState.address, derivedAddress)
    ) {
      throw new Error(
        `Persisted account address ${persistedState.address} does not match derived ${derivedAddress}`
      )
    }

    const account = await getCurrentAccount()
    if (isAttemptActive && !isAttemptActive()) {
      throw new SessionChangedError()
    }

    commitLogin()

    return { ...account, address: derivedAddress, passphrase }
  } catch (error) {
    if (isAttemptActive && !isAttemptActive()) {
      throw error
    }

    if (
      isNoNodeAvailableError(error) &&
      isReady() &&
      derivedAddress &&
      isStringEqualCI(myAddress, derivedAddress)
    ) {
      commitLogin()
      onOfflineUnlock?.({ address: derivedAddress, passphrase })
      error.idbUnlocked = true
    } else {
      lock()
    }

    throw error
  }
}

/**
 * AIP16: Get chat rooms.
 *
 * @param {string} address Adamant address
 * @param {any} params
 * @returns {Promise}
 */
export async function getChatRooms(address, params) {
  const defaultParams = {
    includeDirectTransfers: 1,
    orderBy: 'timestamp:desc',
    limit: 25,
    offset: 0
  }

  const response = await client.get(`/api/chatrooms/${encodeURIComponent(address)}`, {
    ...defaultParams,
    ...params
  })
  const chats = getResponseList(response, 'chats')
  const { count } = response
  const fetchedCount = chats.length

  const messageBatches = await Promise.all(
    chats.map(async (chat) => {
      if (!ALLOWED_CHAT_TX_TYPES.has(Number(chat.lastTransaction?.type))) {
        return []
      }

      if (!isChatTransactionVisible(chat.lastTransaction)) {
        return []
      }

      if (!isTransactionParticipant(chat.lastTransaction, address)) {
        return []
      }

      // Usually the preview has no signature. It is shown until the signed message replaces it,
      // and so is a preview whose second signature cannot be checked at the moment
      let isSignatureVerified =
        chat.lastTransaction.signature !== undefined && chat.lastTransaction.signature !== null
      if (isSignatureVerified) {
        try {
          if (!(await checkTransactionSignature(chat.lastTransaction))) {
            logger.error('adamant-api', 'Dropped chatroom message with invalid signature or ID', {
              id: chat.lastTransaction?.id
            })
            return []
          }
        } catch (error) {
          if (!(error instanceof SecondPublicKeyUnavailableError)) throw error
          isSignatureVerified = false
        }
      }

      const lastTransaction = {
        ...omitLocalTransactionFields(chat.lastTransaction),
        isSignatureVerified
      }
      const isOutgoing = isStringEqualCI(lastTransaction.senderId, address)
      const partner = isOutgoing
        ? {
            publicKey: lastTransaction.recipientPublicKey,
            address: lastTransaction.recipientId
          }
        : {
            publicKey: lastTransaction.senderPublicKey,
            address: lastTransaction.senderId
          }

      // Bulk chatroom responses are the main source of public keys in the app, so the binding
      // check belongs here as much as in `getPublicKey`.
      if (partner.address && partner.publicKey) {
        if (!cacheVerifiedPublicKey(partner.address, partner.publicKey)) {
          return []
        }
      }

      try {
        if (lastTransaction.type === Transactions.SEND) {
          return [lastTransaction]
        }

        return [decodeChat(lastTransaction, partner.publicKey)]
      } catch (err) {
        logger.log('index.js', 'warn', 'Failed to parse chat message', {
          id: lastTransaction?.id,
          err: err?.name || 'Error'
        })
        return []
      }
    })
  )
  const messages = messageBatches.flat()
  // Never derive a poll watermark from unsigned `/api/chatrooms/{address}` previews.
  const lastMessageHeight = messages.reduce((highest, message) => {
    if (message.isSignatureVerified !== true) {
      return highest
    }
    const height = sanitizeBoundedHeight(message.height)
    return height !== null ? Math.max(highest, height) : highest
  }, 0)

  return {
    messages,
    count,
    lastMessageHeight,
    fetchedCount
  }
}

/**
 * AIP16: Get chat room messages, newest first.
 *
 * @param {string} address1 Adamant address
 * @param {string} address2 Adamant address
 * @param {object} [params]
 * @param {number} [params.offset]
 * @param {number} [params.limit]
 * @param {boolean} recursive whether to go on until there are more than `limit` messages
 * @param {{oldestTimestamp?: number}} [position] `oldestTimestamp` returned together with the
 *   offset by the previous call
 * @returns {Promise<{participants: Array, messages: Array, lastOffset: number,
 *   oldestTimestamp?: number, isComplete: boolean, error?: Error}>} `isComplete` means that a node
 *   has confirmed that there are no messages after `offset`. `error` means that the messages after
 *   `lastOffset` could not be loaded or verified, and have to be requested again. The messages
 *   received before it are returned anyway
 * @throws if there is an error and no messages at all
 */
export async function getChatRoomMessages(
  address1,
  address2,
  params = {},
  recursive = false,
  { oldestTimestamp } = {}
) {
  const { offset: startOffset = 0, limit = 25, ...restParams } = params
  const url = `/api/chatrooms/${encodeURIComponent(address1)}/${encodeURIComponent(address2)}`
  const seenIds = new Set()
  const result = {
    participants: undefined,
    messages: [],
    lastOffset: startOffset,
    oldestTimestamp,
    isComplete: false,
    error: undefined
  }

  const fetchPage = async (offset) => {
    const response = await client.get(url, {
      includeDirectTransfers: 1,
      orderBy: 'timestamp:desc',
      ...restParams,
      offset,
      limit
    })
    const rawMessages = getResponseList(response, 'messages')

    return {
      ...(await processRoomMessages(rawMessages, address1, address2, (id) => seenIds.has(id))),
      participants: response.participants,
      fetchedCount: rawMessages.length,
      limit
    }
  }

  try {
    await walkOffsetPages({
      startOffset,
      oldestTimestamp,
      maxPages: MAX_CHATROOM_RECURSIVE_PAGES,
      fetchPage,
      isKnown: (id) => seenIds.has(id),
      onPage: (page, { covered, isLast }) => {
        result.participants = page.participants
        result.messages.push(...page.messages)
        if (page.hasUnverifiable) {
          // The whole page has to be requested again, otherwise a message would be skipped for good
          result.error = new SecondPublicKeyUnavailableError()
          return { stop: true }
        }

        page.rows.forEach(({ id, timestamp }) => {
          seenIds.add(id)
          result.oldestTimestamp = Math.min(result.oldestTimestamp ?? Infinity, timestamp)
        })
        result.isComplete = isLast && covered <= startOffset
        result.lastOffset = Math.max(result.lastOffset, covered)

        // Reactions are not shown as separate messages
        const visibleCount = result.messages.filter(
          ({ message }) => !(message && typeof message === 'object' && message.reactto_id)
        ).length
        return { stop: !recursive || visibleCount > limit }
      }
    })
  } catch (error) {
    result.error = error
  }

  if (!result.error && !result.isComplete && result.lastOffset === startOffset) {
    result.error = new Error('The node has not returned the next part of the chat history')
  }
  if (result.error && result.messages.length === 0) throw result.error

  return result
}

/**
 * Verifies and decodes a page of `/api/chatrooms/{address}/{address}`.
 * @param {object[]} rawMessages
 * @param {string} address1 address of this account
 * @param {string} address2
 * @param {(id: string) => boolean} isProcessed
 * @returns {Promise<{messages: Array, rows: Array<{id: string, timestamp: number}>,
 *   hasUnverifiable: boolean}>} `hasUnverifiable` means that the second signature of a message
 *   could not be checked, because the public key could not be fetched
 */
async function processRoomMessages(rawMessages, address1, address2, isProcessed) {
  const rows = new Array(rawMessages.length)
  const pageIds = new Set()
  let hasUnverifiable = false

  const processed = await Promise.all(
    rawMessages.map(async (receivedMessage, index) => {
      if (!receivedMessage || typeof receivedMessage !== 'object') return null

      const message = omitLocalTransactionFields(receivedMessage)

      if (message.id !== undefined) {
        const id = String(message.id)
        if (pageIds.has(id)) return null

        pageIds.add(id)
        if (isProcessed(id)) {
          rows[index] = getOffsetRow(message)
          return null
        }
      }

      if (!ALLOWED_CHAT_TX_TYPES.has(Number(message.type))) return null

      if (!isChatTransactionVisible(message)) {
        // Hidden messages are not verified. Their time is only used to compare pages
        rows[index] = getOffsetRow(message)
        return null
      }

      let isValid
      try {
        isValid =
          isTransactionBetweenPair(message, address1, address2) &&
          (await checkTransactionSignature(message))
      } catch (error) {
        if (!(error instanceof SecondPublicKeyUnavailableError)) throw error

        hasUnverifiable = true
        rows[index] = getOffsetRow(message)
        return null
      }

      if (!isValid) {
        logger.error(
          'adamant-api',
          'Dropped chatroom message with invalid signature, ID, or participants',
          {
            id: message.id
          }
        )
        return null
      }

      rows[index] = getOffsetRow(message)
      message.isSignatureVerified = true

      const isOutgoing = isStringEqualCI(message.senderId, address1)
      const counterpartyId = isOutgoing ? message.recipientId : message.senderId
      const publicKey = isOutgoing ? message.recipientPublicKey : message.senderPublicKey

      if (publicKey && !isPublicKeyBoundToAddress(counterpartyId, publicKey)) {
        logger.error(
          'adamant-api',
          'Dropped a message whose public key does not match its address',
          {
            counterpartyId,
            messageId: message.id
          }
        )

        return null
      }

      try {
        return message.type === Transactions.SEND ? message : decodeChat(message, publicKey)
      } catch (err) {
        logger.log('index.js', 'warn', 'Failed to parse chat message', {
          id: message?.id,
          err: err?.name || 'Error'
        })
        return null
      }
    })
  )

  return { messages: processed.filter(Boolean), rows: rows.filter(Boolean), hasUnverifiable }
}
