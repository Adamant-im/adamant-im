import { AxiosRequestConfig } from 'axios'
import { NODE_LABELS } from '@/lib/nodes/constants'
import type { NodeInfo } from '@/types/wallets'
import { GetTransactionsParams } from './types/client/get-transactions-params'
import { GetTimestampGroupParams } from './types/client/get-timestamp-group-params'
import { GetTransactionsRequest } from './types/api/get-transactions/get-transactions.request'
import { Endpoints } from './types/api/endpoints'
import { EthIndexer } from './EthIndexer'
import {
  isMatchingIndexedTransaction,
  isStatementTimeoutError,
  normalizeTransaction
} from './utils'
import { Transaction } from './types/api/get-transactions/transaction'
import { Client, RequestCancelledError } from '../abstract.client'
import { NodeOfflineError } from '../utils/errors'
import type { EthTransaction } from '@/lib/nodes/types/transaction'

/**
 * Default number of transactions to fetch when the caller does not
 * specify a limit. Keeps every `/ethtxs` query bounded.
 */
const DEFAULT_LIMIT = 25

type TimeOrder = 'time.asc' | 'time.desc'

/** Issues one `/ethtxs` query, either with node failover or pinned to one node */
type EthtxsSender = (params: GetTransactionsRequest) => Promise<Transaction[]>

/**
 * One page of indexer history with raw pagination occupancy and timestamp bounds
 * kept separate from the verified/normalized rows so dropped rows cannot truncate
 * history or stall timestamp cursors.
 */
export type EthIndexerHistoryPage = {
  items: EthTransaction[]
  rawCount: number
  rawMinTime: number | null
  rawMaxTime: number | null
}

/**
 * History reader bound to a single indexer for the whole walk it is passed to
 */
export type EthIndexerHistorySession = {
  /** URL of the indexer serving this walk. Cursors are only valid against it */
  node: string
  /** Generation counter of the history session */
  generation: number
  /** Per-walk cancellation signal aborted when the overall deadline expires or failover occurs */
  signal?: AbortSignal
  getTransactions(params: GetTransactionsParams): Promise<EthTransaction[]>
  getTransactionsPage(params: GetTransactionsParams): Promise<EthIndexerHistoryPage>
  getTimestampGroup(params: GetTimestampGroupParams): Promise<EthTransaction[]>
  getTimestampGroupPage(params: GetTimestampGroupParams): Promise<EthIndexerHistoryPage>
}

const HEX_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/

function assertValidEthHexAddress(value: string, label: string): string {
  if (typeof value !== 'string' || !HEX_ADDRESS_PATTERN.test(value)) {
    throw new Error(`Invalid Ethereum ${label} for indexer query`)
  }
  return value
}

