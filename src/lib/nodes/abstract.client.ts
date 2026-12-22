import type { HealthcheckInterval, NodeKind, NodeType } from '@/lib/nodes/types'
import { TNodeLabel } from '@/lib/nodes/constants'
import { AllNodesDisabledError, AllNodesOfflineError, isNodeOfflineError } from './utils/errors'
import { filterSyncedNodes } from './utils/filterSyncedNodes'
import { getConnectionAwareTimeout } from '@/lib/network/connection'
import { Node } from './abstract.node'
import { nodesStorage } from './storage'

const INITIAL_HEALTHCHECK_SYNC_THRESHOLD = 0.3
/** Overall ceiling for a single retried request across failover nodes (#962) */
const DEFAULT_OVERALL_REQUEST_DEADLINE_MS = 45_000

class OverallDeadlineExceededError extends Error {
  constructor() {
    super('Overall request deadline exceeded')
    this.name = 'OverallDeadlineExceededError'
  }
}

class InactivityTimeoutError extends Error {
  constructor() {
    super('Request inactivity timeout exceeded')
    this.name = 'InactivityTimeoutError'
  }
}

export class RequestCancelledError extends Error {
  constructor(message = 'Request cancelled') {
    super(message)
    this.name = 'RequestCancelledError'
  }
}

export type RequestAttemptContext = {
  signal: AbortSignal
  /**
   * Restarts the inactivity timeout. `extraMs` extends it once, for a part of the transfer that is
   * known to report no progress.
   */
  touchProgress: (extraMs?: number) => void
}

export type RequestRetryOptions = {
  /** Base overall deadline in ms (scaled by connection-aware timeout). Defaults to `overallRequestDeadlineMs`. */
  deadlineMs?: number
  /** Optional inactivity timeout in ms (scaled by connection-aware timeout), reset by `touchProgress()`. */
  inactivityTimeoutMs?: number
  /** Optional caller AbortSignal propagated into each attempt. */
  signal?: AbortSignal
}

export abstract class Client<N extends Node> {
  /**
   * List of the available nodes
   */
  nodes: N[] = []
  /**
   * Minimum API version a node is required to have
   */
  minNodeVersion = ''
  /**
   * Indicates wether `ApiClient` should prefer the fastest node available.
   */
  useFastest = false
  /**
   * A callback that is called every time a node status is updated
   */
  statusUpdateCallback?: (status: ReturnType<Node['getStatus']>) => void
  /**
   * Node kind
   */
  kind: NodeKind
  /**
   * Node type
   */
  type: NodeType
  /**
   * Node label
   */
  label: TNodeLabel

  /**
   * Resolves when at least one node is ready to accept requests
   */
  ready: Promise<void>
  resolve = () => {}
  initialized = false
  /** Base overall retry deadline (ms), scaled by `getConnectionAwareTimeout()` */
  protected overallRequestDeadlineMs = DEFAULT_OVERALL_REQUEST_DEADLINE_MS

  constructor(type: NodeType, kind: NodeKind, label: TNodeLabel) {
    this.type = type
    this.kind = kind
    this.label = label
    this.useFastest = nodesStorage.getUseFastest(type)

    this.ready = new Promise((resolve) => {
      this.resolve = () => {
        if (this.initialized) return

        this.initialized = true
        resolve()
      }
    })
  }

  protected async watchNodeStatusChange() {
    for (const node of this.nodes) {
      node.onStatusChange(() => {
        this.syncInitialHealthcheckStatus()
        this.updateSyncStatuses()

        this.statusUpdateCallback?.(node.getStatus())

        if (this.isActiveNode(node)) {
          // Resolve when at least one node is ready to accept requests
          this.resolve()
        }
      })
    }

    await Promise.all(this.nodes.map((node) => node.startHealthcheck()))
    this.resolve()
  }

  /**
   * Initiates healthcheck for each node.
   */
  checkHealth() {
    for (const node of this.nodes) {
      void node.startHealthcheck()
    }
  }

