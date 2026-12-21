import BtcBaseApi from './btc-base-api'
import { Cryptos } from '../constants'
import { dash, MAX_DASH_HISTORY_TX_IDS, MAX_DASH_RPC_BATCH_SIZE } from '@/lib/nodes/dash'

class DashApiError extends Error {
  constructor(method, error) {
    super(
      error?.message ? `Dash API returned an error: ${error.message}` : 'Dash API returned an error'
    )

    this.code = 'DASH_API'
    this.jsonMethod = method
    this.details = error

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, DashApiError)
    }
  }
}

export default class DashApi extends BtcBaseApi {
  constructor(passphrase) {
    super(Cryptos.DASH, passphrase)
  }

  /**
   * @override
   */
  getBalance() {
    return this._invoke('getaddressbalance', [this.address]).then(
      (result) => Number(result.balance) / this.multiplier
    )
  }

  /** @override */
  sendTransaction(txHex) {
    return this._invoke('sendrawtransaction', [txHex])
  }

  /** @override */
  getTransaction(txid) {
    return this._invoke('getrawtransaction', [txid, true]).then((result) =>
      this._mapTransaction(result)
    )
  }

  /** @override */
  getTransactionHex(txid) {
    return this._invoke('getrawtransaction', [txid, false])
  }

  /** @override */
  getTransactions(options = {}) {
    return this._invoke('getaddresstxids', [this._address]).then((txids) => {
      const excludes = new Set(Array.isArray(options?.excludes) ? options.excludes : [])
      const rawLimit = options?.limit
      const limit =
        Number.isInteger(rawLimit) && rawLimit > 0
          ? Math.min(rawLimit, MAX_DASH_HISTORY_TX_IDS)
          : MAX_DASH_HISTORY_TX_IDS
      const remaining = (Array.isArray(txids) ? txids : []).filter((x) => !excludes.has(x))
      const hasMore = remaining.length > limit
      const pageTxIds = remaining.slice(-limit)
      const calls = pageTxIds.map((x) => ({
        method: 'getrawtransaction',
        params: [x, true]
      }))
      return this._invokeMany(calls).then((results) => ({
        hasMore,
        items: results
          .filter((x) => !x.error && x.result)
          .map((x) => this._mapTransaction(x.result))
      }))
    })
  }

  /** @override */
  getUnspents() {
    return this._invoke('getaddressutxos', [this.address]).then((result) => {
      if (!Array.isArray(result)) return []

      return result.map((x) => ({
        txid: x.txid,
        amount: x.satoshis,
        vout: x.outputIndex
      }))
    })
  }

  /** @override */
  _mapTransaction(tx) {
    return super._mapTransaction({
      ...tx,
      vin: tx.vin.map((x) => ({ ...x, addr: x.address }))
    })
  }

  /**
   * Invokes DASH JSON-RPC method.
   * @param {string} method method name
   * @param {object | Array<any>} params method params
   * @returns {Promise<any>} method result
   */
  _invoke(method, params) {
    return dash
      .useClient((client) =>
        client.post('/', { method, params }).catch((error) => {
          // Dash Core returns JSON-RPC errors (e.g. -5 tx not found, -26 dust) with HTTP 500.
          // Unwrap valid JSON-RPC error payloads here so `requestWithRetry` does not treat a
          // healthy node's RPC rejection as a 5xx node outage.
          const rpcError = error?.response?.data?.error
          if (rpcError && Number.isInteger(rpcError.code)) {
            return { data: { error: rpcError } }
          }
          throw error
        })
      )
      .then(({ data }) => {
        if (data.error) throw new DashApiError(method, data.error)
        return data.result
      })
  }

  async _invokeMany(calls) {
    if (!Array.isArray(calls) || calls.length === 0) {
      return []
    }

    if (calls.length <= MAX_DASH_RPC_BATCH_SIZE) {
      const response = await dash.useClient((client) => client.post('/', calls))
      return Array.isArray(response?.data) ? response.data : []
    }

    const combined = []
    for (let i = 0; i < calls.length; i += MAX_DASH_RPC_BATCH_SIZE) {
      const chunk = calls.slice(i, i + MAX_DASH_RPC_BATCH_SIZE)
      const response = await dash.useClient((client) => client.post('/', chunk))
      if (Array.isArray(response?.data)) {
        combined.push(...response.data)
      }
    }

    return combined
  }
}
