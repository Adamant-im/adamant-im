import {
  CreateNewChatMessageResponseDto,
  GetHeightResponseDto,
  RegisterChatMessageTransaction
} from '@/lib/schema/client'
import adamant from '@/lib/adamant'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { AllNodesOfflineError } from '@/lib/nodes/utils/errors'
import { getConnectionAwareTimeout } from '@/lib/network/connection'
import { isStringEqualCI } from '@/lib/textHelpers'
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
const MAX_NODE_CLOCK_DEVIATION_SECONDS = 60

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
   *
   * Function payloads (such as transaction signers) are evaluated once before retries so a
   * retried broadcast always submits the exact same signed transaction ID instead of minting
   * duplicate transactions with fresh timestamps.
   * @param {String} url relative API url
   * @param {any} payload request payload (an object) or a function that accepts `ApiNode` and returns the request payload
   */
  post<P extends Payload = Payload>(url: string, payload: P): Promise<any> {
    let evaluatedPayload: Record<string, any> | undefined
    let hasEvaluatedPayload = false
    let expectedTransactionId: string | null = null

    return this.requestWithRetry(async (node, { signal }) => {
      if (!hasEvaluatedPayload) {
        evaluatedPayload =
          typeof payload === 'function'
            ? payload({ timeDelta: this.getSigningTimeDelta(node) })
            : payload
        hasEvaluatedPayload = true

        const tx = evaluatedPayload?.transaction
        if (tx && typeof tx === 'object' && typeof tx.signature === 'string') {
          try {
            expectedTransactionId = adamant.getTransactionId(tx)
          } catch {
            expectedTransactionId = null
          }
        }
      }

      const response = await node.request({
        method: 'post',
        url,
        payload: evaluatedPayload,
        signal
      })

      if (isAlreadyAcceptedTransactionResponse(response, expectedTransactionId)) {
        return {
          ...response,
          success: true,
          transactionId: expectedTransactionId
        }
      }

      return response
    })
  }

  /**
   * Returns the highest synced height reported by active ADM nodes, or `0` if none is available.
   */
  getSyncedHeight(): number {
    return this.nodes.reduce((highest, node) => {
      if (!this.isActiveNode(node)) return highest
      const height = Number(node.height)
      if (!Number.isSafeInteger(height) || height <= 0) return highest
      return Math.max(highest, height)
    }, 0)
  }

  /**
   * Returns the clock correction to sign a transaction with.
   *
   * The correction may be large: a device with a wrong time zone is off by hours, and without the
   * full correction the node refuses the transaction as coming from the future. But it is also
   * the node's claim, which a malicious node could use to forge the transaction time. Nodes agree
   * on the time, so a node that deviates from the median of active synced nodes is not believed.
   */
  private getSigningTimeDelta(node: AdmNode): number {
    const activeKnownDeltas = this.nodes
      .filter((x) => this.isActiveNode(x) && x.isTimeDeltaKnown)
      .map((x) => x.timeDelta)
      .sort((a, b) => a - b)

    const knownDeltas =
      activeKnownDeltas.length > 0
        ? activeKnownDeltas
        : this.nodes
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
      node.isTimeDeltaKnown &&
      this.isActiveNode(node) &&
      Math.abs(node.timeDelta - median) <= MAX_NODE_CLOCK_DEVIATION_SECONDS

    return isTrusted ? node.timeDelta : median
  }

  /**
   * Performs an API request.
   * @param {RequestConfig} config request config
   */
  async request<P extends Payload = Payload, R = any>(config: RequestConfig<P>): Promise<R> {
    return this.requestWithRetry((node, { signal }) => node.request({ ...config, signal }), {
      signal: config.signal
    })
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
   * A shared time budget bounds the whole peer loop so slow peers cannot hold back chat delivery
   * or stall polling across multiple sequential timeouts.
   *
   * @param id Transaction ID
   * @param isAcceptable Must return `true` for a record that is authentic and has the requested ID
   * @param options Optional shared budget configuration
   */
  async getTransactionWithCorroboration(
    id: string,
    isAcceptable: (transaction: AdmTransactionRecord) => boolean | Promise<boolean>,
    options?: {
      timeoutMs?: number
      returnOnTimeout?: boolean
    }
  ): Promise<{ transaction: AdmTransactionRecord | null; isInclusionCorroborated: boolean }> {
    await this.ready

    // The asset is always requested: the signature covers it, so a transfer with a comment
    // cannot be verified without it
    const payload = { id, returnAsset: 1 }
    const triedNodes = new Set<string>()
    const acceptedRecords: AdmTransactionRecord[] = []
    let provisionalRecord: AdmTransactionRecord | null = null
    let hasAnswer = false
    let budgetExpired = false

    const budgetMs =
      typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
        ? options.timeoutMs
        : getConnectionAwareTimeout(this.overallRequestDeadlineMs)
    const deadlineAt = Date.now() + budgetMs
    let nextNode: AdmNode | undefined = this.getNode()

    const requestWithBudget = async (
      node: AdmNode,
      url: string
    ): Promise<{ timedOut: true } | { timedOut: false; response: any }> => {
      const remainingMs = deadlineAt - Date.now()
      if (remainingMs <= 0) {
        return { timedOut: true }
      }

      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const requestPromise = Promise.resolve(
        node.request({ url, payload, signal: controller.signal })
      )
      const timeoutPromise = new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => {
          controller.abort()
          requestPromise.catch(() => {})
          resolve({ timedOut: true })
        }, remainingMs)
      })

      try {
        return await Promise.race([
          requestPromise.then((response) => ({ timedOut: false as const, response })),
          timeoutPromise
        ])
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer)
        }
      }
    }

    while (nextNode) {
      if (deadlineAt - Date.now() <= 0) {
        budgetExpired = true
        break
      }

      const node: AdmNode = nextNode
      triedNodes.add(node.url)

      try {
        let result = await requestWithBudget(node, '/api/transactions/get')
        if (result.timedOut) {
          budgetExpired = true
          break
        }

        let response = result.response
        if (!response?.success && acceptedRecords.length === 0) {
          result = await requestWithBudget(node, '/api/transactions/unconfirmed/get')
          if (result.timedOut) {
            budgetExpired = true
            break
          }
          response = result.response
        }

        const record: AdmTransactionRecord | undefined = response?.transaction
        hasAnswer = true

        if (record && (await isAcceptable(record))) {
          // Retain an acceptable unconfirmed record as fallback, and continue checking bounded
          // independent peers so a lagging fastest node cannot pin a confirmed transfer forever.
          if (!isIncluded(record)) {
            provisionalRecord ??= record
          } else if (acceptedRecords.some((accepted) => isSameInclusion(accepted, record))) {
            return { transaction: record, isInclusionCorroborated: true }
          } else {
            acceptedRecords.push(record)
          }
        } else if (!record && acceptedRecords.length === 0 && !provisionalRecord) {
          // With random selection retries naturally rotate across nodes; when pinned to the
          // fastest node, check a second independent node before trusting a not-found answer.
          if (!this.useFastest || triedNodes.size >= 2) {
            break
          }
        }
      } catch (error) {
        if (this.isNodeUnavailableError(error)) {
          this.markNodeAsUnavailable(node)
        } else if (acceptedRecords.length === 0 && !provisionalRecord) {
          throw error
        }
      }

      if (triedNodes.size >= MAX_TRANSACTION_LOOKUP_NODES) break
      nextNode = this.pickNode(triedNodes)
    }

    if (!hasAnswer) {
      if (budgetExpired && options?.returnOnTimeout) {
        return {
          transaction: null,
          isInclusionCorroborated: false
        }
      }
      this.checkHealth()
      throw new AllNodesOfflineError(this.type)
    }

    return {
      transaction: acceptedRecords[0] ?? provisionalRecord ?? null,
      isInclusionCorroborated: false
    }
  }

  private pickNode(excludedUrls: Set<string>): AdmNode | undefined {
    const nodes = this.nodes.filter(
      (node) => !excludedUrls.has(node.url) && this.isActiveNode(node)
    )

    return this.useFastest ? this.getFastestNode(nodes) : this.getRandomNode(nodes)
  }
}

