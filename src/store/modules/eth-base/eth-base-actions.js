import BigNumber from 'bignumber.js'

import * as utils from '../../../lib/eth-utils'
import adm from '../../../lib/nodes/adm'
import ethIndexer from '../../../lib/nodes/eth-indexer'
import {
  assertNoPendingTransaction,
  ETH_SHARED_NONCE_LOCK_KEY,
  invalidatePendingTransaction,
  createPendingTransaction,
  PendingTxStore,
  runInSendQueue
} from '../../../lib/pending-transactions'
import { signTransaction, TransactionFactory } from 'web3-eth-accounts'
import api from '@/lib/nodes/eth'
import {
  isAllNodesDisabledError,
  isAllNodesOfflineError,
  isNodeOfflineError
} from '@/lib/nodes/utils/errors'
import EthContract from 'web3-eth-contract'
import { isErc20 } from '@/lib/constants'
import { isStringEqualCI } from '@/lib/textHelpers'
import Erc20 from '../erc20/erc20.abi.json'
import { Base64 } from 'js-base64'
import { logger } from '@/utils/devTools/logger'
import { createSessionGuard, SessionChangedError } from '@/lib/accountSession'
import { RequestCancelledError } from '@/lib/nodes/abstract.client'
import { clearEthAccountSecrets, getEthPrivateKey, setEthAccountSecrets } from './eth-key-vault'

const MIN_ESTIMATED_GAS_LIMIT = 21_000
const MAX_ESTIMATED_GAS_LIMIT = 1_000_000

const UNCERTAIN_BROADCAST_MESSAGE_RE =
  /timeout|timed out|network error|failed to fetch|fetch failed|load failed|abort|econnreset|etimedout|econnrefused|epipe|socket hang up|unexpected token|invalid json|not valid json|unexpected end of json|\bstatus\s+code\s+50[234]\b/i

function isUncertainBroadcastError(error) {
  if (!error) return false
  if (
    isNodeOfflineError(error) ||
    isAllNodesOfflineError(error) ||
    isAllNodesDisabledError(error)
  ) {
    return true
  }
  if (
    error instanceof SyntaxError ||
    error instanceof TypeError ||
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    error.name === 'FetchError' ||
    error.name === 'ConnectionError' ||
    error.name === 'ConnectionTimeoutError'
  ) {
    return true
  }
  const status = Number(error.response?.status ?? error.statusCode ?? error.status)
  if (status === 502 || status === 503 || status === 504) {
    return true
  }
  // A web3 ResponseError without a numeric JSON-RPC innerError.code came from a non-JSON-RPC
  // response (for example an HTTP gateway error or malformed proxy body): treat it as uncertain
  // so the shared nonce reservation is not released without an explicit node rejection.
  if (
    (error.name === 'ResponseError' || error.name === 'InvalidResponseError') &&
    !Number.isInteger(error.innerError?.code)
  ) {
    return true
  }

  const message = typeof error.message === 'string' ? error.message : String(error)
  return UNCERTAIN_BROADCAST_MESSAGE_RE.test(message)
}

const normalizeHistoryPage = (result) => {
  if (!result) return null
  if (Array.isArray(result)) {
    const times = result.map((tx) => tx.time).filter((time) => Number.isFinite(time))
    return {
      items: result,
      rawCount: result.length,
      rawMinTime: times.length > 0 ? Math.min(...times) : null,
      rawMaxTime: times.length > 0 ? Math.max(...times) : null
    }
  }
  return result
}

const assertWalkActive = (accountSession, session) => {
  accountSession.assertActive()
  if (session?.signal?.aborted) {
    throw new RequestCancelledError('ETH history walk cancelled')
  }
}

const runHistoryFetch = async (accountSession, session, fetchFn) => {
  assertWalkActive(accountSession, session)
  try {
    const result = await fetchFn()
    assertWalkActive(accountSession, session)
    return result
  } catch (error) {
    if (!accountSession.isActive()) {
      throw new SessionChangedError()
    }
    if (session?.signal?.aborted) {
      throw new RequestCancelledError('ETH history walk cancelled')
    }
    throw error
  }
}

