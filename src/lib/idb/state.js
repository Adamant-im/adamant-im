import merge from 'deepmerge'
import Modules from './stores/Modules'
import Chats from './stores/Chats'
import Security from './stores/Security'
import { Cryptos } from '@/lib/constants'
import { cloneState } from '@/lib/cloneState'
import { migratePersistedPartners } from '@/store/modules/partners/utils/migratePersistedPartners'
import { logger } from '@/utils/devTools/logger'

/** Modules that will be stored in IDB **/
const modules = ['adm', 'eth', 'doge', 'bnb', 'dash', 'usds', 'res', 'partners', 'delegates']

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

  if (Cryptos[name.toUpperCase()]) {
    module.transactions = {}

    if ('bottomReached' in module) {
      module.bottomReached = false
    }
    if ('oldTxState' in module) {
      module.oldTxState = null
    }
    if ('newTxCatchUp' in module) {
      module.newTxCatchUp = null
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
    const chat = cloneModuleState('chat', state.chat)
    notSavedStates.chat.forEach((field) => {
      delete chat[field]
    })
    delete chat.chats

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
        value: state.chat.chats[key]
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

  // restore modules
  modules.forEach(({ name, value }) => {
    persistedState[name] = name === 'partners' ? migratePersistedPartners(value) : value
  })

  // restore chats
  if (!persistedState.chat || typeof persistedState.chat !== 'object') {
    persistedState.chat = {}
  }
  persistedState.chat.chats = {} // add key chats to avoid undefined
  chats.forEach(({ name, value }) => {
    persistedState.chat.chats[name] = value
  })

  // restore security
  security.forEach(({ name, value }) => {
    persistedState[name] = value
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
