import * as admApi from '@/lib/adamant-api'
import { getNewestTimestamp, getOldestTimestamp, walkOffsetPages } from '@/lib/walkOffsetPages'
import { getNetworkMessages } from '@/lib/chat/helpers/getNetworkMessages'
import { getRealTimestamp } from '@/lib/chat/helpers/utils/getRealTimestamp'
import { cloneState } from '@/lib/cloneState'
import { EPOCH } from '@/lib/constants'

/** The largest page that ADM nodes return */
export const CHAT_PAGE_SIZE = 100
/** After the first poll of a session there are usually no new messages, or only a few */
export const CHAT_POLL_PAGE_SIZE = 25
/** One poll reads up to about 1,000 messages, the next one continues from the same place */
export const MAX_CHAT_POLL_PAGES = 10
/**
 * How many polls in a row process a message again if a public key it needs cannot be fetched.
 * After that it is processed once a minute
 */
export const MAX_POSTPONED_ATTEMPTS = 20
const POSTPONED_RETRY_INTERVAL_MS = 60_000

/** How often the same height may be checked again if other nodes did not confirm it */
const HEIGHT_RECHECK_INTERVAL_MS = 60_000
/**
 * Messages are sorted by the time of signing, but they get into blocks later and in another order.
 * Polling reads a bit past the newest known message not to miss the ones that came in between.
 */
const LATE_MESSAGE_MARGIN_S = 15

/**
 * A message that cannot be shown until a public key is fetched.
 * @typedef {{transaction: object, isNew: boolean}} PostponedMessage `transaction` as it was
 *   received from the node, `isNew` tells whether to mark it as unread
 */

/**
 * Collects what is already known about the messages when the first poll of a session starts.
 * @param {Record<string, {messages: object[]}>} chats
 * @returns {{ids: Set<string>, receivedIds: Set<string>, newestTimestamp: number}} IDs of all
 *   messages including previews of the chat list, and the time of the newest one, or `0`.
 *   `receivedIds` do not include the previews
 */
function getInitialSnapshot(chats) {
  const ids = new Set()
  const receivedIds = new Set()
  let newestTimestamp = 0

  getNetworkMessages(chats).forEach(({ id, timestamp, isSignatureVerified }) => {
    ids.add(String(id))
    if (isSignatureVerified !== false) receivedIds.add(String(id))
    newestTimestamp = Math.max(newestTimestamp, Number(timestamp) || 0)
  })

  return { ids, receivedIds, newestTimestamp }
}

/**
 * Whether the rows go down past the newest one of the known rows, so that nothing new can be
 * found below them. One known row is not enough: rows signed at the same time have no order.
 * A whole page of known rows is enough, however close in time they are.
 * @param {{id: string, timestamp: number}[]} rows
 * @param {{ids: Set<string>, newestTimestamp: number}} known
 */
function reachesKnownRows(rows, known) {
  const knownCount = rows.filter(({ id }) => known.ids.has(id)).length

  return (
    knownCount === CHAT_PAGE_SIZE ||
    (knownCount > 0 && getOldestTimestamp(rows) < known.newestTimestamp - LATE_MESSAGE_MARGIN_S)
  )
}

/** A part of the message list without gaps. `hasEnd` tells that there is nothing below it */
function createSegment() {
  return {
    ids: new Set(),
    offset: 0,
    newestTimestamp: -Infinity,
    oldestTimestamp: Infinity,
    hasEnd: false
  }
}

function addToSegment(segment, { ids, newestTimestamp, oldestTimestamp, hasEnd }) {
  ids.forEach((id) => segment.ids.add(id))
  segment.hasEnd ||= hasEnd
  segment.newestTimestamp = Math.max(segment.newestTimestamp, newestTimestamp)
  segment.oldestTimestamp = Math.min(segment.oldestTimestamp, oldestTimestamp)
}

