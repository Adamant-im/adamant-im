import * as bitcoin from 'bitcoinjs-lib'
import { BigNumber } from '@/lib/bignumber'
import { Cryptos } from '@/lib/constants'
import networks from './networks'

const toRoundedDownIntegerString = (amount, multiplier) => {
  return new BigNumber(amount).times(multiplier).decimalPlaces(0, BigNumber.ROUND_DOWN).toFixed(0)
}

/**
 * Checks if the supplied string is a valid Bitcoin-family address (Base58Check / Bech32)
 * for the given coin network.
 * @param {string} address address to check
 * @param {string} [crypto] coin symbol (BTC, DOGE, DASH)
 * @returns {boolean}
 */
export function isValidAddress(address, crypto = Cryptos.BTC) {
  if (typeof address !== 'string' || address.length === 0) {
    return false
  }

  const network = networks[crypto]
  if (!network) {
    return false
  }

  try {
    bitcoin.address.toOutputScript(address, network)
  } catch {
    return false
  }

  return true
}

export function convertToSmallestUnit(amount, multiplier) {
  return Number(toRoundedDownIntegerString(amount, multiplier))
}

export function convertToBigIntSmallestUnit(amount, multiplier) {
  return BigInt(toRoundedDownIntegerString(amount, multiplier))
}