  updateHealthCheckInterval(interval: HealthcheckInterval) {
    for (const node of this.nodes) {
      void node.updateHealthCheckInterval(interval)
    }
  }

  /**
   * Invokes a client method.
   *
   * eth
   *   .useClient((client) => client().getTransactionCount(this.$store.state.eth.address))
   *   .then(res => logger.log("eth-client", "debug", "res", res))
   *   .catch(err => logger.log("eth-client", "warn", "err", err))
   *
   * @param cb
   */
  async useClient<T>(cb: (client: N['client']) => T) {
    return this.requestWithRetry((node) => cb(node.client))
  }

  /**
   * Returns endpoint statuses
   * @returns {Array<{ url: string, online: boolean, ping: number }>}
   */
  getNodes() {
    this.syncInitialHealthcheckStatus()
    this.updateSyncStatuses()

    return this.nodes.map((node) => node.getStatus())
  }

  /**
   * Enables/disables a node.
   */
  toggleNode(url: string, active: boolean) {
    const node = this.nodes.find((x) => x.url === url)
    if (node) {
      return node.toggleNode(active)
    }
  }

  setUseFastest(state: boolean) {
    this.useFastest = state

    nodesStorage.setUseFastest(state, this.type, this.kind)
  }

  /**
   * Registers a status update callback.
   * @param {function({url: string, ping: number, online: boolean}): void} callback callback function
   */
  onStatusUpdate(callback: typeof this.statusUpdateCallback) {
    this.statusUpdateCallback = callback
  }

  /**
   * Returns a random node.
   * @returns {ApiNode}
   */
  protected getRandomNode(onlineNodes = this.nodes.filter(this.isActiveNode)) {
    return onlineNodes[Math.floor(Math.random() * onlineNodes.length)]
  }

  /**
   * Returns the fastest node.
   */
  protected getFastestNode(onlineNodes = this.nodes.filter(this.isActiveNode)) {
    if (onlineNodes.length === 0) return undefined
    return onlineNodes.reduce((fastest, current) =>
      current.ping < fastest.ping ? current : fastest
    )
  }

  protected getNode(excludedUrls: Set<string> = new Set()) {
    const activeNodes = this.nodes.filter((node) => node.active)
    if (activeNodes.length === 0) {
      throw new AllNodesDisabledError(this.type)
    }

    const availableNodes = activeNodes.filter(
      (node) => !excludedUrls.has(node.url) && this.isActiveNode(node)
    )
    const node = this.useFastest
      ? this.getFastestNode(availableNodes)
      : this.getRandomNode(availableNodes)

    if (!node) {
      // All nodes seem to be offline: let's refresh the statuses
      this.checkHealth()
      // But there's nothing we can do right now
      throw new AllNodesOfflineError(this.type)
    }

    return node
  }

  /**
   * The indexer node URL pinned for the active transaction history pagination session.
   *
   * Indexers legitimately maintain different history depths (e.g. pruned vs full nodes),
   * different pagination offsets, or timestamp orderings. To avoid mixing incompatible
   * cursors, premature bottom latching, or unnecessary metadata fanout across operators,
   * all requests throughout an ongoing pagination session (both recent updates and older scrolls)
   * stay pinned to this single node until availability failure or session reset.
   */
  protected historyNodeUrl?: string

  /**
   * Generation counter for the history session. Incremented on session reset,
   * unpinning, or whenever the active serving node changes.
   */
  protected historySessionGeneration = 0

  /**
   * Resets the pinned history session node URL and advances session generation.
   *
   * Called when an account or wallet state is reset (e.g. logout or account switch)
   * or when a pagination session should re-evaluate node selection from scratch.
   */
  resetHistorySession() {
    this.historyNodeUrl = undefined
    this.historySessionGeneration += 1
  }

  /**
   * Returns the URL of the currently pinned history session node, if one has been established
   * and remains active. Returns `undefined` if no node is pinned or if the pinned node is inactive.
   */
  getHistoryNodeUrl(): string | undefined {
    if (this.historyNodeUrl) {
      const pinned = this.nodes.find((node) => node.url === this.historyNodeUrl)
      if (!pinned || !this.isActiveNode(pinned)) {
        return undefined
      }
    }
    return this.historyNodeUrl
  }