const fetchHistoryPage = async (session, options, accountSession) =>
  normalizeHistoryPage(
    await runHistoryFetch(accountSession, session, () =>
      session.getTransactionsPage
        ? session.getTransactionsPage(options)
        : session.getTransactions(options)
    )
  )

const fetchTimestampGroupPage = async (session, options, accountSession) =>
  normalizeHistoryPage(
    await runHistoryFetch(accountSession, session, () =>
      session.getTimestampGroupPage
        ? session.getTimestampGroupPage(options)
        : session.getTimestampGroup(options)
    )
  )

/** Interval between attempts to fetch the registered tx details */
const CHUNK_SIZE = 25

/**
 * Hard cap on pages fetched by a single `getNewTransactions` run. Guards against
 * a stale or misbehaving indexer turning the catch-up loop into a request storm.
 * Anything left over is picked up by the next refresh tick.
 */
const MAX_NEW_TX_PAGES = 20

/**
 * Hard cap on pages of one single-block-timestamp group. Reaching it means the
 * group could not be proven complete, and the history boundary is then left
 * below the group instead of stepping over an unread remainder.
 */
const MAX_TIMESTAMP_GROUP_PAGES = 40

const isSameHistorySession = (stored, session) =>
  Boolean(stored && stored.node === session.node && stored.generation === session.generation)

/**
 * Makes the active indexer session the owner of all ETH pagination boundaries.
 * Transactions already collected from another node remain safely deduplicated by
 * hash, while cursors and bottom state restart against the replacement dataset.
 */
const syncHistorySession = (context, session) => {
  if (isSameHistorySession(context.state.historySession, session)) return

  context.commit('resetHistoryPagination')
  context.commit('setHistorySession', {
    node: session.node,
    generation: session.generation
  })
}

/**
 * Reads every transaction with the exact block timestamp `time`.
 *
 * `time` is a block timestamp and is not unique, so a group sharing it may be
 * larger than one chunk and cannot be walked with a `time` cursor at all. The
 * group is paged by `offset` over a deterministic `(time, txhash)` order — every
 * request stays bounded — until a short page proves the group is exhausted.
 *
 * @returns `true` when the whole group has been read
 */
const readTimestampGroup = async (
  context,
  session,
  { address, contract, decimals, time },
  accountSession
) => {
  assertWalkActive(accountSession, session)
  const cursor = context.state.timestampGroupCursor
  // Resume where a previous update ran out of pages. The group order is total and
  // stable, so the records already read are exactly the prefix before `offset` —
  // but only on the indexer they were read from, since another one may hold a
  // different set of records for the same timestamp
  let offset = cursor && cursor.time === time && cursor.node === session.node ? cursor.offset : 0

  for (let page = 0; page < MAX_TIMESTAMP_GROUP_PAGES; page++) {
    const groupPage = await fetchTimestampGroupPage(
      session,
      {
        address,
        contract,
        time,
        limit: CHUNK_SIZE,
        offset,
        decimals
      },
      accountSession
    )

    if (!groupPage) break
    assertWalkActive(accountSession, session)

    if (groupPage.items.length > 0) {
      // Every record shares `time`, so the boundaries are not affected here:
      // the caller moves them once the group is known to be complete
      context.commit('transactions', groupPage.items)
    }

    offset += groupPage.rawCount

    if (groupPage.rawCount < CHUNK_SIZE) {
      context.commit('setTimestampGroupCursor', null)

      return true
    }
  }

  assertWalkActive(accountSession, session)
  // Out of page budget: remember the progress so the next update continues
  // instead of rereading the same records forever
  context.commit('setTimestampGroupCursor', { time, offset, node: session.node })

  return false
}

