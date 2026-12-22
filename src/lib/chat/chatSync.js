import * as admApi from '@/lib/adamant-api'
import { walkOffsetPages } from '@/lib/walkOffsetPages'
import { isVirtualChat } from '@/lib/chat/meta/utils'
import { getRealTimestamp } from '@/lib/chat/helpers/utils/getRealTimestamp'
import { TransactionStatus as TS } from '@/lib/constants'

/** The largest page that ADM nodes return */
export const CHAT_PAGE_SIZE = 100
/** After the first poll of a session there are usually no new messages, or only a few */
export const CHAT_POLL_PAGE_SIZE = 25
/** One poll reads up to about 1,000 messages, the next one continues from the same place */
export const MAX_CHAT_POLL_PAGES = 10

/** How often the same height may be checked again if other nodes did not confirm it */
const HEIGHT_RECHECK_INTERVAL_MS = 60_000
/** How many polls may wait for a public key that no node returns */
const MAX_POSTPONED_POLLS = 20

const TRANSACTION_ID_PATTERN = /^\d+$/

/**
 * Collects what is already known about the messages when the first poll starts: chats restored
 * from the local storage after a login with a password, or the chat list loaded by `loadChats`.
 * @param {Record<string, {messages: object[]}>} chats
 * @returns {{ids: Set<string>, newestTimestamp: number}} verified transaction IDs, and the time
 *   of the newest message, or `0` if there are no messages
 */
function getInitialSnapshot(chats) {
  const ids = new Set()
  let newestTimestamp = 0

  Object.entries(chats || {}).forEach(([partnerId, chat]) => {
    if (isVirtualChat(partnerId)) return

    chat?.messages?.forEach((message) => {
      if (message?.status === TS.PENDING || message?.status === TS.REJECTED) return

      if (Number(message?.timestamp) > newestTimestamp) {
        newestTimestamp = Number(message.timestamp)
      }
      if (message?.isSignatureVerified !== false && TRANSACTION_ID_PATTERN.test(message?.id)) {
        ids.add(String(message.id))
      }
    })
  })

  return { ids, newestTimestamp }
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
 * - After a login with a password the first poll goes down to the restored messages, or to the
 *   saved height
 * - An unfinished poll, interrupted by an error or by the page limit, continues on the next tick.
 *   Until then its messages do not count as the known ones
 */
export class ChatSync {
  /** @param {Record<string, {messages: object[]}>} chats chats known before the first poll */
  constructor(chats) {
    this.initial = getInitialSnapshot(chats)
    /** Whether at least one poll of this session has been completed */
    this.hasBaseline = false
    /** IDs received by completed polls, without gaps between them */
    this.completedIds = new Set()
    /** All received IDs. They are not verified and decoded again */
    this.receivedIds = new Set()
    /** Unfinished walk: IDs of the newest `offset` rows, without gaps between them */
    this.unfinished = { ids: new Set(), offset: 0 }
    this.postponedPolls = 0
    this.unconfirmedHeight = { id: null, retryAt: 0 }
    this.activePoll = null
  }

  /**
   * Requests new messages. Simultaneous calls share the same poll.
   *
   * @param {object} options
   * @param {number} options.fromHeight confirmed height of the last message, or `0`
   * @param {() => boolean} options.isActive whether the account session has not changed
   * @param {(messages: object[], page: object) => void} options.onMessages receives messages page
   *   by page, so that an error on one page does not discard the previous ones
   * @returns {Promise<{isComplete: boolean, nodeTimestamp?: number,
   *   highestTransaction: {id: string, height: number} | null}>} `highestTransaction` is present
   *   only if there is nothing left to receive below it
   */
  poll(options) {
    if (!this.activePoll) {
      this.activePoll = this.#poll(options).finally(() => {
        this.activePoll = null
      })
    }

    return this.activePoll
  }

  async #poll({ fromHeight, isActive, onMessages }) {
    const unfinished = this.unfinished
    const stopIds = this.hasBaseline
      ? this.completedIds
      : fromHeight > 0
        ? new Set()
        : this.initial.ids
    const isSinglePage = !this.hasBaseline && !(fromHeight > 0) && stopIds.size === 0

    // The newest rows are always read first. If they reach the rows of an unfinished walk, the
    // walk continues from the place where it has stopped
    const knownIds = new Set(unfinished.ids)
    const newestIds = new Set()
    let isConnected = unfinished.offset === 0
    let hasPostponed = false
    let newestPage = null

    const isComplete = await walkOffsetPages({
      maxPages: MAX_CHAT_POLL_PAGES,
      isKnown: (id) => knownIds.has(id),
      fetchPage: async (offset) => {
        const limit = this.hasBaseline && offset === 0 ? CHAT_POLL_PAGE_SIZE : CHAT_PAGE_SIZE
        const page = await admApi.getChats(fromHeight, offset, 'desc', {
          limit,
          isProcessed: (id) => this.receivedIds.has(id)
        })
        if (!isActive()) return null

        const ids =
          page.verifiedIds ?? page.transactions.map(({ id }) => String(id ?? '')).filter(Boolean)
        return { ...page, ids, limit, fetchedCount: page.fetchedCount ?? page.transactions.length }
      },
      onPage: (page, { covered }) => {
        newestPage ??= page
        hasPostponed ||= Boolean(page.hasPostponed)

        const reachesUnfinished = !isConnected && page.ids.some((id) => unfinished.ids.has(id))
        page.ids.forEach((id) => {
          if (!knownIds.has(id)) newestIds.add(id)
          knownIds.add(id)
          this.receivedIds.add(id)
        })
        onMessages(page.transactions, page)

        let nextCovered = covered
        if (reachesUnfinished) {
          isConnected = true
          nextCovered = Math.max(covered, unfinished.offset + newestIds.size)
        }

        // A page with a postponed message has to be read again, so the walk does not move past it
        if (isConnected && !hasPostponed) {
          newestIds.forEach((id) => unfinished.ids.add(id))
          newestIds.clear()
          unfinished.offset = nextCovered
        }

        return {
          stop: isSinglePage || page.ids.some((id) => stopIds.has(id)),
          covered: nextCovered
        }
      }
    })

    if (!isComplete || !isActive()) {
      return {
        isComplete: false,
        nodeTimestamp: newestPage?.nodeTimestamp,
        highestTransaction: null
      }
    }

    this.postponedPolls = hasPostponed ? this.postponedPolls + 1 : 0
    const canFinish = !hasPostponed || this.postponedPolls > MAX_POSTPONED_POLLS
    if (canFinish) {
      knownIds.forEach((id) => this.completedIds.add(id))
      this.unfinished = { ids: new Set(), offset: 0 }
      this.postponedPolls = 0
      this.hasBaseline = true
    }

    return {
      isComplete: true,
      nodeTimestamp: newestPage?.nodeTimestamp,
      highestTransaction: (canFinish && newestPage?.highestTransaction) || null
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
   * Splits messages into new ones and the history that was only missing on this device.
   * @param {object[]} messages raw transactions
   * @param {{fromHeight: number, wasChatListEmpty: boolean}} options
   * @returns {{newMessages: object[], history: object[]}}
   */
  splitNewMessages(messages, { fromHeight, wasChatListEmpty }) {
    if (this.hasBaseline || fromHeight > 0 || wasChatListEmpty) {
      return { newMessages: messages, history: [] }
    }

    const { newestTimestamp } = this.initial
    const isNew = (message) =>
      newestTimestamp > 0 && getRealTimestamp(message.timestamp) >= newestTimestamp

    return {
      newMessages: messages.filter(isNew),
      history: messages.filter((message) => !isNew(message))
    }
  }
}
