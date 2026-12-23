import merge from 'deepmerge'
import Modules from './stores/Modules'
import Chats from './stores/Chats'
import Security from './stores/Security'
import {
  rejectInterruptedMessages,
  toPersistedChat,
  toPersistedPendingMessages
} from './persistedChat'
import { Cryptos, EPOCH, TransactionStatus } from '@/lib/constants'
import { cloneState } from '@/lib/cloneState'
import utils from '@/lib/adamant'
import { isStringEqualCI } from '@/lib/textHelpers'
import { migratePersistedPartners } from '@/store/modules/partners/utils/migratePersistedPartners'
import { getNewestReceivedTimestamp } from '@/lib/chat/helpers/getNewestReceivedTimestamp'
import { getNetworkMessages } from '@/lib/chat/helpers/getNetworkMessages'
import { logger } from '@/utils/devTools/logger'

/** Modules that will be stored in IDB **/
const modules = ['adm', 'btc', 'eth', 'doge', 'bnb', 'dash', 'usds', 'res', 'partners', 'delegates']
const ALLOWED_IDB_MODULES = new Set([...modules, 'chat'])
const ALLOWED_IDB_SECURITY_KEYS = new Set(['passphrase', 'balance', 'address', 'publicKeys'])
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
/**
 * Schema version for `chat.lastMessageHeight`.
 * Legacy snapshots without this version persisted heights from unsigned `/api/chatrooms` previews
 * and must be reset to `0` so polling re-establishes the cursor from signed history.
 */
export const CHAT_LAST_MESSAGE_HEIGHT_VERSION = 2

function isBoundPublicKey(address, publicKey) {
  if (typeof address !== 'string' || typeof publicKey !== 'string' || !address || !publicKey) {
    return false
  }
  try {
    return isStringEqualCI(utils.getAddressFromPublicKey(publicKey), address)
  } catch {
    return false
  }
}

function sanitizeRestoredModule(name, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }

  const sanitized = { ...value }
  // Strip legacy signing keys persisted by older app versions before merging into reactive Vuex state
  delete sanitized.privateKey
  delete sanitized.web3Account
  if (name === 'partners') {
    delete sanitized.transientNames
  }
  if (name === 'chat') {
    if (sanitized.lastMessageHeightVersion !== CHAT_LAST_MESSAGE_HEIGHT_VERSION) {
      sanitized.lastMessageHeight = 0
    }
    delete sanitized.lastMessageHeightVersion
    if ('pendingMessages' in sanitized) {
      sanitized.pendingMessages = toPersistedPendingMessages(sanitized.pendingMessages)
    }
    if ('postponedMessages' in sanitized) {
      sanitized.postponedMessages = Array.isArray(sanitized.postponedMessages)
        ? sanitized.postponedMessages.filter((message) => message?.transaction?.id)
        : []
    }
  }

  return name === 'partners' ? migratePersistedPartners(sanitized) : sanitized
}

function sanitizeRestoredChat(chat) {
  if (!chat || typeof chat !== 'object' || Array.isArray(chat)) {
    return chat
  }

  if (!Array.isArray(chat.messages)) {
    return chat
  }

  // Legacy builds persisted ADM transfers (types 0 and 8) as CONFIRMED from a single node's
  // confirmation count. Downgrade cached ADM confirmations lacking independent inclusion evidence
  // to REGISTERED so the transaction query corroborates them before showing CONFIRMED.
  const messages = chat.messages.map((message) => {
    if (
      message &&
      typeof message === 'object' &&
      message.type === Cryptos.ADM &&
      Number(message.amount) > 0 &&
      message.status === TransactionStatus.CONFIRMED &&
      message.isInclusionCorroborated !== true
    ) {
      const downgraded = {
        ...message,
        status: TransactionStatus.REGISTERED
      }
      delete downgraded.isInclusionCorroborated
      return downgraded
    }

    return message
  })

  return {
    ...chat,
    messages
  }
}

