import BtcBaseApi, { resolveVerifiedUtxoValue } from './btc-base-api'
import { Buffer } from 'buffer'
import { Cryptos } from '../constants'
import { BigNumber } from '../bignumber'
import * as bitcoin from 'bitcoinjs-lib'
import { ECPairFactory } from 'ecpair'
import * as tinysecp from 'tiny-secp256k1'
import { convertToBigIntSmallestUnit } from './bitcoin-utils'
import { dogeIndexer } from '../../lib/nodes'

const ECPairAPI = ECPairFactory(tinysecp)

const POST_CONFIG = {
  headers: {
    'Content-Type': 'application/x-www-form-urlencoded'
  }
}

export const CHUNK_SIZE = 20
export const NB_BLOCKS = 5 // Number of last blocks

export default class DogeApi extends BtcBaseApi {
  constructor(passphrase) {
    super(Cryptos.DOGE, passphrase)
  }

  /**
   * @override
   */
  getBalance() {
    return this._get(`/api/addr/${this.address}/balance`).then(
      (balance) => Number(balance) / this.multiplier
    )
  }

  async getFeePerByte() {
    const lastBlocksFee = await this._get(`/api/utils/estimatefee?nbBlocks=${NB_BLOCKS}`)
    return lastBlocksFee[NB_BLOCKS] / 1024
  }

  /** @override */
  async buildTransaction(address, amount, unspents, fee) {
    const localAmount = convertToBigIntSmallestUnit(amount, this.multiplier)
    const heldFee = convertToBigIntSmallestUnit(fee, this.multiplier)

    if (localAmount <= 0n) {
      throw new RangeError('Transaction amount must be positive')
    }
    if (heldFee <= 0n) {
      throw new RangeError('Transaction fee must be positive')
    }

    const psbt = new bitcoin.Psbt({
      network: this._network
    })
    psbt.setVersion(1)

    const target = localAmount + heldFee
    let transferAmount = 0n
    let inputsCount = 0

    for (const tx of unspents) {
      if (transferAmount >= target) {
        break
      }

      const verifiedAmount = resolveVerifiedUtxoValue(tx)
      const buffer = Buffer.from(tx.txHex, 'hex')
      psbt.addInput({
        hash: tx.txid,
        index: tx.vout,
        nonWitnessUtxo: buffer
      })
      transferAmount += verifiedAmount
      inputsCount++
    }

    if (transferAmount < target) {
      throw new Error('Insufficient verified UTXO balance for amount and fee')
    }

    psbt.addOutput({
      address,
      value: localAmount
    })

    let totalOutputs = localAmount
    let outputsCount = 1

    // This is a necessary step
    // If we'll not add a difference to output, it will burn in hell
    const difference = transferAmount - localAmount - heldFee
    if (difference > 0n) {
      psbt.addOutput({
        address: this._address,
        value: difference
      })
      totalOutputs += difference
      outputsCount++
    }

    if (transferAmount - totalOutputs !== heldFee) {
      throw new Error('Transaction fee invariant violated before signing')
    }

    // `setMaximumFeeRate` takes satoshis per vByte, NOT total satoshis.
    // Compute a tight sat/vB ceiling from the exact verified fee and conservative min tx size.
    const estimatedMinBytes = Math.max(180, inputsCount * 140 + outputsCount * 31 + 10)
    const maxFeeRateSatPerByte = Math.max(
      5000,
      Math.ceil((Number(heldFee) / estimatedMinBytes) * 1.25)
    )
    psbt.setMaximumFeeRate(maxFeeRateSatPerByte)

    for (let i = 0; i < inputsCount; ++i) {
      psbt.signInput(i, this._keyPair)
      psbt.validateSignaturesOfInput(i, this._validator)
    }

    psbt.finalizeAllInputs()
    const tx = psbt.extractTransaction()

    return tx.toHex()
  }

  /** @override */
  sendTransaction(txHex) {
    return this._post('/api/tx/send', { rawtx: txHex }).then((res) => res.txid)
  }

  /** @override */
  getTransaction(txid) {
    return this._get(`/api/tx/${txid}`).then((tx) => this._mapTransaction(tx))
  }

  /** @override */
  async getTransactionHex(txid) {
    const { rawtx } = await this._get(`/api/rawtx/${txid}`)
    return rawtx
  }

  /** @override */
  getTransactions({ from = 0, to = from + CHUNK_SIZE }) {
    return this._get(`/api/addrs/${this.address}/txs`, { from, to }).then((resp) =>
      this._mapHistoryPage(resp, to)
    )
  }

  /**
   * Same as `getTransactions`, but on the indexer a history session is pinned to:
   * an offset is only meaningful within one node's list
   *
   * @param {import('@/lib/nodes/doge-indexer/DogeIndexerClient').DogeIndexerHistorySession} session
   */
  getTransactionsVia(session, { from = 0, to = from + CHUNK_SIZE }) {
    return session
      .get(`/api/addrs/${this.address}/txs`, { from, to })
      .then((resp) => this._mapHistoryPage(resp, to))
  }

  _mapHistoryPage(resp, to) {
    return {
      ...resp,
      hasMore: to < resp.totalItems,
      items: resp.items.map((tx) => this._mapTransaction(tx))
    }
  }

  /** @override */
  getUnspents() {
    return this._get(`/api/addr/${this.address}/utxo?noCache=1`).then((unspents) => {
      return unspents.map((tx) => ({
        ...tx,
        amount: new BigNumber(tx.amount)
          .times(this.multiplier)
          .integerValue(BigNumber.ROUND_DOWN)
          .toFixed(0)
      }))
    })
  }

  /** Executes a GET request to the DOGE API */
  _get(url, params) {
    return dogeIndexer
      .useClient((client) => client.get(url, { params }))
      .then((response) => response.data)
  }

  /** Executes a POST request to the DOGE API */
  _post(url, data) {
    return dogeIndexer
      .useClient((client) => client.post(url, data, POST_CONFIG))
      .then((response) => response.data)
  }

  _validator(pubkey, msghash, signature) {
    return ECPairAPI.fromPublicKey(pubkey).verify(msghash, signature)
  }
}
