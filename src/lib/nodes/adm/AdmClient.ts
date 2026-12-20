import {
  CreateNewChatMessageResponseDto,
  GetHeightResponseDto,
  RegisterChatMessageTransaction
} from '@/lib/schema/client'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { AllNodesOfflineError } from '@/lib/nodes/utils/errors'
import type { NodeInfo } from '@/types/wallets'
import { AdmNode, Payload, RequestConfig } from './AdmNode'
import { Client } from '../abstract.client'

/** A transaction as returned by a node. Nothing in it is trusted until it is verified. */
export type AdmTransactionRecord = Record<string, any>

/**
 * How many nodes a single lookup may ask before it settles for an uncorroborated record.
 * Two are enough when the nodes agree; the rest covers nodes that lag, fail or answer wrongly.
 */
const MAX_TRANSACTION_LOOKUP_NODES = 4

/** How far the clock of a node may be from the other nodes before it is not believed */
const MAX_NODE_CLOCK_DEVIATION_SECONDS = 3600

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
  post<P extends Payload = Payload>(url: string, payload: P): Promise<any> {
    return this.requestWithRetry((node) =>
      node.request({
        method: 'post',
        url,
        payload:
          typeof payload === 'function'
            ? payload({ timeDelta: this.getSigningTimeDelta(node) })
            : payload
      })
    )
  }

  /**
   * Returns the clock correction to sign a transaction with.
   *
   * The correction may be large: a device with a wrong time zone is off by hours, and without the
   * full correction the node refuses the transaction as coming from the future. But it is also
   * the node's claim, which a malicious node could use to forge the transaction time. Nodes agree
   * on the time, so a node that deviates from the median of all known ones is not believed.
   */
  private getSigningTimeDelta(node: AdmNode): number {
    const knownDeltas = this.nodes
      .filter((x) => x.isTimeDeltaKnown)
      .map((x) => x.timeDelta)
      .sort((a, b) => a - b)

    if (knownDeltas.length === 0) return node.timeDelta

    const middle = Math.floor(knownDeltas.length / 2)
    // Of the two middle values of an even list, prefer the one closer to the device clock
    const median =
      knownDeltas.length % 2 === 0 &&
      Math.abs(knownDeltas[middle - 1]) < Math.abs(knownDeltas[middle])
        ? knownDeltas[middle - 1]
        : knownDeltas[middle]

    const isTrusted =
      node.isTimeDeltaKnown && Math.abs(node.timeDelta - median) <= MAX_NODE_CLOCK_DEVIATION_SECONDS

    return isTrusted ? node.timeDelta : median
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
   * Looks a transaction up and checks its block inclusion against other independent nodes.
   *
   * An answer rejected by `isAcceptable` means that the node is wrong, not the transaction, so it
   * is skipped and the next node is asked. Inclusion is corroborated as soon as any two nodes
   * name the same block at the same height; a single deviating node can neither confirm the
   * transaction nor block its confirmation.
   *
   * @param id Transaction ID
   * @param isAcceptable Must return `true` for a record that is authentic and has the requested ID
   */
  async getTransactionWithCorroboration(
    id: string,
    isAcceptable: (transaction: AdmTransactionRecord) => boolean
  ): Promise<{ transaction: AdmTransactionRecord | null; isInclusionCorroborated: boolean }> {
    await this.ready

    // The asset is always requested: the signature covers it, so a transfer with a comment
    // cannot be verified without it
    const payload = { id, returnAsset: 1 }
    const triedNodes = new Set<string>()
    const acceptedRecords: AdmTransactionRecord[] = []
    let hasAnswer = false
    let nextNode: AdmNode | undefined = this.getNode()

    while (nextNode) {
      const node: AdmNode = nextNode
      triedNodes.add(node.url)

      try {
        let response = await node.request({ url: '/api/transactions/get', payload })
        if (!response?.success && acceptedRecords.length === 0) {
          response = await node.request({ url: '/api/transactions/unconfirmed/get', payload })
        }

        const record: AdmTransactionRecord | undefined = response?.transaction
        hasAnswer = true

        if (record && isAcceptable(record)) {
          // Not in a block yet: there is nothing for other nodes to confirm
          if (!isIncluded(record)) {
            return { transaction: acceptedRecords[0] ?? record, isInclusionCorroborated: false }
          }
          if (acceptedRecords.some((accepted) => isSameInclusion(accepted, record))) {
            return { transaction: record, isInclusionCorroborated: true }
          }
          acceptedRecords.push(record)
        } else if (!record && acceptedRecords.length === 0) {
          // The node does not know the transaction: let the caller decide when to retry
          break
        }
      } catch (error) {
        if (this.isNodeUnavailableError(error)) {
          this.markNodeAsUnavailable(node)
        } else if (acceptedRecords.length === 0) {
          throw error
        }
      }

      if (triedNodes.size >= MAX_TRANSACTION_LOOKUP_NODES && acceptedRecords.length > 0) break
      nextNode = this.pickNode(triedNodes)
    }

    if (!hasAnswer) {
      this.checkHealth()
      throw new AllNodesOfflineError(this.type)
    }

    return { transaction: acceptedRecords[0] ?? null, isInclusionCorroborated: false }
  }

  private pickNode(excludedUrls: Set<string>): AdmNode | undefined {
    const nodes = this.nodes.filter(
      (node) => !excludedUrls.has(node.url) && this.isActiveNode(node)
    )

    return this.useFastest ? this.getFastestNode(nodes) : this.getRandomNode(nodes)
  }
}

/** Whether the node claims that the transaction is in a block. */
function isIncluded(record: AdmTransactionRecord): boolean {
  return Number(record.confirmations) >= 1 && Number(record.height) > 0 && Boolean(record.blockId)
}

/** Whether two nodes place a transaction in the same block. */
function isSameInclusion(a: AdmTransactionRecord, b: AdmTransactionRecord): boolean {
  return Number(a.height) === Number(b.height) && String(a.blockId) === String(b.blockId)
}