function assertFiniteTimestamp(value: number, label: string): number {
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid ${label} timestamp for indexer query`)
  }
  return Math.trunc(value)
}

/**
 * Plain code-unit comparison, on purpose: it is locale-independent, unlike
 * `localeCompare`, so the resulting order is the same on every platform
 */
function compareHashes(a: string, b: string): number {
  if (a === b) return 0

  return a < b ? -1 : 1
}

export class EthIndexerClient extends Client<EthIndexer> {
  constructor(endpoints: NodeInfo[] = [], minNodeVersion = '0.0.0') {
    super('eth', 'service', NODE_LABELS.EthIndexer)
    this.nodes = endpoints.map((endpoint) => new EthIndexer(endpoint))
    this.minNodeVersion = minNodeVersion

    void this.watchNodeStatusChange()
  }

  /**
   * Performs a request against one specific indexer
   */
  private async requestFrom<E extends keyof Endpoints>(
    node: EthIndexer,
    endpoint: E,
    params?: Endpoints[E]['params'],
    axiosRequestConfig?: AxiosRequestConfig<Endpoints[E]['params'], Endpoints[E]['params']>
  ): Promise<Endpoints[E]['result']> {
    try {
      return await node.request(endpoint, params, axiosRequestConfig)
    } catch (error) {
      // A statement timeout arrives as HTTP 500, which `requestWithRetry` does
      // not treat as node unavailability. This indexer cannot serve the query,
      // so report it as offline and let the retry pick another one
      if (isStatementTimeoutError(error)) {
        throw new NodeOfflineError()
      }

      throw error
    }
  }

  private async request<E extends keyof Endpoints>(
    endpoint: E,
    params?: Endpoints[E]['params'],
    axiosRequestConfig?: AxiosRequestConfig<Endpoints[E]['params'], Endpoints[E]['params']>
  ): Promise<Endpoints[E]['result']> {
    return this.requestWithRetry(
      (node, context) =>
        this.requestFrom(node, endpoint, params, {
          ...axiosRequestConfig,
          ...(context?.signal ? { signal: context.signal } : {})
        }),
      { signal: axiosRequestConfig?.signal as AbortSignal | undefined }
    )
  }

  /**
   * Runs a whole history walk against the pinned session indexer.
   *
   * Indexers legitimately keep different history depths, and a pruned one answers
   * the same query with a shorter dataset. A boundary, cursor or offset proven
   * against one node therefore means nothing on another, and picking a node per
   * request — which is what `requestWithRetry` does — can mix two datasets inside
   * one page, since the sender and recipient halves are separate requests.
   *
   * Every request goes to the pinned session node via `requestHistoryWithRetry`.
   * If the node becomes unavailable, session affinity is cleared and the walk
   * is restarted on a replacement node from whatever the store has already proven,
   * instead of continuing a cursor into a different dataset.
   *
   * @param walk Callback receiving the scoped session bound to the selected node
   */
  async walkHistory<T>(walk: (session: EthIndexerHistorySession) => Promise<T>): Promise<T> {
    return this.requestHistoryWithRetry((node, generation, signal) =>
      walk(this.createSession(node, generation, signal))
    )
  }

  private createSession(
    node: EthIndexer,
    generation: number,
    signal?: AbortSignal
  ): EthIndexerHistorySession {
    const send: EthtxsSender = (params) => {
      if (signal?.aborted) {
        return Promise.reject(new RequestCancelledError('ETH history walk cancelled'))
      }

      return this.requestFrom(node, 'GET /ethtxs', params, signal ? { signal } : undefined)
    }

    return {
      node: node.url,
      generation,
      signal,
      getTransactions: (params) =>
        this.queryTransactionsPage(send, params).then((page) => page.items),
      getTransactionsPage: (params) => this.queryTransactionsPage(send, params),
      getTimestampGroup: (params) =>
        this.queryTimestampGroupPage(send, params).then((page) => page.items),
      getTimestampGroupPage: (params) => this.queryTimestampGroupPage(send, params)
    }
  }

  /**
   * Address part of a `/ethtxs` filter: either ERC-20 transfers of one contract
   * or native transfers where the address is the sender or the recipient
   */
  private buildAddressFilters(address: string, contract?: string): string[] {
    const safeAddress = assertValidEthHexAddress(address, 'address')

    if (contract) {
      const safeContract = assertValidEthHexAddress(contract, 'contract')
      return [
        `txto.eq.${safeContract}`,
        `or(txfrom.eq.${safeAddress},contract_to.eq.000000000000000000000000${safeAddress.replace(
          '0x',
          ''
        )})`
      ]
    }

    return ['contract_to.eq.', `or(txfrom.eq.${safeAddress},txto.eq.${safeAddress})`]
  }

  /**
   * Builds a PostgREST query for native ETH transactions where the given
   * address is the sender or the recipient and no token contract is involved
   */
  private buildNativeEthQuery(
    address: string,
    direction: 'txfrom' | 'txto',
    order: TimeOrder,
    from?: number,
    to?: number
  ): GetTransactionsRequest {
    const safeAddress = assertValidEthHexAddress(address, 'address')
    const filters = [`${direction}.eq.${safeAddress}`, 'contract_to.eq.']

    if (from) {
      filters.push(`time.gte.${assertFiniteTimestamp(from, 'from')}`)
    }
    if (to) {
      filters.push(`time.lte.${assertFiniteTimestamp(to, 'to')}`)
    }

    return {
      and: `(${filters.join(',')})`,
      order
    }
  }

  /**
   * Fetches one side (sent or received) of native ETH history.
   * The query is always bounded by `limit` so PostgREST never scans an unbounded set
   */
  private async fetchNativeEthSide(
    send: EthtxsSender,
    address: string,
    direction: 'txfrom' | 'txto',
    limit: number,
    order: TimeOrder,
    from?: number,
    to?: number
  ): Promise<Transaction[]> {
    const requestParams = this.buildNativeEthQuery(address, direction, order, from, to)

    return send({
      ...requestParams,
      limit
    })
  }

  /**
   * Query transactions history. Each request picks a node on its own: use
   * `walkHistory` when several requests have to agree on one dataset
   */
  async getTransactions(params: GetTransactionsParams) {
    const page = await this.queryTransactionsPage(
      (request) => this.request('GET /ethtxs', request),
      params
    )
    return page.items
  }

  async getTransactionsPage(params: GetTransactionsParams): Promise<EthIndexerHistoryPage> {
    return this.queryTransactionsPage((request) => this.request('GET /ethtxs', request), params)
  }

  private async queryTransactionsPage(
    send: EthtxsSender,
    params: GetTransactionsParams
  ): Promise<EthIndexerHistoryPage> {
    const { address, contract, from, to, limit, decimals, order = 'time.desc' } = params

    // Every query must carry an explicit limit so PostgREST never scans
    // the whole matching set (see issue #975)
    const effectiveLimit = limit ?? DEFAULT_LIMIT
    const ascending = order === 'time.asc'

    let transactions: Transaction[]

    if (contract) {
      // ERC-20 transfers: constrain by the token contract and bound by limit
      const filters = this.buildAddressFilters(address, contract)

      if (from) {
        filters.push(`time.gte.${assertFiniteTimestamp(from, 'from')}`)
      }
      if (to) {
        filters.push(`time.lte.${assertFiniteTimestamp(to, 'to')}`)
      }

      transactions = await send({
        and: `(${filters.join(',')})`,
        order,
        limit: effectiveLimit
      })
    } else {
      // Native ETH: run two indexed queries (sender side and recipient side),
      // each bounded by limit, then merge client-side. A single
      // `or(txfrom,txto)` + `order=time.desc` query may pick a backward
      // `time_index` scan and stall PostgREST on a large index
      const [sent, received] = await Promise.all([
        this.fetchNativeEthSide(send, address, 'txfrom', effectiveLimit, order, from, to),
        this.fetchNativeEthSide(send, address, 'txto', effectiveLimit, order, from, to)
      ])

      // Deduplicate self-transfers that appear in both sender and recipient queries
      const seen = new Set<string>()
      transactions = [...sent, ...received].filter((tx) => {
        if (seen.has(tx.txhash)) return false
        seen.add(tx.txhash)
        return true
      })
    }

    // Slice in the requested direction: for `time.asc` the caller expects the
    // oldest `limit` records above the boundary, not the newest ones.
    // `time` is a block timestamp, so records can tie: `txhash` breaks the tie to
    // keep the merge — and therefore which records survive the slice —
    // independent of the order the two queries happened to return in
    const rawSlice = transactions
      .sort((a, b) =>
        ascending
          ? a.time - b.time || compareHashes(a.txhash, b.txhash)
          : b.time - a.time || compareHashes(b.txhash, a.txhash)
      )
      .slice(0, effectiveLimit)
    const rawTimes = rawSlice.map((tx) => tx.time).filter((time) => Number.isFinite(time))
    const items = rawSlice
      .filter((transaction) => isMatchingIndexedTransaction(transaction, address, contract))
      .map((transaction) => normalizeTransaction(transaction, address, decimals, contract))

    return {
      items,
      rawCount: rawSlice.length,
      rawMinTime: rawTimes.length > 0 ? Math.min(...rawTimes) : null,
      rawMaxTime: rawTimes.length > 0 ? Math.max(...rawTimes) : null
    }
  }

  /**
   * Reads one page of the transactions that share an exact block timestamp.
   *
   * `time` is a block timestamp and is not unique, so such a group may not fit
   * into a single page and cannot be walked with a `time` cursor at all. The
   * order is made total by `txhash`, which makes `offset` paging over the group
   * deterministic, and the caller pages until a short page ends the group.
   *
   * Unlike the general native-ETH query this one is not split per direction:
   * an `offset` into one side is not an `offset` into the merged result. It is
   * safe to keep as a single query because the exact `time` equality restricts
   * the scan to one block instead of the whole `time` index.
   */
  async getTimestampGroup(params: GetTimestampGroupParams) {
    const page = await this.queryTimestampGroupPage(
      (request) => this.request('GET /ethtxs', request),
      params
    )
    return page.items
  }

  async getTimestampGroupPage(params: GetTimestampGroupParams): Promise<EthIndexerHistoryPage> {
    return this.queryTimestampGroupPage((request) => this.request('GET /ethtxs', request), params)
  }

  private async queryTimestampGroupPage(
    send: EthtxsSender,
    params: GetTimestampGroupParams
  ): Promise<EthIndexerHistoryPage> {
    const { address, contract, time, limit = DEFAULT_LIMIT, offset = 0, decimals } = params

    const safeTime = assertFiniteTimestamp(time, 'time')
    const filters = [
      ...this.buildAddressFilters(address, contract),
      `time.gte.${safeTime}`,
      `time.lte.${safeTime}`
    ]

    const transactions = await send({
      and: `(${filters.join(',')})`,
      order: 'time.asc,txhash.asc',
      limit,
      offset
    })

    const rawTimes = transactions.map((tx) => tx.time).filter((t) => Number.isFinite(t))
    const items = transactions
      .filter((transaction) => isMatchingIndexedTransaction(transaction, address, contract))
      .map((transaction) => normalizeTransaction(transaction, address, decimals, contract))

    return {
      items,
      rawCount: transactions.length,
      rawMinTime: rawTimes.length > 0 ? Math.min(...rawTimes) : null,
      rawMaxTime: rawTimes.length > 0 ? Math.max(...rawTimes) : null
    }
  }
}
