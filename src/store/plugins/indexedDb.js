import throttle from 'throttle-promise'
import { Base64 } from 'js-base64'

import { router } from '@/router'
import { Modules, Chats, Security, clearDb } from '@/lib/idb'
import { restoreState, modules, toPersistedModule } from '@/lib/idb/state'
import { isStringEqualCI } from '@/lib/textHelpers'
import { logger } from '@/utils/devTools/logger'
import { loadPasswordKdfDescriptor } from '@/lib/idb/passwordKdf'
import { cloneState } from '@/lib/cloneState'
import { createSessionGuard } from '@/lib/accountSession'

const chatModuleMutations = [
  'setHeight',
  'setSyncedTimestamp',
  'setPostponedMessages',
  'setFulfilled'
]
const multipleChatMutations = ['markAllAsRead', 'createEmptyChat', 'createAdamantChats']
const singleChatMutations = ['pushMessage', 'markAsRead', 'updateMessage']

/**
 * @param {string} mutation
 * @returns {boolean}
 */
function isModuleMutation(mutation) {
  const split = mutation.split('/')

  if (split.length < 2) {
    return false
  }

  const [moduleName, mutationName] = split

  // should module be synchronized with the IDB?
  const isModuleInIDB = modules.includes(moduleName)
  const isChatModuleMutation = moduleName === 'chat' && chatModuleMutations.includes(mutationName)

  return isModuleInIDB || isChatModuleMutation
}

function isChatMutation(mutation) {
  const split = mutation.split('/')

  if (split.length < 2) {
    return false
  }

  return split[0] === 'chat'
}

/**
 * Create throttle wrapper for every module.
 * @param {(payload: {name: string, value: object}) => Promise<void>} saveChatModule
 * @returns {{[key: string]: Function}}
 */
function createThrottles(saveChatModule) {
  const interval = 30000
  const throttles = {}

  // throttle modules
  modules.forEach((module) => {
    throttles[module] = throttle(
      ({ name, value }) => Modules.set({ name, value: toPersistedModule(name, value) }),
      1,
      interval
    )
  })

  // throttle chat module
  throttles.chat = throttle(saveChatModule, 1, interval)

  // throttle security keys
  throttles.security = throttle(
    ({ name, value }) => {
      return Security.set({ name, value })
    },
    1,
    interval
  )

  return throttles
}

async function fallBackToPassphraseLogin(store, warning) {
  logger.log('indexed-db-plugin', 'warn', warning)

  try {
    await clearDb()
  } catch (error) {
    logger.log('indexed-db-plugin', 'warn', error)
  }

  await store.dispatch('removePassword')
  await store.dispatch('logout')
  return router.push('/')
}

