import { isAddress as isEthAddress, isHexStrict } from 'web3-validator'
import { isValidAddress as isValidBitcoinFamilyAddress } from './bitcoin/bitcoin-utils'
import { Cryptos, CryptosInfo, CryptoSymbol, isEthBased } from './constants'

const MAX_ADM_UINT64 = 18446744073709551615n
const ADM_ADDRESS_PATTERN = /^U([0-9]{6,20})$/
const BITCOIN_FAMILY_CRYPTOS = new Set<string>([Cryptos.BTC, Cryptos.DOGE, Cryptos.DASH])

/**
 * Checks address validity for a specified `crypto`.
 * Fails closed (`false`) for unknown crypto symbols.
 *
 * @param crypto - like 'ADM' or 'ETH'
 * @param address - value to check
 * @returns Returns `true` if address is valid, `false` otherwise
 */
export default function validateAddress(crypto: CryptoSymbol, address: string) {
  if (typeof address !== 'string' || address.length === 0) {
    return false
  }

  if (isEthBased(crypto)) {
    return isHexStrict(address) && isEthAddress(address)
  }

  if (BITCOIN_FAMILY_CRYPTOS.has(crypto)) {
    return isValidBitcoinFamilyAddress(address, crypto)
  }

  if (crypto === Cryptos.ADM) {
    const match = ADM_ADDRESS_PATTERN.exec(address)
    if (!match) {
      return false
    }

    return BigInt(match[1]) <= MAX_ADM_UINT64
  }

  if (Object.prototype.hasOwnProperty.call(CryptosInfo, crypto)) {
    const { regexAddress } = CryptosInfo[crypto]
    if (regexAddress) {
      // Address patterns come from the pinned adamant-wallets specification, not user input.
      // eslint-disable-next-line security/detect-non-literal-regexp
      return new RegExp(regexAddress).test(address)
    }
  }

  return false
}
