import { beforeEach, describe, expect, it, vi } from 'vitest'

import adamant from '@/lib/adamant'
import { AdmClient, type AdmTransactionRecord } from '../adm/AdmClient'
import type { AdmNode } from '../adm/AdmNode'
import { isAllNodesOfflineError, NodeOfflineError } from '../utils/errors'

const ID = '42'
const included = { id: ID, amount: 1, height: 100, blockId: '7', confirmations: 3 }
const pending = { id: ID, amount: 1 }
const isAcceptable = (record: AdmTransactionRecord) => record.id === ID && record.amount === 1

type Answer = AdmTransactionRecord | null | Error

/** Creates a client whose nodes are asked in order and give the specified answers */
function createClient(answers: Answer[]) {
  const client = new AdmClient(answers.map((_, index) => ({ url: `https://node${index}.example` })))
  const asked: number[] = []

  client.ready = Promise.resolve()
  vi.spyOn(client, 'checkHealth').mockImplementation(() => {})
  const internals = client as unknown as { getRandomNode: (nodes: AdmNode[]) => AdmNode }
  vi.spyOn(internals, 'getRandomNode').mockImplementation((nodes) => nodes[0])
  client.useFastest = false

  client.nodes.forEach((node, index) => {
    clearTimeout(node.timer)
    node.online = true
    node.hasSupportedProtocol = true
    node.outOfSync = false
    vi.spyOn(node, 'hasMinNodeVersion').mockReturnValue(true)
    vi.spyOn(node, 'request').mockImplementation(async ({ url }) => {
      if (url === '/api/transactions/get') asked.push(index)
      const answer = answers[index]
      if (answer instanceof Error) throw answer

      return answer ? { success: true, transaction: answer } : { success: false }
    })
  })

  return { client, asked, lookup: () => client.getTransactionWithCorroboration(ID, isAcceptable) }
}

describe('AdmClient.getTransactionWithCorroboration', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('confirms the inclusion when two nodes name the same block', async () => {
    const { lookup, asked } = createClient([included, { ...included, confirmations: 9 }, included])

    await expect(lookup()).resolves.toMatchObject({ isInclusionCorroborated: true })
    expect(asked).toEqual([0, 1])
  })

  it('lets no single node block or forge the confirmation', async () => {
    const forged = { ...included, amount: 999 }
    const otherBlock = { ...included, blockId: '8' }
    const { lookup } = createClient([forged, otherBlock, included, included])

    const result = await lookup()

    expect(result.isInclusionCorroborated).toBe(true)
    expect(result.transaction).toMatchObject({ amount: 1, blockId: '7' })
  })

  it('does not count a forged record as the second confirmation', async () => {
    const forged = { ...included, amount: 999 }

    for (const answers of [
      [included, forged],
      [forged, included]
    ]) {
      await expect(createClient(answers).lookup()).resolves.toEqual({
        transaction: included,
        isInclusionCorroborated: false
      })
    }
  })

  it('does not confirm when the nodes name different blocks', async () => {
    const { lookup } = createClient([included, { ...included, blockId: '8' }])

    await expect(lookup()).resolves.toMatchObject({
      transaction: included,
      isInclusionCorroborated: false
    })
  })

  it('checks peer nodes when the first record is still unconfirmed and corroborates on agreement', async () => {
    for (const answers of [
      [pending, included, included],
      [included, pending, included]
    ]) {
      await expect(createClient(answers).lookup()).resolves.toEqual({
        transaction: included,
        isInclusionCorroborated: true
      })
    }

    const { lookup, asked } = createClient([pending, pending])
    await expect(lookup()).resolves.toEqual({
      transaction: pending,
      isInclusionCorroborated: false
    })
    expect(asked).toEqual([0, 1])
  })

  it('skips unavailable nodes and fails only when none answers', async () => {
    const { lookup } = createClient([new NodeOfflineError(), included, included])
    await expect(lookup()).resolves.toMatchObject({ isInclusionCorroborated: true })

    const offline = createClient([new NodeOfflineError(), new NodeOfflineError()])
    await expect(offline.lookup()).rejects.toSatisfy(isAllNodesOfflineError)
  })

  it('reports an unknown transaction as not found', async () => {
    const { lookup } = createClient([null, included])

    await expect(lookup()).resolves.toEqual({ transaction: null, isInclusionCorroborated: false })
  })
})

describe('AdmClient signing time', () => {
  const HOUR = 3600

  async function getSigningDelta(deltas: (number | null)[]) {
    const { client } = createClient(deltas.map(() => null))
    client.nodes.forEach((node, index) => {
      const delta = deltas[index]
      node.timeDelta = delta ?? 0
      node.isTimeDeltaKnown = delta !== null
    })
    let used: number | undefined
    await client.post('/api/transactions/process', ({ timeDelta }) => {
      used = timeDelta
      return {}
    })

    return used
  }

  it('keeps the full correction of a device whose clock is hours off', async () => {
    expect(await getSigningDelta([7 * HOUR, 7 * HOUR + 1, 7 * HOUR + 2])).toBe(7 * HOUR)
  })

  it('treats already-processed and already-confirmed retry responses for the exact signed tx ID as success', async () => {
    const keypair: any = adamant.makeKeypair(
      adamant.createPassphraseHash(
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
      )
    )
    const senderPublicKey = Buffer.from(keypair.publicKey).toString('hex')
    const senderId = adamant.getAddressFromPublicKey(senderPublicKey)
    const unsignedTx: Record<string, any> = {
      type: 0,
      amount: 100_000_000,
      fee: 50_000_000,
      timestamp: 250_000_000,
      senderId,
      senderPublicKey,
      recipientId: 'U9999999999999999999',
      asset: {}
    }
    unsignedTx.signature = adamant.transactionSign(unsignedTx, keypair)
    const expectedId = adamant.getTransactionId(unsignedTx)

    for (const duplicateError of [
      `Transaction is already processed: ${expectedId}`,
      `Transaction is already confirmed: ${expectedId}`
    ]) {
      const { client } = createClient([null, null])
      const requestNode1 = vi.fn().mockRejectedValue(new NodeOfflineError())
      const requestNode2 = vi.fn().mockResolvedValue({
        success: false,
        error: duplicateError
      })
      client.nodes[0].request = requestNode1
      client.nodes[1].request = requestNode2

      const result = await client.post('/api/transactions/process', () => ({
        transaction: unsignedTx
      }))
      expect(result).toMatchObject({
        success: true,
        transactionId: expectedId
      })
      expect(requestNode1).toHaveBeenCalledTimes(1)
      expect(requestNode2).toHaveBeenCalledTimes(1)
    }

    // A conflicting ID in an "already processed" error must NOT be promoted to success
    const { client: conflictClient } = createClient([null, null])
    conflictClient.nodes[0].request = vi.fn().mockRejectedValue(new NodeOfflineError())
    conflictClient.nodes[1].request = vi.fn().mockResolvedValue({
      success: false,
      error: 'Transaction is already processed: 9999999999999999999'
    })
    const conflictResult = await conflictClient.post('/api/transactions/process', () => ({
      transaction: unsignedTx
    }))
    expect(conflictResult.success).toBe(false)
    expect(conflictResult.transactionId).toBeUndefined()
  })

  it('does not believe a node that disagrees with the others', async () => {
    expect(await getSigningDelta([99 * HOUR, 1, 2])).toBe(2)
    expect(await getSigningDelta([-99 * HOUR, 3])).toBe(3)
  })

  it('uses the time of other nodes when the chosen one has not reported it yet', async () => {
    expect(await getSigningDelta([null, 5 * HOUR])).toBe(5 * HOUR)
  })
})
