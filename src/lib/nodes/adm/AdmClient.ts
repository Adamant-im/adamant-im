import {
  CreateNewChatMessageResponseDto,
  GetHeightResponseDto,
  RegisterChatMessageTransaction
} from '@/lib/schema/client'
import { NODE_LABELS } from '@/lib/nodes/constants'
import type { NodeInfo } from '@/types/wallets'
import { AdmNode, Payload, RequestConfig } from './AdmNode'
import { Client } from '../abstract.client'

/**
 * Provides methods for calling the ADAMANT API.
 *
 * The `ApiClient` instance automatically selects an ADAMANT node to
 * send the API-requests to and switches to another node if the current one
 * is not available at the moment.
 */
export class AdmClient extends Client<AdmNode> {
  constructor(endpoints: NodeInfo[] = [], minNodeVersion = '0.0.0') {
    super('adm', 'node', NODE_LABELS.AdmNode)
    this.nodes = endpoints.map((endpoint) => new AdmNode(endpoint, minNodeVersion))
    this.minNodeVersion = minNodeVersion

    void this.watchNodeStatusChange()
  }

  /**
   * Performs a GET API request.
   * @param {String} url relative API url
   * @param {any} params request params (an object) or a function that accepts `ApiNode` and returns the request params
   */
  get<P extends Payload = Payload>(url: string, params: P) {
    return this.request({ method: 'get', url, payload: params })
  }

  /**
   * Performs a POST API request.
   * @param {String} url relative API url
   * @param {any} payload request payload (an object) or a function that accepts `ApiNode` and returns the request payload
   */
  post<P extends Payload = Payload>(url: string, payload: P) {
    return this.request({ method: 'post', url, payload })
  }

  /**
   * Performs an API request.
   * @param {RequestConfig} config request config
   */
  async request<P extends Payload = Payload, R = any>(config: RequestConfig<P>): Promise<R> {
    return this.requestWithRetry((node) => node.request(config))
  }

  async getHeight() {
    const result = await this.request<Payload, GetHeightResponseDto>({
      method: 'get',
      url: '/api/blocks/getHeight'
    })

    return result.height
  }

  async sendChatTransaction(
    transaction: RegisterChatMessageTransaction
  ): Promise<CreateNewChatMessageResponseDto> {
    return this.post('/api/chats/process', () => ({ transaction }))
  }

  /**
   * Fetches a transaction from one active ADM node and, when another independent active ADM node
   * is available, checks block inclusion against a second distinct node without blocking
   * single-node operation.
   */
  async getTransactionWithCorroboration(
    id: string,
    returnAsset: 0 | 1 = 0
  ): Promise<{
    transaction: any | null
    corroboratedTransaction: any | null
    distinctNodesQueried: number
  }> {
    await this.ready
    const query = { id, returnAsset }
    const triedNodes = new Set<string>()
    let primaryNode: AdmNode | undefined
    let primaryTx: any

    while (true) {
      const node = this.getNode(triedNodes)

      try {
        let response = await node.request({
          method: 'get',
          url: '/api/transactions/get',
          payload: query
        })
        if (!response?.success) {
          response = await node.request({
            method: 'get',
            url: '/api/transactions/unconfirmed/get',
            payload: query
          })
        }

        primaryNode = node
        primaryTx = response?.transaction || null
        break
      } catch (error) {
        if (!this.isNodeUnavailableError(error)) {
          throw error
        }

        triedNodes.add(node.url)
        this.markNodeAsUnavailable(node)
      }
    }

    if (!primaryTx || !primaryNode) {
      return {
        transaction: null,
        corroboratedTransaction: null,
        distinctNodesQueried: 1
      }
    }

    const otherNodes = this.nodes.filter(
      (node) => node.url !== primaryNode.url && this.isActiveNode(node)
    )
    if (otherNodes.length === 0) {
      return {
        transaction: primaryTx,
        corroboratedTransaction: null,
        distinctNodesQueried: 1
      }
    }

    const secondaryNode = this.useFastest
      ? this.getFastestNode(otherNodes)
      : this.getRandomNode(otherNodes)

    if (!secondaryNode) {
      return {
        transaction: primaryTx,
        corroboratedTransaction: null,
        distinctNodesQueried: 1
      }
    }

    try {
      const secondaryResponse = await secondaryNode.request({
        method: 'get',
        url: '/api/transactions/get',
        payload: query
      })

      return {
        transaction: primaryTx,
        corroboratedTransaction: secondaryResponse?.success
          ? secondaryResponse.transaction || null
          : null,
        distinctNodesQueried: 2
      }
    } catch {
      return {
        transaction: primaryTx,
        corroboratedTransaction: null,
        distinctNodesQueried: 1
      }
    }
  }
}
