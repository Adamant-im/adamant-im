import { Web3Eth } from 'web3-eth'
import { TransactionNotFound as Web3TransactionNotFound } from 'web3-errors'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { NodeOfflineError, TransactionNotFound } from '@/lib/nodes/utils/errors'
import { CryptoSymbol } from '@/lib/constants'
import { bytesToHex } from '@/lib/hex'
import { isStringEqualCI } from '@/lib/textHelpers'
import type { NodeInfo } from '@/types/wallets'
import { EthNode } from './EthNode'
import { Client } from '../abstract.client'
import { normalizeEthTransaction, normalizeErc20Transaction } from './utils'

function assertMatchingHash(actual: unknown, expected: string, _label: string): void {
  if (typeof actual !== 'string' || !isStringEqualCI(actual, expected)) {
    // Treat a mismatched hash from a node as an unavailable/unusable node response so callers
    // fail over to another node instead of trusting an unrelated transaction.
    throw new NodeOfflineError()
  }
}

/**
 * Provides methods for calling the ADAMANT API.
 *
 * The `ApiClient` instance automatically selects an ADAMANT node to
 * send the API-requests to and switches to another node if the current one
 * is not available at the moment.
 */
export class EthClient extends Client<EthNode> {
  constructor(endpoints: NodeInfo[] = [], minNodeVersion = '0.0.0') {
    super('eth', 'node', NODE_LABELS.EthNode)
    this.nodes = endpoints.map((endpoint) => new EthNode(endpoint))
    this.minNodeVersion = minNodeVersion

    void this.watchNodeStatusChange()
  }

  async isTransactionFinalized(hash: string): Promise<boolean> {
    try {
      return await this.useClient(async (getClient) => {
        const transaction = await getClient().getTransaction(hash)
        if (!transaction) return false
        assertMatchingHash(transaction.hash, hash, 'transaction')
        return transaction.blockNumber !== undefined && transaction.blockNumber !== null
      })
    } catch {
      return false
    }
  }

  /**
   * Whether any available node already has the transaction, pending or mined.
   * Throws when the lookup is inconclusive (network/node failure or mismatched hash) so callers
   * do not release a pending nonce reservation while the broadcast outcome is unknown.
   */
  async isTransactionKnown(hash: string): Promise<boolean> {
    try {
      return await this.useClient(async (getClient) => {
        const transaction = await getClient().getTransaction(hash)
        if (!transaction) return false
        assertMatchingHash(transaction.hash, hash, 'transaction')
        return true
      })
    } catch (err) {
      if (err instanceof Web3TransactionNotFound) {
        return false
      }
      throw err
    }
  }

  // Use with caution:
  // This method can throw an error if there are no online nodes.
  // Better use "useClient()" method.
  getClient(): Web3Eth {
    // Ethereum nodes return a new client every time depending on `preferDomain` property.
    return this.getNodeClient()
  }

  /**
   * Fetch a single transaction by ID
   * @param hash Transaction hash
   * @param address Owner's ETH address
   */
  async getEthTransaction(hash: string, address: string) {
    try {
      return await this.useClient(async (getClient) => {
        const client = getClient()
        const transaction = await client.getTransaction(hash)
        if (!transaction) {
          throw new TransactionNotFound(hash, this.type)
        }
        assertMatchingHash(transaction.hash, hash, 'transaction')
        const isFinalized =
          transaction.blockNumber !== undefined && transaction.blockNumber !== null

        const [blockTimestamp, receipt, currentBlockNumber] = isFinalized
          ? await Promise.all([
              client.getBlock(transaction.blockNumber).then((block) => block.timestamp),
              client.getTransactionReceipt(hash),
              client.getBlockNumber().catch(() => undefined)
            ])
          : [undefined, undefined, undefined]

        if (receipt) {
          assertMatchingHash(receipt.transactionHash, hash, 'receipt')
        }

        return normalizeEthTransaction(
          { transaction, receipt },
          address,
          blockTimestamp,
          currentBlockNumber
        )
      })
    } catch (err) {
      if (err instanceof Web3TransactionNotFound) {
        throw new TransactionNotFound(hash, this.type)
      }

      throw err
    }
  }

  /**
   * Fetch a single ERC20 transaction by ID
   * @param hash Transaction hash
   * @param address Owner's ETH address
   * @param crypto Crypto symbol
   */
  async getErc20Transaction(hash: string, address: string, crypto: CryptoSymbol) {
    try {
      return await this.useClient(async (getClient) => {
        const client = getClient()
        const transaction = await client.getTransaction(hash)
        if (!transaction) {
          throw new TransactionNotFound(hash, this.type)
        }
        assertMatchingHash(transaction.hash, hash, 'transaction')
        const isFinalized =
          transaction.blockNumber !== undefined && transaction.blockNumber !== null

        const [blockTimestamp, receipt, currentBlockNumber] = isFinalized
          ? await Promise.all([
              client.getBlock(transaction.blockNumber).then((block) => block.timestamp),
              client.getTransactionReceipt(hash),
              client.getBlockNumber().catch(() => undefined)
            ])
          : [undefined, undefined, undefined]

        if (receipt) {
          assertMatchingHash(receipt.transactionHash, hash, 'receipt')
        }

        return normalizeErc20Transaction(
          crypto,
          { transaction, receipt },
          address,
          blockTimestamp,
          currentBlockNumber
        )
      })
    } catch (err) {
      if (err instanceof Web3TransactionNotFound) {
        throw new TransactionNotFound(hash, this.type)
      }

      throw err
    }
  }

  sendSignedTransaction(...args: Parameters<Web3Eth['sendSignedTransaction']>): Promise<string> {
    const client = this.getNodeClient()

    return new Promise((resolve, reject) => {
      let settled = false
      const resolveOnce = (hash: string) => {
        if (settled) return
        settled = true
        resolve(hash)
      }
      const rejectOnce = (err: unknown) => {
        if (settled) return
        settled = true
        reject(err)
      }

      try {
        const promiEvent = client.sendSignedTransaction(...args)
        promiEvent
          .on('transactionHash', (hash) => {
            if (typeof hash === 'string') {
              resolveOnce(hash)
            } else {
              resolveOnce(bytesToHex(hash))
            }
          })
          .on('error', rejectOnce)
          .catch(rejectOnce)
      } catch (err) {
        rejectOnce(err)
      }
    })
  }

  /**
   * Get node client instance depending on availability of a domain.
   * @returns { Web3Eth } Web3 Ethereum module instance.
   */
  getNodeClient(): Web3Eth {
    return this.getNode().client()
  }

  async getNonce(address: string) {
    return this.useClient((getClient) => getClient().getTransactionCount(address, 'pending'))
  }

  async getHeight() {
    const blockNumber = await this.useClient((getClient) => getClient().getBlockNumber())

    return Number(blockNumber)
  }
}
