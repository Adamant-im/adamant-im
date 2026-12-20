import Web3Eth from 'web3-eth'
import { HttpProvider } from 'web3-providers-http'
import { Node } from '@/lib/nodes/abstract.node'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { NodeOfflineError } from '@/lib/nodes/utils/errors'
import { getConnectionAwareTimeout } from '@/lib/network/connection'
import { formatEthVersion } from '@/lib/nodes/utils/nodeVersionFormatters'
import type { NodeInfo } from '@/types/wallets'

const DEFAULT_ETH_REQUEST_TIMEOUT_MS = 25_000

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  return Promise.race<T>([
    promise,
    new Promise<T>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new NodeOfflineError())
      }, timeoutMs)
    })
  ]).finally(() => {
    if (timeoutId) {
      clearTimeout(timeoutId)
    }
  })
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
    const clientMain = new Web3Eth(new HttpProvider(this.url))

    if (this.altIp) {
      const clientAlt = new Web3Eth(new HttpProvider(this.altIp))

      return () => (this.preferDomain ? clientMain : clientAlt)
    } else {
      return () => clientMain
    }
  }

  protected async checkHealth() {
    const time = Date.now()
    const block = await withTimeout(
      this.client().getBlock('latest'),
      getConnectionAwareTimeout(DEFAULT_ETH_REQUEST_TIMEOUT_MS)
    )

    return {
      height: Number(block.number),
      ping: Date.now() - time,
      tipTime: Number(block.timestamp)
    }
  }

  protected async fetchNodeVersion(): Promise<void> {
    try {
      const nodeInfo = await withTimeout(
        this.client().getNodeInfo(),
        getConnectionAwareTimeout(DEFAULT_ETH_REQUEST_TIMEOUT_MS)
      )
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