  /**
   * Returns the current generation counter of the history session.
   */
  getHistorySessionGeneration(): number {
    return this.historySessionGeneration
  }

  /**
   * Returns the node pinned for history pagination, or selects and pins a new active node.
   *
   * If a previously pinned node exists, remains active, and is not in `excludedUrls`,
   * it is reused to guarantee session-wide node affinity. Otherwise, an active node
   * is chosen via standard node selection, pinned as the session node, and session generation advances.
   *
   * @param excludedUrls Set of node URLs that failed or must not be chosen
   * @returns Active node instance pinned for this session
   */
  protected getHistoryNode(excludedUrls: Set<string> = new Set()): N {
    if (this.historyNodeUrl && !excludedUrls.has(this.historyNodeUrl)) {
      const pinned = this.nodes.find((node) => node.url === this.historyNodeUrl)
      if (pinned && this.isActiveNode(pinned)) {
        return pinned
      }
    }

    const node = this.getNode(excludedUrls)
    if (this.historyNodeUrl !== node.url) {
      this.historyNodeUrl = node.url
      this.historySessionGeneration += 1
    }
    return node
  }

  /**
   * Throws an error if all the nodes are offline.
   */
  assertAnyNodeOnline() {
    const onlineNodes = this.nodes.filter(this.isActiveNode)

    if (onlineNodes.length === 0) {
      throw new AllNodesOfflineError(this.type)
    }
  }

  /**
   * Updates `outOfSync` status of the nodes.
   *
   * Basic idea is the following: we look for the biggest group of nodes that have the same
   * height (considering HEIGHT_EPSILON). These nodes are considered to be in sync with the network,
   * all the others are not.
   */
  protected updateSyncStatuses() {
    if (!this.shouldUpdateSyncStatuses()) {
      return
    }

    const nodes = this.nodes.filter((x) => x.online && x.active && x.healthcheckAttemptCount > 0)

    const nodesInSync = filterSyncedNodes(nodes, this.label)

    // Finally, all the nodes from the winner list are considered to be in sync, all the
    // others are not
    for (const node of this.nodes) {
      if (!nodes.includes(node)) {
        node.outOfSync = false
        continue
      }

      node.outOfSync = !nodesInSync.nodes.includes(node)
    }
  }

  private syncInitialHealthcheckStatus() {
    const initialHealthcheckInProgress = this.nodes.some(
      (node) => node.active && node.healthcheckAttemptCount < 1
    )

    for (const node of this.nodes) {
      node.initialHealthcheckInProgress = initialHealthcheckInProgress
    }
  }

  private runAttemptWithBudgets<T>(
    startAttempt: (context: RequestAttemptContext) => Promise<T> | T,
    overallDeadlineAt: number,
    inactivityTimeoutMs?: number,
    callerSignal?: AbortSignal
  ): Promise<T> {
    if (callerSignal?.aborted) {
      return Promise.reject(
        callerSignal.reason instanceof Error ? callerSignal.reason : new RequestCancelledError()
      )
    }

    const overallRemainingMs = overallDeadlineAt - Date.now()
    if (overallRemainingMs <= 0) {
      return Promise.reject(new OverallDeadlineExceededError())
    }

    const attemptController = new AbortController()
    let settled = false
    let overallTimer: ReturnType<typeof setTimeout> | undefined
    let inactivityTimer: ReturnType<typeof setTimeout> | undefined

    const clearTimers = () => {
      if (overallTimer !== undefined) {
        clearTimeout(overallTimer)
        overallTimer = undefined
      }
      if (inactivityTimer !== undefined) {
        clearTimeout(inactivityTimer)
        inactivityTimer = undefined
      }
    }

    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        clearTimers()
        callerSignal?.removeEventListener('abort', onCallerAbort)
      }

      const fail = (error: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }

