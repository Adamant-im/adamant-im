import { TNodeLabel } from '@/lib/nodes/constants'
import { getNodeSyncThreshold } from './getHealthcheckConfig'

interface Node {
  height: number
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
  if (nodes.length === 0) {
    return {
      height: 0,
      nodes: []
    }
  }

  const heightEpsilon = getNodeSyncThreshold(nodeLabel)

  // For each node we take its height and list of nodes that have the same height ± epsilon
  const groups = nodes.map((node) => {
    return {
      /** In case of "win" this height will be considered to be real height of the network */
      height: node.height,
      /** List of nodes with the same (or close) height, including current one */
      nodes: nodes.filter((x) => Math.abs(node.height - x.height) <= heightEpsilon)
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

  // Prevent a single malicious node reporting a fabricated high height from eclipsing
  // honest peers when no quorum of >= 2 agreeing nodes exists (e.g. a 1-vs-1 tie).
  if (nodes.length > 1 && winner.nodes.length <= 1) {
    return {
      height: winner.height,
      nodes: [...nodes]
    }
  }

  return winner
}