/**
 * Keeps track of the messages received by polling `/api/chats/get` during one session.
 *
 * Polling reads the list from the newest message down to the ones that are already known. The
 * height confirmed by several nodes only makes the requests smaller: with a single node, or while
 * the other nodes do not answer, polling goes on without it.
 *
 * - The first poll after a login with a passphrase reads one page. Older messages are loaded by
 *   the chats themselves when they are opened
 * - After a login with a password the first poll goes down to the saved height or, without it, to
 *   the time of the last completed poll. The restored messages themselves prove nothing, because
 *   the last poll of the previous session may have been interrupted
 * - An unfinished poll, interrupted by an error or by the page limit, continues on the next tick.
 *   Until then its messages do not count as the known ones
 * - Messages that wait for a public key are kept apart and do not hold up the other ones. They are
 *   saved together with the height and the time of the last poll, which may be ahead of them
 */
export class ChatSync {
  /**
   * @param {object} state state known before the first poll
   * @param {Record<string, {messages: object[]}>} state.chats
   * @param {number} [state.syncedTimestamp] time of the last completed poll of the previous
   *   sessions, `0` after a login with a passphrase, `EPOCH` if the account had no messages
   * @param {PostponedMessage[]} [state.postponedMessages] messages of the previous sessions that
   *   still wait for a public key
   */
  constructor({ chats, syncedTimestamp, postponedMessages = [] }) {
    this.initial = getInitialSnapshot(chats)
    /** All messages up to this time have been received by the previous sessions */
    this.restoredTimestamp = syncedTimestamp > 0 ? syncedTimestamp : 0
    /** Whether at least one poll of this session has been completed */
    this.hasBaseline = false
    /** Messages received by completed polls */
    this.completed = createSegment()
    /** Parts of the list received by unfinished polls, newest first */
    this.segments = []
    /** All received IDs. They are not verified and decoded again */
    this.receivedIds = new Set()
    /** Messages waiting for a public key, by ID */
    this.postponed = new Map()
    cloneState(postponedMessages).forEach(({ transaction, isNew }) => {
      const id = String(transaction.id)
      // It may have been received right before the app was closed
      if (this.initial.receivedIds.has(id)) return

      this.receivedIds.add(id)
      this.#postpone(transaction, isNew)
    })
    this.savedPostponedIds = postponedMessages.map(({ transaction }) => transaction.id).join()
    this.unconfirmedHeight = { id: null, retryAt: 0 }
    this.activePoll = null
  }