/**
 * Reads one page of history below the bottom boundary on the node `session` is
 * pinned to, keeps it, and moves the boundary only as far as the page proves.
 *
 * @returns `{ end }` — `true` when this node has nothing below what it returned.
 *   That is a statement about this node's dataset only: a pruned indexer reaches
 *   its end early and the session remains pinned to that node
 */
const readOlderPage = async (context, session, accountSession) => {
  assertWalkActive(accountSession, session)
  const { address, contractAddress: contract, minHeight, decimals } = context.state

  const options = {
    limit: CHUNK_SIZE,
    address,
    contract,
    order: 'time.desc',
    decimals
  }
  if (Number.isFinite(minHeight) && minHeight > 1) {
    options.to = minHeight - 1
  }

  const page = await fetchHistoryPage(session, options, accountSession)

  if (!page || page.rawCount === 0) return { end: true }
  assertWalkActive(accountSession, session)

  if (page.items.length > 0) {
    context.commit('transactions', page.items)
  }

  const newestTime = page.rawMaxTime ?? 0
  const oldestTime = page.rawMinTime ?? 0

  if (page.rawCount < CHUNK_SIZE) {
    // Everything this node holds below the boundary has been returned
    context.commit('setMinHeight', oldestTime)

    return { end: true }
  }

  if (oldestTime === newestTime) {
    // The chunk is confined to one block timestamp: `time` cannot separate read
    // from unread, so the group is resolved before stepping below it
    const complete = await readTimestampGroup(
      context,
      session,
      {
        address,
        contract,
        decimals,
        time: oldestTime
      },
      accountSession
    )

    if (complete) {
      assertWalkActive(accountSession, session)
      context.commit('setMinHeight', oldestTime)
    }

    return { end: false }
  }

  // Descending order guarantees every record above `oldestTime` is in this page,
  // while the `oldestTime` group itself may be cut by the limit: the boundary
  // stays above it so the next page reads it again
  context.commit('setMinHeight', oldestTime + 1)

  return { end: false }
}

/**
 * First update for an address: there is no boundary yet, so take the newest chunk.
 */
const fetchNewestTransactions = async (
  context,
  session,
  { address, contract, decimals },
  accountSession
) => {
  const page = await fetchHistoryPage(
    session,
    {
      address,
      contract,
      from: 0,
      // Every history request must be bounded (see issue #975)
      limit: CHUNK_SIZE,
      order: 'time.desc',
      decimals
    },
    accountSession
  )

  if (!page || page.rawCount === 0) return
  assertWalkActive(accountSession, session)

  if (page.items.length > 0) {
    context.commit('transactions', page.items)
  }

  const newestTime = page.rawMaxTime ?? 0
  const oldestTime = page.rawMinTime ?? 0

  if (page.rawCount < CHUNK_SIZE) {
    // The whole history fits into one chunk: both ends are proven
    context.commit('setMaxHeight', newestTime)
    context.commit('setMinHeight', oldestTime)

    return
  }

  if (oldestTime === newestTime) {
    // The chunk is confined to one block timestamp, so neither boundary can be
    // placed until that group is complete. Leaving them untouched makes the next
    // update repeat this step and continue the group from where it stopped
    const complete = await readTimestampGroup(
      context,
      session,
      {
        address,
        contract,
        decimals,
        time: newestTime
      },
      accountSession
    )

    if (complete) {
      assertWalkActive(accountSession, session)
      context.commit('setMaxHeight', newestTime)
      context.commit('setMinHeight', newestTime)
    }

    return
  }

  // Descending order guarantees the `newestTime` group is whole, while the
  // `oldestTime` one may be cut by the limit: the bottom boundary stays above it
  context.commit('setMaxHeight', newestTime)
  context.commit('setMinHeight', oldestTime + 1)
}

/**
 * Pages forward through the transactions newer than the known boundary.
 *
 * Ordering is ascending, so every page is the oldest unread chunk and nothing
 * between the boundary and the newest transaction can be skipped (the way ADM
 * does it). `maxHeight` is advanced explicitly and only up to a timestamp proven
 * to be fully read, so a run cut short by the page cap resumes exactly where it
 * stopped instead of jumping over the unread part of a timestamp group.
 */
