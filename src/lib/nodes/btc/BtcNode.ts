import { AxiosInstance, AxiosRequestConfig } from 'axios'
import { createBtcLikeClient } from '../utils/createBtcLikeClient'
import { Node } from '@/lib/nodes/abstract.node'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { formatBtcVersion } from '@/lib/nodes/utils/nodeVersionFormatters'
import type { NodeInfo } from '@/types/wallets'
import { RpcRequest, RpcResponse } from './types/api/common'
import { NetworkInfo } from './types/api/network-info'
import { BlockchainInfo } from './types/api/blockchain-info'
import { logger } from '@/utils/devTools/logger'

/**
 * Encapsulates a node. Provides methods to send API-requests
 * to the node and verify is status (online/offline, version, ping, etc.)
 */
export class BtcNode extends Node<AxiosInstance> {
  constructor(endpoint: NodeInfo) {
    super(endpoint, 'btc', 'node', NODE_LABELS.BtcNode)
  }

  protected buildClient(): AxiosInstance {
    return createBtcLikeClient(this.url, this.healthcheckRequestTimeoutMs)
  }

  protected async checkHealth() {
    const time = Date.now()

    const {
      blocks,
      time: tipTime,
      mediantime
    } = await this.invoke<BlockchainInfo>({
      method: 'getblockchaininfo'
    })

    return {
      height: Number(blocks),
      ping: Date.now() - time,
      tipTime: tipTime ?? mediantime
    }
  }

  protected async fetchNodeVersion(): Promise<void> {
    try {
      const { version } = await this.invoke<NetworkInfo>({
        method: 'getnetworkinfo'
      })

      if (version) {
        this.version = formatBtcVersion(version)
      }
    } catch (e) {
      logger.log('btc-node', 'warn', e)
    }
  }

  /**
   * Performs an RPC request to the Bitcoin node.
   */
  async invoke<Result = any, Params extends RpcRequest = RpcRequest>(
    params?: Params,
    requestConfig?: AxiosRequestConfig
  ): Promise<Result> {
    const baseURL = this.getBaseURL(this)

    return this.client
      .request<RpcResponse<Result>>({
        ...requestConfig,
        baseURL,
        method: 'POST',
        data: params
      })
      .then((res) => res.data)
      .then(({ result, error }) => {
        if (error) throw new Error(error.message)

        return result
      })
  }
}
