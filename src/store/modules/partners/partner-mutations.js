import { resetState } from '../../../lib/reset-state'
import { Cryptos } from '../../../lib/constants'
import validateAddress from '../../../lib/validateAddress'
import initialState from './partners-state'

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export default {
  /** Resets module state */
  reset(state) {
    resetState(state, initialState())
  },

  /**
   * Sets partner display name
   * @param {object} state current state
   * @param {{partner: string, displayName: string, persist?: boolean}} payload partner address and display name
   */
  displayName(state, { partner, displayName, persist = true }) {
    if (UNSAFE_OBJECT_KEYS.has(partner)) return

    if (persist === false) {
      if (!state.transientNames || typeof state.transientNames !== 'object') {
        state.transientNames = {}
      }
      state.transientNames[partner] = displayName
      return
    }

    if (Object.prototype.hasOwnProperty.call(state.list, partner)) {
      state.list[partner].displayName = displayName
    } else {
      // if partner is not in the list, add
      state.list[partner] = { displayName }
    }
    if (
      state.transientNames &&
      Object.prototype.hasOwnProperty.call(state.transientNames, partner)
    ) {
      delete state.transientNames[partner]
    }
    state.lastChange = Date.now()
  },

  /**
   * Sets partner address for the specified crypto
   * @param {object} state current state
   * @param {{partner: string, crypto: string, address: string}} payload partner ADM address, crypto and crypto address
   */
  address(state, payload) {
    if (UNSAFE_OBJECT_KEYS.has(payload.partner)) return

    state.list[payload.partner] = Object.assign({}, state.list[payload.partner], {
      [payload.crypto]: payload.address
    })
    state.list[payload.partner] = Object.assign({}, state.list[payload.partner], {
      [payload.crypto + '_verifyTimestamp']: Date.now()
    })
  },

  /**
   * Sets partner addresses for the specified crypto
   * It's bad thing: user must have only one address in KVS for each crypto
   * @param {object} state current state
   * @param {{partner: string, crypto: string, addresses: array}} payload partner ADM address, crypto and array of crypto addresses
   */
  addresses_inconsistency(state, payload) {
    if (UNSAFE_OBJECT_KEYS.has(payload.partner)) return

    state.list[payload.partner] = Object.assign({}, state.list[payload.partner], {
      [payload.crypto + '_inconsistency']: payload.addresses
    })
  },

  /**
   * Sets contact list data, retrieved from encrypted KVS.
   * Only allowlisted safe metadata (`displayName`) is accepted; crypto addresses and verification
   * timestamps must always come from verified per-crypto KVS records.
   * @param {object} state current state
   * @param {Object.<string, {displayName?: string}>} contacts contacts list
   */
  contactList(state, contacts) {
    if (contacts && typeof contacts === 'object' && !Array.isArray(contacts)) {
      Object.keys(contacts).forEach((uid) => {
        if (UNSAFE_OBJECT_KEYS.has(uid) || !validateAddress(Cryptos.ADM, uid)) {
          return
        }

        const entry = contacts[uid]
        if (!entry || typeof entry !== 'object') {
          return
        }

        if (typeof entry.displayName === 'string') {
          state.list[uid] = Object.assign({}, state.list[uid], {
            displayName: entry.displayName
          })
          if (
            state.transientNames &&
            Object.prototype.hasOwnProperty.call(state.transientNames, uid)
          ) {
            delete state.transientNames[uid]
          }
        }
      })
    }
    state.lastUpdate = Date.now()
  }
}
