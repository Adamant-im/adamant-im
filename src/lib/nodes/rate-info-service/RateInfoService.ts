import { Node } from '@/lib/nodes/abstract.node'
import axios, { AxiosInstance } from 'axios'
import { HealthcheckResult } from '@/lib/nodes/types'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { getConnectionAwareTimeout } from '@/lib/network/connection'
import { RateInfoResponse } from '@/lib/nodes/rate-info-service/types/RateInfoResponse'
import { RateHistoryInfoResponse } from '@/lib/nodes/rate-info-service/types/RateHistoryInfoResponse'
import { GetHistoryParams } from '@/lib/nodes/rate-info-service/types/GetHistoryParams'
import type { NodeInfo } from '@/types/wallets'

const DEFAULT_RATE_SERVICE_TIMEOUT_MS = 25_000

export class RateInfoService extends Node<AxiosInstance> {
  constructor(endpoint: NodeInfo) {
    super(endpoint, 'adm', 'service', NODE_LABELS.RatesInfo)
  }

  protected buildClient(): AxiosInstance {
    return axios.create({
      baseURL: this.url,
      timeout: getConnectionAwareTimeout(DEFAULT_RATE_SERVICE_TIMEOUT_MS)
    })
  }

  async getAllRates(): Promise<RateInfoResponse> {
    const baseURL = this.getBaseURL(this)
    const response = await this.client.get<RateInfoResponse>('/get', {
      baseURL,
      timeout: getConnectionAwareTimeout(DEFAULT_RATE_SERVICE_TIMEOUT_MS)
    })

    return response.data
  }

  async getHistory(options: GetHistoryParams) {
    const baseURL = this.getBaseURL(this)

    const response = await this.client.get<RateHistoryInfoResponse>(`/getHistory`, {
      baseURL,
      params: options,
      timeout: getConnectionAwareTimeout(DEFAULT_RATE_SERVICE_TIMEOUT_MS)
    })

    return response.data
  }

  protected async checkHealth(): Promise<HealthcheckResult> {
    const start = Date.now()
    const { date } = await this.getAllRates()
    this.height = date

    return {
      ping: Date.now() - start,
      height: this.height,
      tipTime: this.height / 1000
    }
  }

  formatHeight(height: number): string {
    return super.formatHeight(
      Number(
        Math.ceil(height / 1000)
          .toString()
          .substring(2)
      )
    )
  }
}