/**
 * Whether a node rejected a retried signed transaction solely because that exact transaction ID
 * was already accepted or confirmed by the network (for example after an earlier node timed out
 * after broadcasting it).
 */
function isAlreadyAcceptedTransactionResponse(
  response: any,
  expectedTransactionId: string | null
): boolean {
  if (!expectedTransactionId || !response || response.success !== false) {
    return false
  }

  const errorMessage = typeof response.error === 'string' ? response.error : ''
  if (!/already\s+(processed|confirmed)/i.test(errorMessage)) {
    return false
  }

  const idMatch = errorMessage.match(/\b(\d+)\b/)
  return Boolean(idMatch && idMatch[1] === expectedTransactionId)
}

/** Whether the node claims that the transaction is in a block. */
function isIncluded(record: AdmTransactionRecord): boolean {
  return Number(record.confirmations) >= 1 && Number(record.height) > 0 && Boolean(record.blockId)
}

/** Whether two nodes place the same signed transaction in the same block. */
function isSameInclusion(a: AdmTransactionRecord, b: AdmTransactionRecord): boolean {
  return (
    Number(a.height) === Number(b.height) &&
    String(a.blockId) === String(b.blockId) &&
    String(a.amount ?? '') === String(b.amount ?? '') &&
    Number(a.timestamp ?? 0) === Number(b.timestamp ?? 0) &&
    isStringEqualCI(String(a.senderId ?? ''), String(b.senderId ?? '')) &&
    isStringEqualCI(String(a.recipientId ?? ''), String(b.recipientId ?? ''))
  )
}