function sanitizeRestoredPublicKeys(value) {
  const sanitized = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return sanitized
  }

  Object.entries(value).forEach(([address, publicKey]) => {
    if (UNSAFE_OBJECT_KEYS.has(address)) return
    if (isBoundPublicKey(address, publicKey)) {
      sanitized[address] = publicKey
    }
  })

  return sanitized
}

/** Data of states and fields that must not be saved **/
/** noActiveNodesDialog - we need it to be reinitialized with default value in order to gain proper work **/
const notSavedStates = {
  chat: ['noActiveNodesDialog']
}

function cloneModuleState(moduleName, value) {
  try {
    return cloneState(value)
  } catch (error) {
    logger.error(
      'idb-state',
      `Failed to clone "${moduleName}" module for IndexedDB persistence`,
      error
    )
    throw error
  }
}

/**
 * What a module looks like in IndexedDB.
 *
 * The transactions of a crypto module are not persisted, so neither is what only
 * holds relative to them. `bottomReached` says the oldest of those transactions
 * has been loaded; kept on its own it survives a restart with an empty list and
 * stops older history from ever loading again. Height boundaries are reset by the
 * modules themselves, which detect the emptied list through `transactionsCount`.
 *
 * @param {string} name module name
 * @param {object} value module state
 * @returns {object}
 */
export function toPersistedModule(name, value) {
  const module = { ...value }

  // Never persist signing keys or web3 account objects inside IndexedDB module snapshots.
  delete module.privateKey
  delete module.web3Account
  if (name === 'partners') {
    delete module.transientNames
  }

  if (name === 'chat') {
    notSavedStates.chat.forEach((field) => {
      delete module[field]
    })
    delete module.chats
    if (module.pendingMessages) {
      module.pendingMessages = toPersistedPendingMessages(module.pendingMessages)
    }
    module.lastMessageHeightVersion = CHAT_LAST_MESSAGE_HEIGHT_VERSION
  }

  if (Cryptos[name.toUpperCase()]) {
    module.transactions = {}

    // A fee rate, a height and spendable outputs are only valid at the moment they are requested
    if (name === 'btc') {
      Object.assign(module, { utxo: [], feeRate: 0, height: 0 })
    }
    if ('bottomReached' in module) {
      module.bottomReached = false
    }
    if ('oldTxState' in module) {
      module.oldTxState = null
    }
    if ('oldOffset' in module) {
      module.oldOffset = 0
    }
    if ('syncedIds' in module) {
      module.syncedIds = {}
    }
    if ('newTxCatchUp' in module) {
      module.newTxCatchUp = null
    }
    if ('postponedTransactions' in module) {
      module.postponedTransactions = []
    }
    if ('historySession' in module) {
      module.historySession = null
    }
  }

  return module
}

/**
 * Clone modules from state.
 * @param state
 * @returns {Array<{ name: string, value: string }>}
 */
function cloneModules(state) {
  const modulesToStore = []

  // clone all modules
  modules.forEach((moduleName) => {
    if (state[moduleName]) {
      modulesToStore.push({
        name: moduleName,
        value: toPersistedModule(moduleName, state[moduleName])
      })
    }
  })

  // clone `chat` module, except `chats` key
  if (state.chat) {
    const chat = cloneModuleState('chat', toPersistedModule('chat', state.chat))

    modulesToStore.push({
      name: 'chat',
      value: chat
    })
  }

  return modulesToStore
}

/**
 * Clone state.chat.chats and split into transactions.
 * @param state
 * @returns {Array<{ name: string, value: string }>}
 */
function cloneChats(state) {
  const chats = []

  if (state.chat) {
    const keys = Object.keys(state.chat.chats)

    keys.forEach((key) => {
      chats.push({
        name: key,
        value: toPersistedChat(state.chat.chats[key])
      })
    })
  }

  return chats
}

/**
 * Clone passphrase, balance, address, publicKeys.
 * @param state
 * @returns {Array<{ name: string, value: string }>}
 */