const catchUpNewTransactions = async (
  context,
  session,
  { address, contract, decimals, maxHeight },
  accountSession
) => {
  let from = maxHeight + 1
  let readUpTo = maxHeight

  for (let page = 0; page < MAX_NEW_TX_PAGES; page++) {
    const historyPage = await fetchHistoryPage(
      session,
      {
        address,
        contract,
        from,
        // Every history request must be bounded (see issue #975)
        limit: CHUNK_SIZE,
        order: 'time.asc',
        decimals
      },
      accountSession
    )

    if (!historyPage || historyPage.rawCount === 0) break
    assertWalkActive(accountSession, session)

    if (historyPage.items.length > 0) {
      context.commit('transactions', historyPage.items)
    }

    const newestTime = historyPage.rawMaxTime ?? 0
    const oldestTime = historyPage.rawMinTime ?? 0

    // The response does not respect the requested boundary: a stale or
    // incompatible node, nothing to page through here
    if (newestTime < from) break

    // A short page means everything at or above `from` has been returned
    if (historyPage.rawCount < CHUNK_SIZE) {
      readUpTo = newestTime
      break
    }

    if (oldestTime === newestTime) {
      // The chunk is confined to one block timestamp: `time` cannot separate read
      // from unread, so the group is resolved explicitly. While it is unresolved
      // the boundary has to stay below it
      const complete = await readTimestampGroup(
        context,
        session,
        {
          address,
          contract,
          decimals,
          time: newestTime
        },
        accountSession
      )

      if (!complete) break

      readUpTo = newestTime
      from = newestTime + 1
      continue
    }

    // Never repeat a request: the cursor has to move forward
    if (newestTime <= from) break

    // Ascending order guarantees every record below `newestTime` is in this page,
    // while the `newestTime` group itself may be truncated: it is read again
    readUpTo = newestTime - 1
    from = newestTime
  }

  assertWalkActive(accountSession, session)
  if (readUpTo > maxHeight) {
    context.commit('setMaxHeight', readUpTo)
  }
}

/**
 * Broadcasts a signed transaction.
 *
 * An error does not always mean a failure: the answer of a node that accepted the transaction may
 * be lost on the way. Releasing the nonce then would show a sent payment as rejected and invite
 * the user to pay twice, so the nodes are asked about the transaction first.
 *
 * @param {{ rawTransaction: string, transactionHash: string }} signedTransaction
 * @returns {Promise<string>} transaction hash
 */
const broadcast = async ({ rawTransaction, transactionHash }) => {
  let sentTransactionHash

  try {
    sentTransactionHash = await api.sendSignedTransaction(rawTransaction)
  } catch (err) {
    let known = false
    let lookupInconclusive = false

    try {
      known = await api.isTransactionKnown(transactionHash)
    } catch {
      lookupInconclusive = true
    }

    if (known) return transactionHash

    if (lookupInconclusive || isUncertainBroadcastError(err)) {
      err.keepPending = true
    }

    throw err
  }

  if (
    typeof sentTransactionHash !== 'string' ||
    !isStringEqualCI(sentTransactionHash, transactionHash)
  ) {
    logger.log(
      'eth-base-actions',
      'warn',
      `Sent ETH tx hash mismatch: expected ${transactionHash}, got ${sentTransactionHash}`
    )

    try {
      if (await api.isTransactionKnown(transactionHash)) {
        return transactionHash
      }
    } catch {
      // Fall through and keep the local reservation pending until reconciled.
    }

    const mismatchError = new Error(
      `Broadcast returned unexpected ETH transaction hash: expected ${transactionHash}`
    )
    mismatchError.keepPending = true
    throw mismatchError
  }

  return transactionHash
}

