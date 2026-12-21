import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync } from '@scure/bip39'
import * as web3Utils from 'web3-utils'
import { privateKeyToAccount } from 'web3-eth-accounts'
import BigNumber from 'bignumber.js'
import cache from '@/store/cache.js'

const HD_KEY_PATH = "m/44'/60'/3'/1/0"

/**
 * Converts Wei amount to Ether.
 * @param {string | number} wei Wei amount
 */
export function toEther(wei) {
  return web3Utils.fromWei(String(wei), 'ether')
}

/**
 * Converts Ether amount to Wei.
 * @param {string | number} eth Ether amount
 */
export function toWei(eth, unit = 'ether') {
  return web3Utils.toWei(String(eth), unit)
}

/**
 * Generates a ETH account from the passphrase specified.
 * bip39.mnemonicToSeedSync is time consuming, so we use cached value, if possible
 * @param {string} passphrase user-defined passphrase
 * @returns {{address: string, privateKey: string}}
 */
export function getAccountFromPassphrase(passphrase, api, { cacheSeed = true } = {}) {
  const seed = cacheSeed ? cache.mnemonicToSeedSync(passphrase) : mnemonicToSeedSync(passphrase)
  let derivedPrivateKey

  try {
    derivedPrivateKey = HDKey.fromMasterSeed(seed).derive(HD_KEY_PATH).privateKey

    if (!derivedPrivateKey) {
      throw new Error(`Failed to derive an Ethereum private key at ${HD_KEY_PATH}`)
    }

    const privateKey = web3Utils.bytesToHex(derivedPrivateKey)
    // web3Account is for user wallet; We don't need it, when exporting a private key
    const web3Account = api ? privateKeyToAccount(privateKey) : undefined

    return {
      web3Account,
      address: web3Account ? web3Account.address : undefined,
      privateKey
    }
  } finally {
    if (derivedPrivateKey instanceof Uint8Array) {
      derivedPrivateKey.fill(0)
    }
    if (!cacheSeed && seed instanceof Uint8Array) {
      seed.fill(0)
    }
  }
}

/**
 * Calculates Tx fee in ETH (not in wei) based on gas price and used gas.
 * @param {string|number} gasUsed used gas, generally number, i. e., 51823
 * @param {string|number} gasPrice gas price in wei. May be string, hex or dec number, i. e., "0x342770c00" (14000000000 wei)
 * @returns {string} fee in ETH
 */
export function calculateFee(gasUsed, gasPrice) {
  // After London hardfork we may not receive gasPrice. Still we change gasPrice to effectiveGasPrice where it's possible
  if (!gasPrice) return '0'
  const gas = new BigNumber(String(gasUsed), 10)
  const price = new BigNumber(String(gasPrice), 10)
  if (!gas.isFinite() || !price.isFinite() || gas.isNegative() || price.isNegative()) return '0'
  const fee = gas.times(price).integerValue(BigNumber.ROUND_DOWN).toFixed(0)
  return toEther(fee)
}

/**
 * Transforms amount in token to sats.
 * Used for ERC20 tokens. I. e., 1.00035 RES = 100035 res-sats.
 * @param {string|number} amount value in token
 * @param {string|number} decimals decimal places for token's contract
 * @returns {string} value in sats
 */
export function toWhole(amount, decimals) {
  const numericDecimals = Number(decimals)
  if (!Number.isInteger(numericDecimals) || numericDecimals < 0) {
    throw new RangeError(`Invalid token decimals: ${decimals}`)
  }

  const parsedAmount = new BigNumber(String(amount))
  if (!parsedAmount.isFinite() || parsedAmount.isNegative()) {
    throw new RangeError(`Invalid token amount: ${amount}`)
  }

  return parsedAmount
    .times(new BigNumber(10).pow(numericDecimals))
    .integerValue(BigNumber.ROUND_DOWN)
    .toFixed(0)
}

/**
 * Transforms amount in token-sats to token.
 * Used for ERC20 tokens. I. e., 100035 res-sats = 1.00035 RES.
 * @param {string|number|bigint} amount value in sats
 * @param {string|number} decimals decimal places for token's contract
 * @param {string} separator decimal separator sign
 * @returns {string} value in token
 */
export function toFraction(amount, decimals, separator = '.') {
  const numericDecimals = Number(decimals)
  const parsedAmount = new BigNumber(String(amount))
  if (!parsedAmount.isFinite()) {
    return '0'
  }

  const formatted = parsedAmount.div(new BigNumber(10).pow(numericDecimals)).toFixed()
  return separator === '.' ? formatted : formatted.replace('.', separator)
}

/**
 * Calculates reliable value by adding percentage margin and optional increase
 * @param {number|string|BigNumber} baseValue base value (gasLimit or gasPrice)
 * @param {number} reliabilityPercent percentage to add (e.g., 10 for 10%)
 * @param {boolean} [applyIncrease] whether to apply the increase fee
 * @param {number} [increasePercent] additional percentage for increased fee (e.g., 50 for 50%)
 * @returns {BigNumber} value with reliability margin (and optional increase) as BigNumber
 */
export function calculateReliableValue(
  baseValue,
  reliabilityPercent,
  applyIncrease,
  increasePercent
) {
  let result = BigNumber(baseValue).times(1 + reliabilityPercent / 100)

  if (applyIncrease) {
    result = result.times(1 + increasePercent / 100)
  }

  return result
}
