import config from '../index'

/**
 * Returns explorer crypto address URL.
 *
 * @param {string} crypto like 'adm' or 'eth'
 * @param {string} address Crypto address
 */
export function getExplorerAddressUrl(crypto: string, address: string): string {
  const entry = config[crypto.toLowerCase()]
  const explorerAddress = entry?.explorerAddress

  if (!explorerAddress || typeof address !== 'string' || !address.trim()) {
    return ''
  }

  const data = { ID: encodeURIComponent(address.trim()) }

  return explorerAddress.replace(
    /\${([a-zA-Z_]+?)}/g,
    (_: string, key: keyof typeof data) => data[key]
  )
}
