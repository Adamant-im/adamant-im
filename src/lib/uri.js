import { isAddress as isEthAddress, isHexStrict } from 'web3-validator'
import process from 'process'
import { Cryptos, CryptosInfo } from './constants'

/**
 * Get an ADAMANT URI from the address bar or argv[]
 * Complies with AIP-2, AIP-8, AIP-9
 * @returns {string}
 */
export function getAddressBarURI() {
  let aip2 = ''

  if (process.env.IS_ELECTRON) {
    const args = process.argv
    aip2 = args.find((v) => /^adm:U[0-9]{6,}/.test(v)) || ''
  }

  return aip2 || document.URL
}

const FORBIDDEN_QUERY_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const safeDecodeParam = (rawValue) => {
  const normalized = rawValue.includes('+') ? rawValue.replace(/\+/g, ' ') : rawValue
  try {
    return window.decodeURIComponent(normalized)
  } catch {
    return normalized
  }
}

const formQueryParamsObject = (query) => {
  const accum = Object.create(null)
  for (const param of query.split('&')) {
    const eqIndex = param.indexOf('=')
    if (eqIndex <= 0) continue
    const rawKey = param.slice(0, eqIndex)
    const rawValue = param.slice(eqIndex + 1)
    if (!rawKey || !rawValue || FORBIDDEN_QUERY_KEYS.has(rawKey)) continue
    accum[rawKey] = safeDecodeParam(rawValue)
  }
  return accum
}

/**
 * Parse info from an URI
 * @param {string} uri URI. Default is address bar or argv[].
 * @returns {
 *   {
 *     address: string,
 *     crypto: string,
 *     params: Object<string, string>,
 *     protocol: string
 *   }
 * }
 */
export function parseURI(uri = getAddressBarURI()) {
  return parseURIasAIP(uri)
}

/**
 * Parse info from an URI containing a cryptocurrency address
 * Complies with AIP-2, AIP-8, AIP-9
 * Sample: https://msg.adamant.im?address=U9821606738809290000&label=John+Doe&amount=1.12&message=Buy+a+beer
 * @param {string} URI
 * @returns {
 *   {
 *     address: string,
 *     crypto: string,
 *     params: Object<string, string>,
 *     protocol: string
 *   }
 * }
 */
export function parseURIasAIP(uri = getAddressBarURI()) {
  const [origin, query = ''] = uri.split('?')
  let address
  let crypto = ''
  let params = Object.create(null)
  let protocol = ''

  if (query) params = formQueryParamsObject(query)

  if (origin.includes(':')) {
    ;[protocol, address] = origin.split(':')
    if (protocol === 'ethereum') {
      crypto = Cryptos.ETH
    } else if (/^https?$/.test(protocol) || /^app$/.test(protocol)) {
      crypto = Cryptos.ADM
      address = params.address
      delete params.address
    } else if (Object.prototype.hasOwnProperty.call(Cryptos, protocol.toUpperCase())) {
      crypto = protocol.toUpperCase()
    }
  } else {
    address = origin

    for (const [symbol, { regexAddress }] of Object.entries(CryptosInfo)) {
      // Address patterns come from the pinned adamant-wallets specification, not user input.
      // eslint-disable-next-line security/detect-non-literal-regexp
      if (new RegExp(regexAddress).test(address)) {
        crypto = symbol
      }
    }

    if (isHexStrict(address) && isEthAddress(address)) {
      crypto = Cryptos.ETH
    }
  }

  return { address, crypto, params, protocol }
}

/**
 * Generate a cryptocurrency URI
 * Complies with AIP-8, AIP-9
 * @param {string} address Cryptocurrency address
 * @param {string} name ADAMANT contact name
 * @returns {string}
 */
export function generateURI(crypto = Cryptos.ADM, address, name = '') {
  if (crypto === Cryptos.ADM) {
    const label = name ? '&label=' + window.encodeURIComponent(name) : ''
    let hostname = window.location.origin
    if (!hostname.startsWith('http')) {
      hostname = 'https://msg.adamant.im'
    }
    return `${hostname}?address=${address}${label}`
  }

  // The wallet specification spells this `qqPrefix`. Reading `qrPrefix` here silently produced
  // `undefined` for every coin, so QR codes and share links carried a bare address with no URI
  // scheme and external wallets could not recognize them as payment URIs.
  const { qqPrefix } = CryptosInfo[crypto]
  if (qqPrefix) {
    return `${qqPrefix}:${address}`
  } else {
    return address
  }
}

export function isTorMode() {
  if (import.meta.env?.MODE === 'tor') {
    return true
  }

  try {
    return typeof window !== 'undefined' && window.location?.hostname?.endsWith('.onion')
  } catch {
    return false
  }
}

/**
 * Replaces https://adamant.im URI to tor-website when running in Tor build mode or on a .onion host
 * @param {string} str String, that may contain https://adamant.im URI
 * @returns {string}
 */
export function websiteUriToOnion(str) {
  if (isTorMode()) {
    str = str.replace(
      'https://adamant.im',
      'http://adamantim24okpwfr4wxjgsh6vtw4odoiabhsfaqaktnfqzrjrspjuid.onion'
    )
  }

  return str
}
