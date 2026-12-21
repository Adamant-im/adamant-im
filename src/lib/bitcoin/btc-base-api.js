import * as bitcoin from 'bitcoinjs-lib'
import { sha256 } from '@noble/hashes/sha2.js'
import BigNumber from 'bignumber.js'
import { Buffer } from 'buffer'

import networks from './networks'
import { CryptosInfo } from '../constants'
import { convertToBigIntSmallestUnit } from './bitcoin-utils'

import { ECPairFactory } from 'ecpair'
import * as tinysecp from 'tiny-secp256k1'

const ECPairAPI = ECPairFactory(tinysecp)

const getUnique = (values) => {
  const map = values.reduce((m, v) => {
    m[v] = 1
    return m
  }, {})
  return Object.keys(map)
}

export function getAccount(crypto, passphrase) {
  const network = networks[crypto]
  const pwHash = sha256(Buffer.from(passphrase))
  const keyPair = ECPairAPI.fromPrivateKey(pwHash, { network })

  return {
    network,
    keyPair,
    address: bitcoin.payments.p2pkh({ pubkey: keyPair.publicKey, network }).address
  }
}

/**
 * Extracts and verifies a UTXO's actual output value directly from its raw transaction hex
 * instead of trusting the indexer-reported `tx.amount` field.
 */
export function resolveVerifiedUtxoValue(tx) {
  if (!tx || typeof tx.txHex !== 'string' || tx.txHex.length === 0) {
    throw new Error(`Missing raw transaction hex for UTXO ${tx?.txid ?? 'unknown'}`)
  }

  const prevTx = bitcoin.Transaction.fromHex(tx.txHex)

  if (typeof tx.txid === 'string' && tx.txid.length > 0 && prevTx.getId() !== tx.txid) {
    throw new Error(`UTXO txHex hash mismatch: expected ${tx.txid}, got ${prevTx.getId()}`)
  }

  const voutIndex = Number(tx.vout)
  if (!Number.isInteger(voutIndex) || voutIndex < 0 || voutIndex >= prevTx.outs.length) {
    throw new Error(`UTXO vout ${tx.vout} out of bounds for transaction ${prevTx.getId()}`)
  }

  return BigInt(prevTx.outs[voutIndex].value)
}

export default class BtcBaseApi {
  constructor(crypto, passphrase) {
    const account = getAccount(crypto, passphrase)

    this._network = account.network
    this._keyPair = account.keyPair
    this._address = account.address
    this._crypto = crypto
  }

  get multiplier() {
    return 1e8
  }

  get address() {
    return this._address
  }

  /** Fee for sending tokens */
  getFee() {
    return CryptosInfo[this._crypto].fixedFee
  }

  /**
   * Retrieves current balance
   * @abstract
   * @returns {Promise<number>}
   */
  getBalance() {
    return Promise.resolve(0)
  }

  /**
   * Creates a transfer transaction hex and ID
   * @param {string} address receiver address
   * @param {number} amount amount to transfer (coins, not satoshis)
   * @param {number} fee transaction fee (coins, not satoshis)
   * @returns {Promise<{hex: string, txid: string}>}
   */
  async createTransaction(address = '', amount = 0, fee) {
    const unspents = await this.getUnspents()

    // populate unspents with full transaction in HEX
    for (const unspent of unspents) {
      unspent.txHex = await this.getTransactionHex(unspent.txid)
    }

    const hex = await this.buildTransaction(address, amount, unspents, fee)

    const firstHash = sha256(Buffer.from(hex, 'hex'))
    const txid = Buffer.from(sha256(firstHash)).reverse().toString('hex')

    return { hex, txid }
  }

  /**
   * Broadcasts the specified transaction to the network.
   * @abstract
   * @param {string} txHex raw transaction as a HEX literal
   */
  sendTransaction(_txHex) {
    return Promise.resolve('')
  }

  /**
   * Retrieves transaction details
   * @abstract
   * @param {*} txid transaction ID
   * @returns {Promise<object>}
   */
  getTransaction(_txid) {
    return Promise.resolve(null)
  }

  getTransactionHex(_txid) {
    return Promise.resolve(null)
  }

  /**
   * Retrieves transactions for the specified address
   * @abstract
   * @param {any} options crypto-specific options
   * @returns {Promise<{hasMore: boolean, items: Array}>}
   */
  getTransactions(_options) {
    return Promise.resolve({ hasMore: false, items: [] })
  }

  /**
   * Retrieves unspents (UTXO)
   * @abstract
   * @returns {Promise<Array<{txid: string, vout: number, amount: number}>>}
   */
  getUnspents() {
    return Promise.resolve([])
  }

