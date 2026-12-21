import { AxiosInstance, AxiosRequestConfig } from 'axios'
import { createBtcLikeClient } from '../utils/createBtcLikeClient'
import { Node } from '@/lib/nodes/abstract.node'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { NodeOfflineError } from '@/lib/nodes/utils/errors'
import type { NodeInfo } from '@/types/wallets'
import { RpcRequest, RpcResponse } from './types/api/common'
import { NetworkInfo } from './types/api/network-info'
import { BlockchainInfo } from './types/api/blockchain-info'
import { logger } from '@/utils/devTools/logger'

/**
 * Encapsulates a node. Provides methods to send API-requests
 * to the node and verify is status (online/offline, version, ping, etc.)
 */
export class DashNode extends Node<AxiosInstance> {
  constructor(endpoint: NodeInfo) {
    super(endpoint, 'dash', 'node', NODE_LABELS.DashNode)
  }

  protected buildClient(): AxiosInstance {
    return createBtcLikeClient(this.url, this.healthcheckRequestTimeoutMs)
  }

  protected async checkHealth() {
    const time = Date.now()
    const info = await this.invoke<BlockchainInfo>({
      method: 'getblockchaininfo'
    })
    const rawBlocks = info?.blocks
    const height = typeof rawBlocks === 'number' ? rawBlocks : Number(rawBlocks)
    if (rawBlocks === null || rawBlocks === undefined || !Number.isFinite(height) || height < 0) {
      throw new NodeOfflineError()
    }

    const rawTipTime = info?.time ?? info?.mediantime
    const tipTime =
      typeof rawTipTime === 'number' && Number.isFinite(rawTipTime) && rawTipTime > 0
        ? rawTipTime
        : undefined

    return {
      height,
      ping: Date.now() - time,
      tipTime
    }
  }

  protected async fetchNodeVersion(): Promise<void> {
    try {
      const { buildversion } = await this.invoke<NetworkInfo>({
        method: 'getnetworkinfo'
      })

      if (buildversion) {
        this.version = buildversion.replace('v', '')
      }
    } catch (e) {
      logger.log('dash-node', 'warn', e)
    }
  }

  /**
   * Performs an RPC request to the Dash node.
   */
  async invoke<Result = any, Request extends RpcRequest = RpcRequest>(
    params: Request,
    requestConfig?: AxiosRequestConfig
  ): Promise<Result> {
    const baseURL = this.getBaseURL(this)

    return this.client
      .request<RpcResponse<Result>>({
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

  /**
   * Performs many RPC requests to the Dash node.
   */
  async invokeMany<Result = any, Request extends RpcRequest = RpcRequest>(
    params: Request[],
    requestConfig?: AxiosRequestConfig
  ): Promise<RpcResponse<Result>[]> {
    const baseURL = this.getBaseURL(this)

    return this.client
      .request<RpcResponse<Result>[]>({
        ...requestConfig,
        baseURL,
        url: '/',
        method: 'POST',
        data: params
      })
      .then((res) => res.data)
  }
}
