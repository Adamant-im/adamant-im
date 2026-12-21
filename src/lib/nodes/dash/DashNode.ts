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
      .catch((error) => {
        // Dash Core answers JSON-RPC errors (such as -5 for an unknown txid) with HTTP 500.
        // Preserve the JSON-RPC error body without an HTTP 5xx status so `requestWithRetry`
        // keeps the node online instead of marking all DASH nodes offline.
        const rpcError = error?.response?.data?.error
        if (rpcError && Number.isInteger(rpcError.code)) {
          return { data: { result: undefined as unknown as Result, error: rpcError } }
        }
        throw error
      })
      .then((res) => res.data)
      .then(({ result, error }) => {
        if (error) {
          const rpcErr = new Error(error.message || 'Dash RPC error') as Error & {
            code?: string
            details?: typeof error
          }
          rpcErr.code = 'DASH_API'
          rpcErr.details = error
          throw rpcErr
        }

        return result as Result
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
