import * as admApi from './adamant-api'
import store from '@/store'
import { Cryptos, isErc20 } from './constants'
import { vueBus } from '@/lib/vueBus'
import { uniqueCaseInsensitiveArray, isStringEqualCI } from '@/lib/textHelpers'
import validateAddress from './validateAddress'
import { createSessionGuard } from '@/lib/accountSession'

let queue = {}
let stored = []

// Clear this on logout to store new values after re-login
export function resetKVSAddresses() {
  queue = {}
  stored = []
}

export function storeCryptoAddress(crypto, address) {
  if (!queue[crypto] && !stored.includes(crypto)) {
    queue[crypto] = address
  }
}

export function flushCryptoAddresses() {
  if (!admApi.isReady()) return

  const session = createSessionGuard()

  Object.keys(queue).forEach((crypto) => {
    const address = queue[crypto]
    admApi.storeCryptoAddress(crypto, address).then((success) => {
      if (!session.isActive()) return
      if (success) {
        delete queue[crypto]
        stored.push(crypto)
      }
    })
  })
}

/**
 * Parses KVS transactions for crypto addresses.
 * Rejects entries whose value is not a valid address for `crypto` when specified.
 * @param {Array} txs verified KVS transactions
 * @param {string} [crypto] target crypto symbol
 * @returns object for stored addresses
 */
export function parseCryptoAddressesKVStxs(txs, crypto) {
  if (!Array.isArray(txs) || txs.length === 0) return null

  const storedAddresses = uniqueCaseInsensitiveArray(
    txs
      .map((tx) => tx?.asset?.state?.value)
      .filter((value) => {
        if (typeof value !== 'string' || value.length === 0) return false
        if (crypto && !validateAddress(crypto, value)) return false
        return true
      })
  )

  if (storedAddresses.length === 0) return null

  return {
    storedAddresses,
    addressesCount: storedAddresses.length,
    mainAddress: storedAddresses[0]
  }
}

/**
 * Validates if crypto addresses, stored in KVS are consistent; emits warningOnAddressDialog if they're not consistent
 * @returns nothing
 */
export function validateStoredCryptoAddresses() {
  if (!admApi.isReady() || store.state.adm.addressesValidated || store.getters.isAccountNew())
    return

  function skip(crypto) {
    return isErc20(crypto) || crypto === 'ADM'
  }

  const session = createSessionGuard()

  // Retrieve and store user's public crypto addresses
  Object.keys(Cryptos).forEach((crypto) => {
    if (skip(crypto)) return

    const address = store.state[crypto.toLowerCase()].address

    if (address) {
      if (!store.state.adm.validatedCryptos[crypto]) {
        const key = `${crypto.toLowerCase()}:address`

        admApi
          .getStored(key, store.state.address, 20, { throwOnUnavailable: true })
          .then((txs) => {
            if (!session.isActive()) return
            // It may be empty array: no addresses stored yet for this crypto
            if (txs) {
              let validateInfo = parseCryptoAddressesKVStxs(txs, crypto)

              if (validateInfo) {
                // Some address(es) is stored
                validateInfo.isSomeAddressStored = true
                validateInfo.isMainAddressValid = isStringEqualCI(validateInfo.mainAddress, address)
              } else {
                // No addresses stored yet for this crypto
                validateInfo = {
                  isSomeAddressStored: false
                }
              }

              store.state.adm.validatedCryptos[crypto] = validateInfo
            }
          })
          .catch(() => {
            // Keep unvalidated so the check retries on the next cycle when nodes recover.
          })
      }
    }
  })

  // Verify that stored public crypto addresses are valid

  let isAllValidated = true
  const validateSummary = {
    isAllRight: true,
    wrongCoins: [],
    manyAddressesCoins: []
  }

  for (const crypto of Object.keys(Cryptos)) {
    if (skip(crypto)) continue

    const validateInfo = store.state.adm.validatedCryptos[crypto]

    // Wait while we retrieve public addresses for all cryptos
    if (!validateInfo) {
      isAllValidated = false
      break
    }

    // If no public public address for some crypto is stored, skip it
    if (!validateInfo.isSomeAddressStored) continue

    if (!validateInfo.isMainAddressValid) {
      validateSummary.isAllRight = false
      validateSummary.isWrongAddress = true
      validateSummary.wrongCoin = crypto
      validateSummary.wrongCoins.push(crypto)
      validateSummary.correctAddress = store.state[crypto.toLowerCase()].address
      validateSummary.storedAddress = validateInfo.mainAddress
    }

    if (validateInfo.addressesCount > 1) {
      validateSummary.isAllRight = false
      validateSummary.isManyAddresses = true
      validateSummary.manyAddressesCoin = crypto
      validateSummary.manyAddressesCoins.push(crypto)
      validateSummary.manyAddresses = validateInfo.storedAddresses
    }
  }

  // Set a flag that we finished with crypto addresses validation
  // And show warning dialog, if noticed that something is wrong with them
  if (isAllValidated) {
    store.state.adm.validatedCryptos.summary = validateSummary
    store.state.adm.addressesValidated = true

    if (!store.state.options.suppressWarningOnAddressesNotification) {
      vueBus.emit('warningOnAddressDialog', validateSummary)
    }
  }
}
