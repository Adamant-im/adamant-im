import utils from '@/lib/adamant'
import { NodeOfflineError } from '@/lib/nodes/utils/errors'
import { GetNodeStatusResponseDto } from '@/lib/schema/client'
import axios, { AxiosInstance, AxiosRequestConfig } from 'axios'
import { Node } from '@/lib/nodes/abstract.node'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { getConnectionAwareTimeout } from '@/lib/network/connection'
import type { NodeInfo } from '@/types/wallets'

const DEFAULT_ADM_REQUEST_TIMEOUT_MS = 25_000
const STRICT_PORT_PATTERN = /^\d{1,5}$/
const MAX_ADM_EPOCH_TIMESTAMP = 0x7fffffff

export function parseValidWsPort(port: unknown): string | null {
  if (port === undefined || port === null) return null
  const normalized = String(port).trim()
  if (!STRICT_PORT_PATTERN.test(normalized)) return null
  const numericPort = Number(normalized)
  if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
    return null
  }
  return String(numericPort)
}

type FetchNodeInfoResult = {
  socketSupport: boolean
  version: string
  height: number
  wsPort?: string
}

export type PayloadContext = {
  /** Difference between the local and the node clock, seconds */
  timeDelta: number
}
export type Payload =
  | Record<string, any>
  | {
      (ctx: PayloadContext): Record<string, any>
    }
export type RequestConfig<P extends Payload> = {
  url: string
  method?: string
  payload?: P
  signal?: AbortSignal
}

/**
 * Encapsulates a node. Provides methods to send API-requests
 * to the node and verify is status (online/offline, version, ping, etc.)
 */
export class AdmNode extends Node<AxiosInstance> {
  /** Whether the node has reported its time, i.e. `timeDelta` is not just the default */
  isTimeDeltaKnown = false

  constructor(endpoint: NodeInfo, minNodeVersion = '0.0.0') {
    super(endpoint, 'adm', 'node', NODE_LABELS.AdmNode, '', minNodeVersion)

    this.wsPort = '36668' // default wsPort
    this.updateURL()
  }

  override updateURL() {
    super.updateURL()
    this.wsPortNeeded = this.wsProtocol === 'ws:' && !this.hostname.includes('.onion')
  }

  protected buildClient(): AxiosInstance {
    return axios.create({
      baseURL: this.url,
      timeout: getConnectionAwareTimeout(DEFAULT_ADM_REQUEST_TIMEOUT_MS)
    })
  }

  /**
   * Performs an API request.
   *
   * The `payload` of the `cfg` can be either an object or a function that
   * accepts `ApiNode` as a first argument and returns an object.
   */
  request<P extends Payload = Payload, R = any>(cfg: RequestConfig<P>): Promise<R> {
    const { url, method = 'get', payload, signal } = cfg
    const baseURL = this.getBaseURL(this)

    const config: AxiosRequestConfig = {
      baseURL,
      url,
      method: method.toLowerCase(),
      timeout: getConnectionAwareTimeout(DEFAULT_ADM_REQUEST_TIMEOUT_MS),
      signal,
      [method === 'get' ? 'params' : 'data']:
        typeof payload === 'function' ? payload(this) : payload
    }

    return this.client.request(config).then(
      (response) => {
        const body = response.data
        // Refresh time delta on each request. The value is the node's claim: before signing,
        // `AdmClient.getSigningTimeDelta()` compares it with the other nodes.
        if (
          body &&
          typeof body.nodeTimestamp === 'number' &&
          Number.isInteger(body.nodeTimestamp) &&
          body.nodeTimestamp >= 0 &&
          body.nodeTimestamp <= MAX_ADM_EPOCH_TIMESTAMP
        ) {
          this.timeDelta = utils.epochTime() - body.nodeTimestamp
          this.isTimeDeltaKnown = true
        }

        return body
      },
      (error) => {
        if (
          axios.isCancel(error) ||
          signal?.aborted ||
          error?.code === 'ERR_CANCELED' ||
          error?.name === 'CanceledError'
        ) {
          throw error
        }

        // According to https://github.com/axios/axios#handling-errors this means, that request was sent,
        // but server could not respond.
        if (!error.response && error.request) {
          this.online = false
          throw new NodeOfflineError()
        }
        throw error
      }
    )
  }

  /**
   * Fetch node version, block height and ping.
   * @returns {Promise<{version: string, height: number, ping: number}>}
   */
  private async fetchNodeInfo(): Promise<FetchNodeInfoResult> {
    const { success, version, network, wsClient } = await this.request<
      Payload,
      GetNodeStatusResponseDto
    >({ url: '/api/node/status' })

    if (success) {
      const readableVersion = version.version
      const height = Number(network.height)
      if (!Number.isSafeInteger(height) || height < 0) {
        throw new Error('Node returned an invalid height')
      }
      const validatedWsPort = wsClient ? parseValidWsPort(wsClient.port) : null
      const socketSupport = Boolean(wsClient?.enabled && validatedWsPort !== null)
      const wsPort = validatedWsPort ?? ''

      this.version = readableVersion
      this.height = height
      this.socketSupport = socketSupport
      this.wsPort = wsPort

      return {
        version: readableVersion,
        height,
        socketSupport,
        wsPort
      }
    }

    throw new Error('Request to /api/node/status was unsuccessful')
  }

  protected async checkHealth() {
    const time = Date.now()
    const { height } = await this.fetchNodeInfo()

    return {
      height,
      ping: Date.now() - time
    }
  }
}