function cloneSecurity(state) {
  const security = []

  security.push({
    name: 'passphrase',
    value: state.passphrase
  })

  security.push({
    name: 'balance',
    value: state.balance
  })

  security.push({
    name: 'address',
    value: state.address
  })

  security.push({
    name: 'publicKeys',
    value: state.publicKeys
  })

  return security
}

/**
 * Save state to IDB.
 * @param store
 * @returns {Promise}
 */
async function saveState(store) {
  const modules = cloneModules(store.state)
  const chats = cloneChats(store.state)
  const security = cloneSecurity(store.state)

  await Promise.all([Modules.saveAll(modules), Chats.saveAll(chats), Security.saveAll(security)])

  // start Vuex => IDB sync
  store.commit('setIDBReady', true)
}

/**
 * Time up to which the previous sessions have received all messages.
 * @param {{syncedTimestamp?: number, isFulfilled?: boolean, chats: Record<string, object>}} chat
 * @returns {number} `EPOCH` if the account had no messages, `0` if nothing is known
 */
function getSyncedTimestamp({ syncedTimestamp, isFulfilled, chats }) {
  if (syncedTimestamp > 0) return syncedTimestamp

  if (getNetworkMessages(chats).length === 0) return isFulfilled ? EPOCH : 0

  // Older versions did not save the time of the last completed poll
  return syncedTimestamp === undefined ? Math.min(getNewestReceivedTimestamp(chats), Date.now()) : 0
}

/**
 * Read and decrypt the saved state without touching the store.
 * @param {string=} passwordOverride password hash to use instead of the one from the store
 * @returns {Promise<object>} state to pass to `applyPersistedState()`
 */
async function readPersistedState(passwordOverride) {
  const [modules, chats, security] = await Promise.all([
    Modules.getAll(passwordOverride),
    Chats.getAll(passwordOverride),
    Security.getAll(passwordOverride)
  ])
  const persistedState = {}

  // restore modules (strict allowlist + strip legacy privateKey/web3Account fields)
  modules.forEach(({ name, value }) => {
    if (!ALLOWED_IDB_MODULES.has(name) || UNSAFE_OBJECT_KEYS.has(name)) {
      return
    }
    const sanitized = sanitizeRestoredModule(name, value)
    if (sanitized !== undefined) {
      persistedState[name] = sanitized
    }
  })

  // restore chats
  if (!persistedState.chat || typeof persistedState.chat !== 'object') {
    persistedState.chat = {}
  }
  persistedState.chat.chats = {} // add key chats to avoid undefined
  chats.forEach(({ name, value }) => {
    if (typeof name !== 'string' || !name || UNSAFE_OBJECT_KEYS.has(name)) {
      return
    }
    persistedState.chat.chats[name] = sanitizeRestoredChat(value)
  })

  persistedState.chat.syncedTimestamp = getSyncedTimestamp(persistedState.chat)

  // restore security (strict allowlist + cryptographic address-to-key verification for publicKeys)
  security.forEach(({ name, value }) => {
    if (!ALLOWED_IDB_SECURITY_KEYS.has(name) || UNSAFE_OBJECT_KEYS.has(name)) {
      return
    }
    persistedState[name] = name === 'publicKeys' ? sanitizeRestoredPublicKeys(value) : value
  })

  const { chat, address } = persistedState
  Object.entries(chat.chats).forEach(([partnerId, value]) => {
    chat.chats[partnerId] = rejectInterruptedMessages(toPersistedChat(value), {
      address,
      pendingMessages: chat.pendingMessages ?? {}
    })
  })

  return persistedState
}

/**
 * Merge the state returned by `readPersistedState()` into the store.
 * @param store
 * @param {object} persistedState
 */
function applyPersistedState(store, persistedState) {
  store.replaceState(
    merge(store.state, persistedState, {
      arrayMerge: function (destinationArray, sourceArray) {
        return sourceArray
      },
      clone: true
    })
  )
}

/**
 * Restore state from IDB.
 * @param store
 * @returns {Promise}
 */
async function restoreState(store) {
  applyPersistedState(store, await readPersistedState())
}

export { modules, saveState, restoreState, readPersistedState, applyPersistedState }