      const succeed = (value: T) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      }

      const onCallerAbort = () => {
        attemptController.abort(callerSignal?.reason)
        fail(
          callerSignal?.reason instanceof Error ? callerSignal.reason : new RequestCancelledError()
        )
      }

      if (callerSignal) {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true })
      }

      const scheduleInactivityTimer = (extraMs = 0) => {
        if (settled || inactivityTimeoutMs === undefined || inactivityTimeoutMs <= 0) return

        if (inactivityTimer !== undefined) {
          clearTimeout(inactivityTimer)
        }

        const remainingOverall = overallDeadlineAt - Date.now()
        if (remainingOverall <= 0) return

        const delayMs = Math.min(inactivityTimeoutMs + extraMs, remainingOverall)
        inactivityTimer = setTimeout(() => {
          attemptController.abort()
          fail(new InactivityTimeoutError())
        }, delayMs)
      }

      overallTimer = setTimeout(() => {
        attemptController.abort()
        fail(new OverallDeadlineExceededError())
      }, overallRemainingMs)

      scheduleInactivityTimer()

      let attemptPromise: Promise<T>
      try {
        attemptPromise = Promise.resolve(
          startAttempt({
            signal: attemptController.signal,
            touchProgress: scheduleInactivityTimer
          })
        )
      } catch (error) {
        attemptController.abort()
        fail(error)
        return
      }

      attemptPromise.then(succeed, (error) => {
        // Silence late rejections once the attempt has already been settled by a budget timeout.
        fail(error)
      })
    })
  }

  protected async requestWithRetry<T>(
    request: (node: N, context: RequestAttemptContext) => Promise<T> | T,
    options?: RequestRetryOptions
  ): Promise<T> {
    await this.ready

    const baseDeadlineMs = options?.deadlineMs ?? this.overallRequestDeadlineMs
    const deadlineAt = Date.now() + getConnectionAwareTimeout(baseDeadlineMs)
    const inactivityTimeoutMs =
      typeof options?.inactivityTimeoutMs === 'number' && options.inactivityTimeoutMs > 0
        ? getConnectionAwareTimeout(options.inactivityTimeoutMs)
        : undefined
    const callerSignal = options?.signal
    const triedNodes = new Set<string>()

    while (true) {
      if (callerSignal?.aborted) {
        throw callerSignal.reason instanceof Error
          ? callerSignal.reason
          : new RequestCancelledError()
      }

      const remainingMs = deadlineAt - Date.now()
      if (remainingMs <= 0) {
        this.checkHealth()
        throw new AllNodesOfflineError(this.type)
      }

      const node = this.getNode(triedNodes)

      try {
        return await this.runAttemptWithBudgets(
          (context) => request(node, context),
          deadlineAt,
          inactivityTimeoutMs,
          callerSignal
        )
      } catch (error) {
        if (callerSignal?.aborted || error instanceof RequestCancelledError) {
          throw error
        }

        if (error instanceof OverallDeadlineExceededError) {
          // Do not permanently disable `node` solely because the shared overall deadline cut
          // its turn short; fail the caller promptly and trigger a background healthcheck.
          this.checkHealth()
          throw new AllNodesOfflineError(this.type)
        }

        if (error instanceof InactivityTimeoutError) {
          triedNodes.add(node.url)
          this.markNodeAsUnavailable(node)
          continue
        }

        if (!this.isNodeUnavailableError(error)) {
          throw error
        }

        triedNodes.add(node.url)
        this.markNodeAsUnavailable(node)
      }
    }
  }

  /**
   * Executes a transaction history request against the pinned session node,
   * automatically failing over to an alternative active node upon availability failure.
   *
   * If the currently pinned node becomes unavailable (offline, network error, timeout),
   * it is marked unavailable, unpinned from the history session, and excluded from
   * immediate retries so the subsequent loop iteration selects and pins a replacement node.
   *
   * Each attempt receives a dedicated `AbortSignal` that is aborted when the overall deadline
   * expires or the attempt fails over, so abandoned walks stop instead of mutating store state.
   *
   * @param request Callback taking the active pinned node, generation, and cancellation signal
   */
  protected async requestHistoryWithRetry<T>(
    request: (node: N, generation: number, signal: AbortSignal) => Promise<T> | T
  ): Promise<T> {
    await this.ready

    const deadlineAt = Date.now() + getConnectionAwareTimeout(this.overallRequestDeadlineMs)
    const triedNodes = new Set<string>()

    while (true) {
      const remainingMs = deadlineAt - Date.now()
      if (remainingMs <= 0) {
        this.checkHealth()
        throw new AllNodesOfflineError(this.type)
      }

      const node = this.getHistoryNode(triedNodes)
      const generation = this.historySessionGeneration

      try {
        return await this.runAttemptWithBudgets(
          ({ signal }) => request(node, generation, signal),
          deadlineAt
        )
      } catch (error) {
        if (error instanceof OverallDeadlineExceededError) {
          this.checkHealth()
          throw new AllNodesOfflineError(this.type)
        }

        if (!this.isNodeUnavailableError(error)) {
          throw error
        }

        triedNodes.add(node.url)
        this.markNodeAsUnavailable(node)
        // Clear affinity so the retry loop picks a replacement active node and pins it
        if (this.historyNodeUrl === node.url) {
          this.historyNodeUrl = undefined
          this.historySessionGeneration += 1
        }
      }
    }
  }

  protected isNodeUnavailableError(error: unknown) {
    if (!error || typeof error !== 'object') {
      return false
    }

    if (error instanceof RequestCancelledError) {
      return false
    }

    if (isNodeOfflineError(error as Error)) {
      return true
    }

    const networkError = error as {
      response?: unknown
      request?: unknown
      code?: string
      name?: string
      message?: string
    }

    if (
      networkError.code === 'ERR_CANCELED' ||
      networkError.name === 'CanceledError' ||
      networkError.name === 'AbortError' ||
      networkError.name === 'SessionChangedError'
    ) {
      return false
    }

    if (!networkError.response && networkError.request) {
      return true
    }

    // Any server-side failure makes this node unsuitable for the current history
    // walk. Retry on one replacement node instead of mixing pages across datasets.
    const status = (networkError.response as { status?: number } | undefined)?.status
    if (status && status >= 500 && status < 600) {
      return true
    }

    const offlineCodes = new Set([
      'ECONNABORTED',
      'ECONNREFUSED',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'ENOTFOUND',
      'ERR_NETWORK',
      'ETIMEDOUT'
    ])

    if (networkError.code && offlineCodes.has(networkError.code)) {
      return true
    }

    const message = (networkError.message || '').toLowerCase()

    return message.includes('failed to fetch') || message.includes('network error')
  }

  protected markNodeAsUnavailable(node: N) {
    node.online = false
    node.ping = Infinity
    node.outOfSync = false

    this.syncInitialHealthcheckStatus()
    this.updateSyncStatuses()
    this.statusUpdateCallback?.(node.getStatus())
  }

  private shouldUpdateSyncStatuses() {
    const activeNodes = this.nodes.filter((node) => node.active)

    if (activeNodes.length === 0) {
      return false
    }

    const respondedInitially = activeNodes.filter((node) => node.healthcheckAttemptCount > 0).length
    const initialHealthcheckInProgress = respondedInitially < activeNodes.length

    if (initialHealthcheckInProgress) {
      return respondedInitially / activeNodes.length >= INITIAL_HEALTHCHECK_SYNC_THRESHOLD
    }

    const [firstNode] = activeNodes
    const allNodesReachedSameAttemptCount = activeNodes.every(
      (node) => node.healthcheckAttemptCount === firstNode.healthcheckAttemptCount
    )

    return allNodesReachedSameAttemptCount
  }

  protected isActiveNode(node: Node) {
    return (
      node.online &&
      node.active &&
      !node.outOfSync &&
      node.hasMinNodeVersion() &&
      node.hasSupportedProtocol
    )
  }
}