export default function createActions(config) {
  const { onInit = () => {}, initTransaction, createSpecificActions } = config

  return {
    ...createSpecificActions(api),

    /**
     * Handles `afterLogin` action: generates ETH-account and requests its balance.
     */
    afterLogin: {
      root: true,
      handler(context, passphrase) {
        const account = utils.getAccountFromPassphrase(passphrase, api)
        setEthAccountSecrets(account.address, {
          privateKey: account.privateKey,
          web3Account: account.web3Account
        })
        context.commit('account', { address: account.address, publicKey: account.publicKey })
        context.dispatch('updateStatus')

        // Restore pending transaction only when owned by the active wallet address
        const pendingTransaction = PendingTxStore.get(context.state.crypto, account.address)
        if (pendingTransaction) {
          context.commit('transactions', [pendingTransaction])
        }

        onInit(context)
      }
    },

    /** Resets module state and unpins the indexer history session */
    reset: {
      root: true,
      handler(context) {
        clearEthAccountSecrets(context.state.address)
        // Unpin the history session node so subsequent logins or wallet resets
        // start with a clean session rather than remaining pinned to an old node
        ethIndexer.resetHistorySession()
        context.commit('reset')
      }
    },

    /** Handles store rehydratation: generates an account if one is not ready yet */
    rehydrate: {
      root: true,
      handler(context) {
        const encodedPassphrase = context.rootGetters.getPassPhrase
        const address = context.state.address

        if (!address && encodedPassphrase) {
          const passphrase = Base64.decode(encodedPassphrase)
          const account = utils.getAccountFromPassphrase(passphrase, api)
          setEthAccountSecrets(account.address, {
            privateKey: account.privateKey,
            web3Account: account.web3Account
          })
          context.commit('account', { address: account.address, publicKey: account.publicKey })
          onInit(context)
        }

        context.dispatch('updateStatus')
      }
    },

    /**
     * Signs and broadcasts a transfer on behalf of the account that was active when it was called.
     * The transfer is abandoned if the user logs out before it is broadcast.
     */
    async sendTokens(
      context,
      {
        amount,
        admAddress,
        address,
        comments,
        increaseFee,
        replyToId,
        lockedGasPrice,
        lockedGasLimit
      }
    ) {
      address = address.trim()
      const { crypto, address: sender } = context.state
      const session = createSessionGuard()

      // 1. Check nodes availability
      if (admAddress) {
        await adm.assertAnyNodeOnline()
      }
      await api.assertAnyNodeOnline()

      // ETH and all tokens share the queue, as they share the nonce
      return runInSendQueue(`ETH:${sender}`, async () => {
        session.assertActive()

        // 2. Invalidate previous pending transactions (shared ETH nonce lock + per-coin key)
        for (const key of [ETH_SHARED_NONCE_LOCK_KEY, crypto]) {
          await invalidatePendingTransaction(
            key,
            (hashLocal) => api.isTransactionFinalized(hashLocal),
            sender
          )
          session.assertActive()
        }

        // 3. Ensure there is no pending transaction on the shared ETH account nonce sequence
        const nonce = await api.getNonce(sender)
        assertNoPendingTransaction(ETH_SHARED_NONCE_LOCK_KEY, nonce, sender)
        assertNoPendingTransaction(crypto, nonce, sender)

        // 4. Sign transaction offline using confirmed/locked fee parameters when supplied
        session.assertActive()
        const unsignedTransaction = await initTransaction(
          api,
          context,
          address,
          amount,
          nonce,
          increaseFee,
          { lockedGasPrice, lockedGasLimit }
        )
        session.assertActive()
        const privateKey = getEthPrivateKey(sender)
        if (!privateKey) {
          throw new Error('Ethereum signing key is unavailable')
        }
        const signedTransaction = await signTransaction(
          TransactionFactory.fromTxData(unsignedTransaction),
          privateKey
        )
        session.assertActive()

        // 5. Send crypto transfer message to ADM blockchain (if ADM address provided)
        if (admAddress) {
          const msgPayload = {
            address: admAddress,
            amount,
            comments,
            crypto,
            hash: signedTransaction.transactionHash,
            replyToId
          }
          // Send a rich ADM message to indicate that we're performing an ETH transfer
          const success = await context.dispatch('sendCryptoTransferMessage', msgPayload, {
            root: true
          })
          if (!success) {
            throw new Error('adm_message')
          }
          session.assertActive()
        }

        // 6. Save pending transaction under the coin key and take the shared ETH nonce lock
        const pendingTransaction = createPendingTransaction({
          hash: signedTransaction.transactionHash,
          senderId: sender,
          recipientId: address,
          amount,
          fee: utils.calculateFee(unsignedTransaction.gasLimit, unsignedTransaction.gasPrice),
          nonce: Number(unsignedTransaction.nonce) // convert BigInt to Number
        })
        PendingTxStore.save(crypto, pendingTransaction, sender)
        PendingTxStore.save(ETH_SHARED_NONCE_LOCK_KEY, { ...pendingTransaction, crypto }, sender)
        context.commit('transactions', [pendingTransaction])

        // 7. Send signed transaction to ETH blockchain
        try {
          const confirmedHash = await broadcast(signedTransaction)

          // The payment is on its way, but the list may already belong to another account
          if (session.isActive()) {
            context.commit('transactions', [
              {
                hash: confirmedHash,
                senderId: unsignedTransaction.from,
                recipientId: address,
                amount,
                fee: undefined,
                status: 'PENDING',
                gasPrice: undefined
              }
            ])
          }

          return confirmedHash
        } catch (err) {
          // Only clear the nonce reservation and mark REJECTED on a definitive rejection.
          // Uncertain transport/timeout failures keep the local reservation pending until reconciled.
          if (!err?.keepPending) {
            if (session.isActive()) {
              context.commit('transactions', [
                { hash: signedTransaction.transactionHash, status: 'REJECTED' }
              ])
            }
            PendingTxStore.removeIfHash(crypto, signedTransaction.transactionHash, sender)
            PendingTxStore.removeIfHash(
              ETH_SHARED_NONCE_LOCK_KEY,
              signedTransaction.transactionHash,
              sender
            )
          }
          throw err
        }
      })
    },

    /**
     * Retrieves block info: timestamp.
     * @param {any} context Vuex action context
     * @param {{ attempt: Number, blockNumber: Number, hash: String }} payload action payload
     */
    getBlock(context, payload) {
      const transaction = context.state.transactions[payload.hash]
      if (!transaction) return

      const session = createSessionGuard()

      void api
        .useClient((client) => client().getBlock(payload.blockNumber))
        .then((block) => {
          if (!session.isActive()) return
          // Converting from BigInt into Number must be safe
          const timestamp = BigNumber(block.timestamp.toString()).multipliedBy(1000).toNumber()

          context.commit('transactions', [
            {
              hash: transaction.hash,
              timestamp
            }
          ])
        })
    },

    /**
     * Fetches recent ETH or ERC-20 transactions to catch up with the latest block.
     *
     * Walks history in ascending order to prevent skipping unread transactions between
     * boundaries, pinning all requests to the session indexer via `ethIndexer.walkHistory`.
     * Resets `areRecentLoading` in a `finally` block.
     *
     * @param {object} context Vuex action context
     * @returns {Promise<void>}
     */
    async getNewTransactions(context) {
      const accountSession = createSessionGuard()
      // Magic here helps to refresh Tx list when browser deletes it
      if (Object.keys(context.state.transactions).length < context.state.transactionsCount) {
        context.state.transactionsCount = 0
        context.state.maxHeight = -1
        context.state.minHeight = Infinity
        context.commit('bottom', false)
        // The group cursor claims the records before its offset are in the store,
        // which no longer holds: resuming from it would skip that prefix for good
        context.commit('setTimestampGroupCursor', null)
      }
      context.commit('areRecentLoading', true)

      try {
        // One indexer for the whole walk. The state is read inside it so that a
        // restart on another node starts from whatever has been proven by then
        await ethIndexer.walkHistory(async (session) => {
          assertWalkActive(accountSession, session)
          syncHistorySession(context, session)

          const { address, maxHeight, contractAddress, decimals } = context.state
          const options = { address, contract: contractAddress, decimals }

          // A descending page above the boundary would return the newest CHUNK_SIZE
          // records and advance the boundary past everything in between, dropping
          // those transactions for good, so the catch-up runs in ascending order
          if (maxHeight > 0) {
            await catchUpNewTransactions(
              context,
              session,
              { ...options, maxHeight },
              accountSession
            )
          } else {
            await fetchNewestTransactions(context, session, options, accountSession)
          }
        })
      } catch (error) {
        if (!(error instanceof SessionChangedError)) {
          throw error
        }
      } finally {
        if (accountSession.isActive()) {
          context.commit('areRecentLoading', false)
        }
      }
    },

    /**
     * Fetches a page of older ETH or ERC-20 transactions below the current minHeight boundary.
     *
     * Pins pagination requests to the session indexer via `ethIndexer.walkHistory`.
     * When the node indicates the end of its dataset, `bottom` is latched.
     * Resets `areOlderLoading` in a `finally` block.
     *
     * @param {object} context Vuex action context
     * @returns {Promise<void>}
     */
    async getOldTransactions(context) {
      const accountSession = createSessionGuard()
      const storedSession = context.state.historySession
      const currentNode = ethIndexer.getHistoryNodeUrl()
      const currentGeneration = ethIndexer.getHistorySessionGeneration()
      const sessionChanged =
        storedSession &&
        (storedSession.node !== currentNode || storedSession.generation !== currentGeneration)

      if (sessionChanged) {
        context.commit('resetHistoryPagination')
      } else if (context.state.bottomReached) {
        return Promise.resolve()
      }

      context.commit('areOlderLoading', true)

      try {
        // The page and the group resolution it may need must agree on one dataset,
        // so they share a single indexer and do not fan out address queries across operators
        const { end } = await ethIndexer.walkHistory(async (session) => {
          assertWalkActive(accountSession, session)
          syncHistorySession(context, session)

          return readOlderPage(context, session, accountSession)
        })

        if (accountSession.isActive() && end) {
          context.commit('bottom', true)
        }
      } catch (error) {
        if (!(error instanceof SessionChangedError)) {
          throw error
        }
      } finally {
        if (accountSession.isActive()) {
          context.commit('areOlderLoading', false)
        }
      }
    },

    /**
     * Estimate gas limit for ETH or ERC20 transaction
     * @param {Object} context - Vuex context
     * @param {Object} params - Parameters
     * @param {number} params.amount - Transaction amount
     * @param {string} params.address - Recipient address
     * @returns {Promise<number|null>} Estimated gas limit or null if estimation failed
     */
    estimateGasLimit: {
      async handler({ state }, { amount, address }) {
        try {
          const isToken = isErc20(state.crypto)
          const toAddress = isToken ? state.contractAddress : address
          const value = isToken ? '0x0' : utils.toWei(amount)
          const data = isToken
            ? new EthContract(Erc20, state.contractAddress).methods
                .transfer(address, utils.toWhole(amount, state.decimals))
                .encodeABI()
            : undefined

          const transaction = {
            from: state.address,
            to: toAddress,
            value,
            ...(data && { data })
          }

          const gasLimit = await api.useClient((client) => client().estimateGas(transaction))
          const numericGasLimit = Number(gasLimit)
          if (
            !Number.isSafeInteger(numericGasLimit) ||
            numericGasLimit < MIN_ESTIMATED_GAS_LIMIT ||
            numericGasLimit > MAX_ESTIMATED_GAS_LIMIT
          ) {
            return null
          }
          return numericGasLimit
        } catch (error) {
          logger.log('eth-base-actions', 'warn', `${state.crypto} EstimateGas failed:`, error)
          return null
        }
      }
    }
  }
}