  /**
   * Requests new messages. Simultaneous calls share the same poll.
   *
   * @param {object} options
   * @param {number} options.fromHeight confirmed height of the last message, or `0`
   * @param {boolean} [options.wasChatListEmpty] whether the account had no chats after the login
   * @param {() => boolean} options.isActive whether the account session has not changed
   * @param {(messages: {newMessages: object[], history: object[]}) => void} options.onMessages
   *   receives messages page by page, oldest first, so that an error on one page does not discard
   *   the previous ones. `history` are old messages that were only missing on this device
   * @returns {Promise<{isComplete: boolean, nodeTimestamp?: number, syncedTimestamp: number,
   *   highestTransaction: {id: string, height: number} | null,
   *   postponedMessages?: PostponedMessage[]}>} `highestTransaction` and `syncedTimestamp` are
   *   present only if there is nothing left to receive below them, except `postponedMessages`.
   *   Those are present only if they have changed, and have to be saved not later than the other two
   */
  poll(options) {
    if (!this.activePoll) {
      this.activePoll = this.#poll(options).finally(() => {
        this.activePoll = null
      })
    }

    return this.activePoll
  }

  async #poll({ fromHeight, wasChatListEmpty = false, isActive, onMessages }) {
    const waitingForKeys = [...this.postponed.values()].filter(
      ({ retryAt }) => Date.now() >= retryAt
    )
    const isNew = this.#createNewMessageFilter({ fromHeight, wasChatListEmpty })
    const hasReachedKnown = this.#createStopCondition(fromHeight)

    // The newest rows are always read first. When they reach a part received by an unfinished
    // poll, the walk goes on from the end of that part
    const current = createSegment()
    const olderSegments = this.segments
    let newestPage = null

    const isComplete = await walkOffsetPages({
      maxPages: MAX_CHAT_POLL_PAGES,
      isKnown: (id) => current.ids.has(id),
      fetchPage: async (offset) => {
        const limit = this.hasBaseline && offset === 0 ? CHAT_POLL_PAGE_SIZE : CHAT_PAGE_SIZE
        const page = await admApi.getChats(fromHeight, offset, 'desc', {
          limit,
          isProcessed: (id) => this.receivedIds.has(id)
        })

        return isActive() ? { ...page, limit } : null
      },
      onPage: (page, { covered, isLast }) => {
        newestPage ??= page
        page.rows.forEach(({ id }) => this.receivedIds.add(id))
        page.postponed.forEach((transaction) => this.#postpone(transaction, isNew(transaction)))
        this.#deliver(page.transactions, isNew, onMessages)

        addToSegment(current, {
          ids: page.rows.map(({ id }) => id),
          newestTimestamp: getNewestTimestamp(page.rows),
          oldestTimestamp: getOldestTimestamp(page.rows),
          // With a height the list ends at this height, not with the oldest message
          hasEnd: isLast && !(fromHeight > 0)
        })
        current.offset = covered

        while (olderSegments.length > 0 && reachesKnownRows(page.rows, olderSegments[0])) {
          const reached = olderSegments.shift()
          const newerCount = [...current.ids].filter((id) => !reached.ids.has(id)).length
          current.offset = Math.max(current.offset, reached.offset + newerCount)
          addToSegment(current, reached)
        }
        this.segments = [current, ...olderSegments]

        return {
          stop: hasReachedKnown(page.rows),
          covered: current.offset,
          ...(page.rows.length > 0 && { oldestTimestamp: current.oldestTimestamp })
        }
      }
    })

    if (isActive()) {
      await this.#retryPostponed(waitingForKeys, { isActive, onMessages })
    }
    if (!isComplete || !isActive()) {
      return {
        isComplete: false,
        nodeTimestamp: newestPage?.nodeTimestamp,
        syncedTimestamp: 0,
        highestTransaction: null,
        postponedMessages: this.#takeChangedPostponed()
      }
    }

    const hasRows = this.completed.ids.size > 0 || this.segments.some(({ ids }) => ids.size > 0)
    const isAccountEmpty =
      !(fromHeight > 0) && newestPage?.fetchedCount === 0 && this.initial.newestTimestamp === 0
    // An empty list of an account that has messages comes from a node that is not synced yet. It
    // says nothing about what has been received
    if (hasRows || isAccountEmpty || fromHeight > 0) {
      this.segments.forEach((segment) => addToSegment(this.completed, segment))
      this.hasBaseline = true
    }
    this.segments = []

    let syncedTimestamp = 0
    if (hasRows) {
      syncedTimestamp = Math.min(getRealTimestamp(this.completed.newestTimestamp), Date.now())
    } else if (isAccountEmpty) {
      // Everything that comes later is new, even if it takes more than one page
      syncedTimestamp = EPOCH
    }

    return {
      isComplete: true,
      nodeTimestamp: newestPage?.nodeTimestamp,
      syncedTimestamp,
      highestTransaction: newestPage?.highestTransaction ?? null,
      postponedMessages: this.#takeChangedPostponed()
    }
  }

  /**
   * Checks the height of the newest message with other nodes.
   * @param {{id: string, height: number} | null} transaction
   * @param {number} currentHeight
   * @returns {Promise<number>} the new height, or `currentHeight` if it has not changed
   */
  async confirmHeight(transaction, currentHeight) {
    if (!transaction || !(transaction.height > currentHeight)) return currentHeight

    const { id, retryAt } = this.unconfirmedHeight
    if (transaction.id === id && Date.now() < retryAt) return currentHeight

    const height = await admApi.confirmChatHeight(transaction)
    if (!(height > 0)) {
      this.unconfirmedHeight = {
        id: transaction.id,
        retryAt: Date.now() + HEIGHT_RECHECK_INTERVAL_MS
      }
      return currentHeight
    }

    return Math.max(height, currentHeight)
  }

  /**
   * @param {number} fromHeight
   * @returns {(rows: {id: string, timestamp: number}[]) => boolean} whether the walk may stop
   *   after a page with these rows
   */
  #createStopCondition(fromHeight) {
    if (this.hasBaseline) return (rows) => reachesKnownRows(rows, this.completed)
    // Everything above the saved height is missing
    if (fromHeight > 0) return () => false
    if (this.restoredTimestamp > 0) {
      const stopTimestamp = this.restoredTimestamp - LATE_MESSAGE_MARGIN_S * 1000
      return (rows) => rows.some(({ timestamp }) => getRealTimestamp(timestamp) < stopTimestamp)
    }

    return () => true
  }

  /**
   * @param {{fromHeight: number, wasChatListEmpty: boolean}} options
   * @returns {(transaction: {id: string, timestamp: number}) => boolean} tells new messages from
   *   the history that was only missing on this device
   */
  #createNewMessageFilter({ fromHeight, wasChatListEmpty }) {
    if (wasChatListEmpty) return () => true
    if (this.hasBaseline) {
      // A page may go down past the received part of the list. What is below it is older history,
      // but a message that appears inside of it has got into a block later than the other ones
      const { ids, oldestTimestamp, hasEnd } = this.completed
      return ({ timestamp, height }) =>
        hasEnd ||
        ids.size === 0 ||
        timestamp > oldestTimestamp ||
        (fromHeight > 0 && height > fromHeight)
    }
    if (fromHeight > 0) return () => true

    const { ids, receivedIds, newestTimestamp } = this.initial
    if (this.restoredTimestamp > 0) {
      const lateTimestamp = this.restoredTimestamp - LATE_MESSAGE_MARGIN_S * 1000
      return ({ id, timestamp }) =>
        getRealTimestamp(timestamp) >= lateTimestamp && !receivedIds.has(String(id))
    }

    // After a login with a passphrase only the messages that are newer than the chat list are new
    return ({ id, timestamp }) =>
      newestTimestamp > 0 && getRealTimestamp(timestamp) >= newestTimestamp && !ids.has(String(id))
  }

  #deliver(transactions, isNew, onMessages) {
    if (transactions.length === 0) return

    // Pages come newest first, chats and previews are kept in the chronological order
    const messages = [...transactions].reverse()
    onMessages({
      newMessages: messages.filter(isNew),
      history: messages.filter((message) => !isNew(message))
    })
  }

  #postpone(transaction, isNew) {
    this.postponed.set(String(transaction.id), { transaction, isNew, attempts: 0, retryAt: 0 })
  }

  /** @returns {PostponedMessage[] | undefined} `undefined` if nothing has changed since last time */
  #takeChangedPostponed() {
    const ids = [...this.postponed.keys()].join()
    if (ids === this.savedPostponedIds) return undefined

    this.savedPostponedIds = ids
    return [...this.postponed.values()].map(({ transaction, isNew }) => ({ transaction, isNew }))
  }

  /** Processes the messages postponed by the previous polls again */
  async #retryPostponed(entries, { isActive, onMessages }) {
    if (entries.length === 0) return

    const result = await admApi.retryPostponedChats(entries.map(({ transaction }) => transaction))
    if (!isActive()) return

    const postponedIds = new Set(result.postponed.map(({ id }) => String(id)))
    const newIds = new Set()
    entries.forEach((entry) => {
      const id = String(entry.transaction.id)
      if (entry.isNew) newIds.add(id)

      if (!postponedIds.has(id)) {
        this.postponed.delete(id)
        return
      }

      entry.attempts += 1
      if (entry.attempts >= MAX_POSTPONED_ATTEMPTS) {
        entry.retryAt = Date.now() + POSTPONED_RETRY_INTERVAL_MS
      }
    })

    this.#deliver(result.transactions, ({ id }) => newIds.has(String(id)), onMessages)
  }
}
