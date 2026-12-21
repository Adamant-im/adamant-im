import { TNodeLabel } from '@/lib/nodes/constants'
import { getNodeSyncThreshold } from './getHealthcheckConfig'

interface Node {
  height: number
  tipTime?: number
}

/**
 * How old the latest block of a node may be before the node is considered stuck, in seconds.
 * Far above the usual block interval, so that a slow block does not disqualify a healthy node.
 */
const MAX_TIP_AGE_SECONDS: Partial<Record<TNodeLabel, number>> = {
  'btc-node': 3 * 60 * 60,
  'btc-indexer': 3 * 60 * 60,
  'dash-node': 60 * 60,
  'doge-node': 60 * 60,
  'eth-node': 10 * 60,
  'rates-info': 3 * 60 * 60
}

function isStuck(node: Node, nodeLabel: TNodeLabel): boolean {
  const maxAge = MAX_TIP_AGE_SECONDS[nodeLabel]
  if (!maxAge || !node.tipTime) return false

  return Date.now() / 1000 - node.tipTime > maxAge
}

type GroupNodes<N extends Node> = {
  height: number
  nodes: N[]
}

/**
 * Basic idea is the following: we look for the biggest group of nodes that have the same
 * height (considering HEIGHT_EPSILON). These nodes are considered to be in sync with the network,
 * all the others are not.
 */
export function filterSyncedNodes<N extends Node>(
  nodes: N[],
  nodeLabel: TNodeLabel
): GroupNodes<N> {
  const validNodes = nodes.filter(
    (node) => typeof node.height === 'number' && Number.isFinite(node.height) && node.height >= 0
  )

  if (validNodes.length === 0) {
    return {
      height: 0,
      nodes: []
    }
  }

  // Exclude stuck nodes before height clustering so a malicious node mirroring an old height
  // cannot pair with a genuinely stuck honest node to outvote a healthy synced node.
  // If every node looks stuck, the device clock is the likely reason — fall back to all valid nodes.
  const movingNodes = validNodes.filter((node) => !isStuck(node, nodeLabel))
  const candidates = movingNodes.length > 0 ? movingNodes : validNodes
  const heightEpsilon = getNodeSyncThreshold(nodeLabel)

  // For each candidate node we take its height and list of candidates that have the same height ± epsilon
  const groups = candidates.map((node) => {
    return {
      /** In case of "win" this height will be considered to be real height of the network */
      height: node.height,
      /** List of nodes with the same (or close) height, including current one */
      nodes: candidates.filter((x) => Math.abs(node.height - x.height) <= heightEpsilon)
    }
  })

  /** A group with the longest same-height nodes list wins.
   * If two groups have the same number of nodes,
   * the one with the biggest height wins.
   * */
  const winner = groups.reduce((acc, curr) => {
    const hasMoreNodes = curr.nodes.length > acc.nodes.length
    const hasSameNodeCountAtHigherHeight =
      curr.nodes.length === acc.nodes.length && curr.height > acc.height

    if (hasMoreNodes || hasSameNodeCountAtHigherHeight) {
      return curr
    }

    return acc
  })

  // No two moving nodes agree, e.g. there are only two of them. The highest one cannot be trusted
  // just because of its height: a node reporting a made-up height would push honest ones out.
  if (candidates.length > 1 && winner.nodes.length <= 1) {
    return {
      height: winner.height,
      nodes: [...candidates]
    }
  }

  return winner
}
