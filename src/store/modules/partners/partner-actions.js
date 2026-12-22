import * as admApi from '../../../lib/adamant-api'
import { ADAMANT_CHATS_META } from '@/lib/chat/meta/chat-meta'
import { isErc20, Cryptos } from '../../../lib/constants'
import { parseCryptoAddressesKVStxs } from '../../../lib/store-crypto-address'
import { isAllNodesDisabledError, isAllNodesOfflineError } from '@/lib/nodes/utils/errors.js'
import { createSessionGuard } from '@/lib/accountSession'
import { logger } from '@/utils/devTools/logger'

const CONTACT_LIST_KEY = 'contact_list'
const UPDATE_TIMEOUT = 3 * 60 * 1000 // 3 min
const FAILED_FETCH_RETRY_TIMEOUT = 30 * 1000 // 30 s cooldown after failed contact-list reads
const SAVE_TIMEOUT = 30 * 1000 // 30 s
const MAXIMUM_ADDRESSES = 20 // maximum crypto addresses to fetch from KVS
const ADDRESS_VALID_TIMEOUT = 3 * 60 * 60 * 1000 // check crypto address from KVS consistency not often, than 3 hours

let bgTimer = null
let lastFailedFetchAt = 0
let isFetchingContacts = false

export default {
  /**
   * Resets module state.
   *
   * Contacts are not saved here: the account keys are already cleared at this point, so there is
   * nothing left to encrypt and sign with, and a throwing save would interrupt the cleanup of the
   * modules that follow. Edits are saved by the background sync instead.
   */
  reset: {
    root: true,
    handler(context) {
      clearInterval(bgTimer)
      lastFailedFetchAt = 0
      isFetchingContacts = false
      context.commit('reset')
    }
  },

  /** Starts background sync after login */
  afterLogin: {
    root: true,
    handler(context) {
      context.dispatch('startSync')
    }
  },

  /** Starts background sync after page reloads */
  rehydrate: {
    root: true,
    handler(context) {
      const passphrase = context.rootGetters.getPassPhrase
      if (passphrase) {
        context.dispatch('startSync')
      }
    }
  },

  /**
   * Fetches crypto addresses for the specified partner from KVS, and saves in state.list[payload.partner]
   * If user has many addresses for a single crypto, stores this inconsistency as well
   * @param {any} context Vuex action context
   * @param {{ crypto: string, partner: string }} payload partner address and the desired crypto, number of addresses to return (default: 1)
   * @returns {Promise<string>}
   */
  fetchAddress(context, payload) {
    if (!payload.records) payload.records = 1
    const crypto = isErc20(payload.crypto) ? Cryptos.ETH : payload.crypto

    const existingPartner = context.state.list[payload.partner]
    const existingAddress = existingPartner && existingPartner[crypto]
    const addressVerifyTimestamp = existingPartner && existingPartner[crypto + '_verifyTimestamp']

    // If we have already an address for `crypto` for `partner`, and it is fresh
    if (
      existingAddress &&
      addressVerifyTimestamp &&
      Date.now() - addressVerifyTimestamp < ADDRESS_VALID_TIMEOUT
    ) {
      if (payload.records > 1) {
        if (existingPartner[crypto + '_inconsistency']) {
          return Promise.resolve(existingPartner[crypto + '_inconsistency'])
        } else {
          return Promise.resolve([existingAddress])
        }
      } else {
        return Promise.resolve(existingAddress)
      }
    }

    const session = createSessionGuard()
    const key = `${crypto}:address`.toLowerCase()
    return admApi.getStored(key, payload.partner, MAXIMUM_ADDRESSES).then(
      (txs) => {
        if (!session.isActive()) return false

        if (Array.isArray(txs) && txs.length > 0) {
          const addresses = parseCryptoAddressesKVStxs(txs, crypto)
          if (addresses) {
            // Some address(es) is stored
            context.commit('address', { ...payload, crypto, address: addresses.mainAddress })
            if (addresses.addressesCount > 1) {
              context.commit('addresses_inconsistency', {
                ...payload,
                crypto,
                addresses: addresses.storedAddresses
              })
            }
            if (payload.records > 1) {
              return addresses.storedAddresses
            } else {
              return addresses.mainAddress
            }
          } else {
            if (payload.moreInfo) {
              return addresses
            } else {
              return false
            }
          }
        } else {
          return false // user has no address stored in KVS yet
        }
      },
      (error) => {
        logger.log(
          'partner-actions',
          'warn',
          `Failed to fetch ${crypto} address from KVS. Nothing saved in state.list[payload.partner]`,
          payload,
          error
        )

        if (isAllNodesOfflineError(error) || isAllNodesDisabledError(error)) {
          throw error
        }

        return false
      }
    )
  },

  /**
   * Retrieves contact list from the KVS
   * @param {any} context Vuex action context
   */
  fetchContactsList(context) {
    const now = Date.now()
    const lastUpdate = context.state.lastUpdate

    // Check if it's time to update or if a fetch is already in flight / cooling down after failure
    if (
      isFetchingContacts ||
      now - lastUpdate < UPDATE_TIMEOUT ||
      now - lastFailedFetchAt < FAILED_FETCH_RETRY_TIMEOUT
    ) {
      return
    }

    const session = createSessionGuard()
    isFetchingContacts = true

    return admApi
      .getStored(CONTACT_LIST_KEY, undefined, 1, {
        requireEncrypted: true,
        throwOnUnavailable: true
      })
      .then((cl) => {
        if (!session.isActive()) return
        if (cl !== null && (typeof cl !== 'object' || Array.isArray(cl))) {
          throw new Error('Invalid contact list payload')
        }
        lastFailedFetchAt = 0
        context.commit('contactList', cl)
      })
      .catch((err) => {
        if (session.isActive()) {
          lastFailedFetchAt = Date.now()
        }
        logger.log('partner-actions', 'warn', 'Failed to fetch contact list', err?.name || 'Error')
      })
      .finally(() => {
        isFetchingContacts = false
      })
  },

  /**
   * Saves contacts list to KVS
   * @param {any} context Vuex action context
   */
  saveContactsList(context) {
    const lastChange = context.state.lastChange

    // Do not broadcast a full overwrite before the existing on-chain contact list has been loaded
    if (!(context.state.lastUpdate > 0)) return

    // Check if it's time to save (and there are changes to save)
    if (!lastChange || Date.now() - lastChange < SAVE_TIMEOUT) return
    const session = createSessionGuard()
    // Setting `lastChange` to 0 guards against redundant call while save transaction is being processed
    context.state.lastChange = 0

    const contacts = Object.keys(context.state.list).reduce((map, uid) => {
      const item = context.state.list[uid]
      const builtInMeta = ADAMANT_CHATS_META[uid]

      if (builtInMeta && isUnchangedBuiltInPartner(item, builtInMeta)) {
        return map
      }

      map[uid] = { ...item }
      return map
    }, {})

    return admApi
      .storeValue(CONTACT_LIST_KEY, contacts, true)
      .then((response) => {
        if (!response.success) {
          logger.log('partner-actions', 'warn', 'Contacts list save was rejected')
        }
      })
      .catch((err) => {
        logger.log('partner-actions', 'warn', 'Failed to save contact list', err?.name || 'Error')
        // Re-mark state as dirty only if the same account session is still active
        if (session.isActive()) {
          context.state.lastChange = lastChange
        }
      })
  },

  /**
   * Starts contact list sync.
   * @param {any} context Vuex action context
   */
  startSync(context) {
    context.dispatch('fetchContactsList')

    clearInterval(bgTimer)
    bgTimer = setInterval(() => {
      context.dispatch('saveContactsList')
      context.dispatch('fetchContactsList')
    }, 1000)
  }
}

function isUnchangedBuiltInPartner(item, builtInMeta) {
  if (!item || typeof item !== 'object') {
    return false
  }

  const itemKeys = Object.keys(item)
  const metaKeys = Object.keys(builtInMeta)

  return (
    itemKeys.length === metaKeys.length &&
    itemKeys.every((key) => Object.is(item[key], builtInMeta[key]))
  )
}
