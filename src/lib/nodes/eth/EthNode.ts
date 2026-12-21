import Web3Eth from 'web3-eth'
import { HttpProvider } from 'web3-providers-http'
import type { EthExecutionAPI, Web3APIMethod, Web3APIPayload, Web3APIReturnType } from 'web3-types'
import { Node } from '@/lib/nodes/abstract.node'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { NodeOfflineError } from '@/lib/nodes/utils/errors'
import { getConnectionAwareTimeout } from '@/lib/network/connection'
import { formatEthVersion } from '@/lib/nodes/utils/nodeVersionFormatters'
import type { NodeInfo } from '@/types/wallets'

const DEFAULT_ETH_REQUEST_TIMEOUT_MS = 25_000

/**
 * Wraps `HttpProvider.request()` with an `AbortController` timeout so every JSON-RPC call —
 * including `getTransactionCount` inside the shared send queue — is bounded and cancels cleanly.
 */
class TimeoutHttpProvider extends HttpProvider {
  override async request<
    Method extends Web3APIMethod<EthExecutionAPI>,
    ResultType = Web3APIReturnType<EthExecutionAPI, Method>
  >(payload: Web3APIPayload<EthExecutionAPI, Method>, requestOptions?: RequestInit) {
    const controller = new AbortController()
    const timeoutMs = getConnectionAwareTimeout(DEFAULT_ETH_REQUEST_TIMEOUT_MS)
    const timeoutId = setTimeout(() => {
      controller.abort()
    }, timeoutMs)

    const existingSignal = requestOptions?.signal
    const onExternalAbort = () => controller.abort()
    if (existingSignal) {
      if (existingSignal.aborted) {
        controller.abort()
      } else {
        existingSignal.addEventListener('abort', onExternalAbort, { once: true })
      }
    }

    try {
      return await super.request<Method, ResultType>(payload, {
        ...requestOptions,
        signal: controller.signal
      })
    } catch (error) {
      if (controller.signal.aborted && !existingSignal?.aborted) {
        throw new NodeOfflineError()
      }
      throw error
    } finally {
      clearTimeout(timeoutId)
      existingSignal?.removeEventListener('abort', onExternalAbort)
    }
  }
}

/**
 * Encapsulates a node. Provides methods to send API-requests
 * to the node and verify is status (online/offline, version, ping, etc.)
 */
export class EthNode extends Node<() => Web3Eth> {
  clientName = ''

  constructor(url: NodeInfo) {
    super(url, 'eth', 'node', NODE_LABELS.EthNode)
  }

  /**
   * Create a new client for main URL or alt IP on each call.
   * @returns { Web3Eth } Web3 Ethereum module instance.
   */
  protected buildClient(): () => Web3Eth {
    const clientMain = new Web3Eth(new TimeoutHttpProvider(this.url))

    if (this.altIp) {
      const clientAlt = new Web3Eth(new TimeoutHttpProvider(this.altIp))

      return () => (this.preferDomain ? clientMain : clientAlt)
    } else {
      return () => clientMain
    }
  }

  protected async checkHealth() {
    const time = Date.now()
    const block = await this.client().getBlock('latest')

    return {
      height: Number(block.number),
      ping: Date.now() - time,
      tipTime: Number(block.timestamp)
    }
  }

  protected async fetchNodeVersion(): Promise<void> {
    try {
      const nodeInfo = await this.client().getNodeInfo()
      const { clientName, simplifiedVersion } = formatEthVersion(nodeInfo)

      this.version = simplifiedVersion
      this.clientName = clientName
    } catch {
      // Ignore transient/unsupported web3_clientVersion failures during background startup
    }
  }

  displayVersion(): string {
    return this.clientName && this.version ? `${this.clientName}/${this.version}` : ''
  }
}