  /**
   * Creates a raw BTC-based transaction as a hex string.
   * @param {string} address target address
   * @param {number} amount amount to send
   * @param {Array<{txid: string, amount: number, vout: number, txHex?: string}>} unspents unspent transaction to use as inputs
   * @param {number} fee transaction fee in primary units (BTC, DOGE, DASH, etc)
   * @returns {string}
   */
  buildTransaction(address, amount, unspents, fee) {
    const localAmount = convertToBigIntSmallestUnit(amount, this.multiplier)
    const heldFee = convertToBigIntSmallestUnit(fee, this.multiplier)

    if (localAmount <= 0n) {
      throw new RangeError('Transaction amount must be positive')
    }
    if (heldFee <= 0n) {
      throw new RangeError('Transaction fee must be positive')
    }

    const txb = new bitcoin.Psbt({
      network: this._network
    })
    txb.setVersion(1)
    if (this._crypto === 'BTC') {
      // Bound BTC fee rate explicitly below bitcoinjs-lib's default 5,000 sat/vB ceiling
      // while leaving headroom for the conservative 181-byte/input estimate and +30% increaseFee.
      txb.setMaximumFeeRate(2_000)
    }

    const target = localAmount + heldFee
    let transferAmount = 0n
    let inputs = 0

    for (const tx of unspents) {
      if (transferAmount >= target) {
        break
      }

      const verifiedAmount = resolveVerifiedUtxoValue(tx)
      txb.addInput({
        hash: tx.txid,
        index: tx.vout,
        nonWitnessUtxo: Buffer.from(tx.txHex, 'hex')
      })
      transferAmount += verifiedAmount
      inputs++
    }

    if (transferAmount < target) {
      throw new Error('Insufficient verified UTXO balance for amount and fee')
    }

    txb.addOutput({
      address,
      value: localAmount
    })

    let totalOutputs = localAmount
    // This is a necessary step
    // If we'll not add a change to output, it will burn in hell
    const change = transferAmount - target
    if (change > 0n) {
      txb.addOutput({
        address: this._address,
        value: change
      })
      totalOutputs += change
    }

    if (transferAmount - totalOutputs !== heldFee) {
      throw new Error('Transaction fee invariant violated before signing')
    }

    for (let i = 0; i < inputs; ++i) {
      txb.signInput(i, this._keyPair)
    }

    txb.finalizeAllInputs()
    const tx = txb.extractTransaction()

    return tx.toHex()
  }

  _mapTransaction(tx) {
    // Remove invalid txs like "possibleDoubleSpend" and txs without info
    if (tx.possibleDoubleSpend || (!tx.txid && !tx.time && !tx.valueIn && !tx.vin)) return

    const vin = Array.isArray(tx.vin) ? tx.vin : []
    const vout = Array.isArray(tx.vout) ? tx.vout : []
    const addressField = vin[0]?.address ? 'address' : 'addr'
    const senders = getUnique(vin.map((input) => input?.[addressField])).filter(
      (sender) => sender !== undefined && sender !== 'undefined'
    )

    const direction = senders.includes(this._address) ? 'from' : 'to'

    const recipients = getUnique(
      vout.reduce((list, out) => {
        if (Array.isArray(out?.scriptPubKey?.addresses)) {
          list.push(...out.scriptPubKey.addresses)
        }
        return list
      }, [])
    ).filter((recipient) => recipient !== undefined && recipient !== 'undefined')

    if (direction === 'from') {
      // Disregard our address for an outgoing transaction unless it's the only address (i.e. we're sending to ourselves)
      const idx = recipients.indexOf(this._address)
      if (idx >= 0 && recipients.length > 1) recipients.splice(idx, 1)
    }

    if (direction === 'to' && senders.length === 1) {
      // Disregard the only sender address for an incoming transaction unless it's the only address (i.e. we're sending to ourselves)
      const idx = recipients.indexOf(senders[0])
      if (idx >= 0 && recipients.length > 1) recipients.splice(idx, 1)
    }

    let senderId, recipientId
    if (direction === 'from') {
      senderId = this._address
      recipientId = recipients.length === 1 ? recipients[0] : undefined
    } else {
      senderId = senders.length === 1 ? senders[0] : undefined
      recipientId = this._address
    }

    // Calculate amount from outputs:
    // * for the outgoing transactions take outputs that DO NOT target us
    // * for the incoming transactions take outputs that DO target us
    const amount = tx.vout.reduce(
      (sum, t) =>
        (direction === 'to') === t.scriptPubKey.addresses.includes(this._address)
          ? sum + Number(t.value)
          : sum,
      0
    )

    const confirmations = tx.confirmations
    const timestamp = tx.time ? tx.time * 1000 : undefined

    let fee = tx.fees
    if (!fee) {
      const totalIn = tx.vin.reduce((sum, x) => sum.plus(x.value ? x.value : 0), new BigNumber(0))
      const totalOut = tx.vout.reduce((sum, x) => sum.plus(x.value ? x.value : 0), new BigNumber(0))
      fee = totalIn.minus(totalOut).toNumber()
    }

    const height = tx.height

    return {
      id: tx.txid,
      hash: tx.txid,
      fee,
      status: confirmations > 0 ? 'CONFIRMED' : 'REGISTERED',
      timestamp,
      direction,
      senders,
      senderId,
      recipients,
      recipientId,
      amount,
      confirmations,
      height,
      instantlock: tx.instantlock,
      instantlock_internal: tx.instantlock_internal,
      instantsend: tx.instantlock
    }
  }
}