export default (store) => {
  /** Chats changed since they were saved, with the number of the last change */
  let unsavedChats = new Map()
  let changeCount = 0

  const saveChat = async ({ name, value }) => {
    const chatsOfSession = unsavedChats
    const change = chatsOfSession.get(name)
    await Chats.set({ name, value })
    if (chatsOfSession.get(name) === change) chatsOfSession.delete(name)
  }

  /**
   * The module tells up to which point the messages have been received. If it was saved before the
   * messages themselves and the app was closed in between, they would never be requested again.
   */
  const saveChatModule = async ({ name, value }) => {
    const session = createSessionGuard()
    // The chats are saved separately, so they are removed before cloning
    const chat = cloneState(toPersistedModule('chat', value))

    await Promise.all(
      [...unsavedChats.keys()]
        .filter((chatId) => value.chats[chatId])
        .map((chatId) => saveChat({ name: chatId, value: value.chats[chatId] }))
    )
    if (session.isActive()) await Modules.set({ name, value: chat })
  }

  let throttles = createThrottles(saveChatModule)
  let chatThrottles = {}
  let activePasswordHash = null
  let isSyncedTimestampSaved = false

  const handlePersistenceError = (error) => {
    if (error?.name === 'AbortError') return

    logger.log('indexed-db-plugin', 'warn', error)
  }

  const persist = (promise) => {
    void promise.catch(handlePersistenceError)
  }

  const resetThrottles = () => {
    Object.values(throttles).forEach((throttled) => throttled.abort())
    Object.values(chatThrottles).forEach((throttled) => throttled.abort())

    // throttle-promise keeps its active counter after abort(), so aborted instances cannot be
    // reused. Fresh wrappers also ensure that writes queued under one account never run in a
    // later password session.
    throttles = createThrottles(saveChatModule)
    chatThrottles = {}
    unsavedChats = new Map()
    isSyncedTimestampSaved = false
  }

  const chatThrottle = (chatId) => {
    const interval = 10000

    if (!chatThrottles[chatId]) {
      chatThrottles[chatId] = throttle(saveChat, 1, interval)
    }

    return chatThrottles[chatId]
  }

  if (store.getters['options/isLoginViaPassword']) {
    if (!loadPasswordKdfDescriptor()) {
      void fallBackToPassphraseLogin(
        store,
        'Password KDF data is missing or invalid. Fallback to Login via Passphrase.'
      )
    } else if (store.state.password) {
      restoreState(store)
        .then(() => {
          store.dispatch('unlock')
          store.commit('setIDBReady', true)
        })
        .then(() => {
          store.dispatch('rate/getAllRates')

          if (!store.state.chat.isFulfilled) {
            store.commit('chat/createAdamantChats')
            return store.dispatch('chat/loadChats')
          }
        })
        .then(() => {
          store.dispatch('startInterval')
        })
        .catch(() => {
          return fallBackToPassphraseLogin(
            store,
            'Can not decode IDB with current password. Fallback to Login via Passphrase.'
          )
        })
    }
  } else if (store.getters.isLogged) {
    // is logged with passphrase
    store.dispatch('unlock')
    store.dispatch('rate/getAllRates')
    store.commit('chat/createAdamantChats')
    store.dispatch('chat/loadChats').then(() => store.dispatch('startInterval'))

    store.dispatch('afterLogin', Base64.decode(store.state.passphrase))
  }

  store.subscribe((mutation, state) => {
    const passwordHash =
      state.IDBReady &&
      store.getters['options/isLoginViaPassword'] &&
      typeof state.password === 'string' &&
      /^[0-9a-f]{64}$/.test(state.password)
        ? state.password
        : null

    if (passwordHash !== activePasswordHash) {
      resetThrottles()
      activePasswordHash = passwordHash
    }

    // Start sync only after encrypted state and a valid key belong to the same password session.
    if (passwordHash) {
      if (mutation.type === 'chat/setSyncedTimestamp' && !isSyncedTimestampSaved) {
        // The first one is committed before polling starts, and it must not wait: otherwise, the
        // messages of an unfinished poll may be saved without it
        isSyncedTimestampSaved = true
        persist(saveChatModule({ name: 'chat', value: state.chat }))
      } else if (isModuleMutation(mutation.type)) {
        const [moduleName] = mutation.type.split('/')

        persist(
          throttles[moduleName]({
            name: moduleName,
            value: state[moduleName]
          })
        )
      } else if (isChatMutation(mutation.type)) {
        const [, mutationName] = mutation.type.split('/')

        // if mutation affected all chats
        if (multipleChatMutations.includes(mutationName)) {
          const chats = []
          const keys = Object.keys(state.chat.chats)

          keys.forEach((key) => {
            chats.push({
              name: key,
              value: state.chat.chats[key]
            })
          })

          persist(Chats.saveAll(chats))
        } else if (singleChatMutations.includes(mutationName)) {
          // mutation affected single chat
          let chatId = ''

          switch (mutationName) {
            case 'pushMessage':
              chatId = isStringEqualCI(mutation.payload.message.senderId, mutation.payload.userId)
                ? mutation.payload.message.recipientId
                : mutation.payload.message.senderId
              break
            case 'markAsRead':
              chatId = mutation.payload
              break
            case 'updateMessage':
              chatId = mutation.payload.partnerId
              break
          }

          if (chatId) {
            const chat = state.chat.chats[chatId]

            changeCount += 1
            unsavedChats.set(chatId, changeCount)
            persist(chatThrottle(chatId)({ name: chatId, value: chat }))
          }
        }
      } else if (mutation.type === 'setPublicKey') {
        persist(throttles.security({ name: 'publicKeys', value: state.publicKeys }))
      }
    }
  })
}
