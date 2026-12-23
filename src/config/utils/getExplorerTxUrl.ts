import config from '../index'

/**
 * Returns external transaction info explorer URL.
 *
 * @param {string} crypto like 'adm' or 'eth'
 * @param {string} transactionId ID (hash) of the transaction to explorer
 * @returns {string} URL to the transaction details page
 */
export function getExplorerTxUrl(crypto: string, transactionId: string): string {
  const entry = config[crypto.toLowerCase()]
  const explorerUrl = entry?.explorerTx

  if (!explorerUrl || typeof transactionId !== 'string' || !transactionId.trim()) {
    return ''
  }

  const data = { ID: encodeURIComponent(transactionId.trim()) }
  return explorerUrl.replace(/\${([a-zA-Z_]+?)}/g, (_: string, key: keyof typeof data) => data[key])
}
