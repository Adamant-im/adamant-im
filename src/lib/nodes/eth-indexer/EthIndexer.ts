import { Endpoints } from './types/api/endpoints'
import axios, { AxiosInstance, AxiosRequestConfig } from 'axios'
import { Node } from '@/lib/nodes/abstract.node'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { NodeOfflineError } from '@/lib/nodes/utils/errors'
import { getConnectionAwareTimeout } from '@/lib/network/connection'
import type { NodeInfo } from '@/types/wallets'

/**
 * ETH Indexer API
 * https://github.com/Adamant-im/ETH-transactions-storage
 */
export class EthIndexer extends Node<AxiosInstance> {
  constructor(endpoint: NodeInfo) {
    super(endpoint, 'eth', 'service', NODE_LABELS.EthIndexer)
  }

  protected buildClient(): AxiosInstance {
    return axios.create({
      baseURL: this.url,
      timeout: getConnectionAwareTimeout(this.healthcheckRequestTimeoutMs)
    })
  }

  /**
   * Performs a request to the ETH Indexer.
   * The indexer uses PostgREST.
   */
  async request<E extends keyof Endpoints>(
    endpoint: E,
    params?: Endpoints[E]['params'],
    requestConfig?: AxiosRequestConfig<Endpoints[E]['params'], Endpoints[E]['params']>
  ): Promise<Endpoints[E]['result']> {
    const [method, path] = endpoint.split(' ')
    const baseURL = this.getBaseURL(this)

    return this.client
      .request({
        ...requestConfig,
        baseURL,
        url: path,
        method,
        params: method === 'GET' ? params : undefined,
        data: method === 'POST' ? params : undefined
      })
      .then((res) => res.data)
  }

  private async fetchServiceInfo(): Promise<{ height: number }> {
    const rows = await this.request('GET /max_block')
    const first = Array.isArray(rows) ? rows[0] : undefined
    const rawMax = first?.max
    const height = typeof rawMax === 'number' ? rawMax : Number(rawMax)
    if (rawMax === null || rawMax === undefined || !Number.isFinite(height) || height < 0) {
      throw new NodeOfflineError()
    }

    this.version = typeof first?.version === 'string' ? first.version : ''

    return {
      height
    }
  }

  protected async checkHealth() {
    const time = Date.now()
    const { height } = await this.fetchServiceInfo()

    return {
      height,
      ping: Date.now() - time
    }
  }
}
