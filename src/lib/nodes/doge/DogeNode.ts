import { AxiosInstance, AxiosRequestConfig } from 'axios'
import { createBtcLikeClient } from '../utils/createBtcLikeClient'
import { Node } from '@/lib/nodes/abstract.node'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { formatDogeVersion } from '@/lib/nodes/utils/nodeVersionFormatters'
import type { NodeInfo } from '@/types/wallets'
import { RpcRequest, RpcResponse } from './types/api/common'
import { NetworkInfo } from './types/api/network-info'
import { BlockchainInfo } from './types/api/blockchain-info'
import { logger } from '@/utils/devTools/logger'

/**
 * Encapsulates a node. Provides methods to send API-requests
 * to the node and verify is status (online/offline, version, ping, etc.)
 */
export class DogeNode extends Node<AxiosInstance> {
  constructor(endpoint: NodeInfo) {
    super(endpoint, 'doge', 'node', NODE_LABELS.DogeNode)
  }

  protected buildClient(): AxiosInstance {
    return createBtcLikeClient(this.url, this.healthcheckRequestTimeoutMs)
  }

  protected async checkHealth() {
    const time = Date.now()

    const { blocks, mediantime } = await this.invoke<BlockchainInfo>({
      method: 'getblockchaininfo',
      params: []
    })

    return {
      height: Number(blocks),
      ping: Date.now() - time,
      tipTime: mediantime
    }
  }

  protected async fetchNodeVersion(): Promise<void> {
    try {
      const { version } = await this.invoke<NetworkInfo>({
        method: 'getnetworkinfo',
        params: []
      })

      if (version) {
        this.version = formatDogeVersion(version)
      }
    } catch (e) {
      logger.log('doge-node', 'warn', e)
    }
  }

  /**
   * Performs a request to the Doge node.
   */
  async invoke<Response = any, Request extends RpcRequest = RpcRequest>(
    params?: Request,
    requestConfig?: AxiosRequestConfig
  ): Promise<Response> {
    const baseURL = this.getBaseURL(this)

    return this.client
      .request<RpcResponse<Response>>({
        ...requestConfig,
        baseURL,
        url: '/',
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
