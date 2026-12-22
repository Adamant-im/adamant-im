import Queue from 'promise-queue'
import * as admApi from '@/lib/adamant-api'
import { createSessionGuard } from '@/lib/accountSession'

const maxConcurent = 1
const maxQueue = Infinity

const queue = new Queue(maxConcurent, maxQueue)

/**
 * Add a message to the queue.
 * @param {string | object} message
 * @param {string} recipientId
 * @param {number} type
 * @returns {Promise}
 */
export function queueMessage(message, recipientId, type) {
  const session = createSessionGuard()

  return queue.add(() => {
    session.assertActive()

    return admApi.sendMessage({
      to: recipientId,
      message,
      type
    })
  })
}

/**
 * Add a signed transaction to the queue.
 * @param {object} signedTransaction
 * @returns {Promise}
 */
export function queueSignedMessage(signedTransaction) {
  const session = createSessionGuard()

  return queue.add(() => {
    session.assertActive()

    return admApi.sendSignedTransaction(signedTransaction)
  })
}
