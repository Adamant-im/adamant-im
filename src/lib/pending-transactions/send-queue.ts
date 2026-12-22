const queues = new Map<string, Promise<unknown>>()

/**
 * Runs transfers that spend the same nonce or the same unspent outputs strictly one by one.
 *
 * Picking a nonce, signing, notifying the recipient and broadcasting are separate asynchronous
 * steps. Without the queue two transfers started together would both see that nothing is pending
 * and be signed with the same nonce, although only one of them can ever settle.
 *
 * @param account Chain and sender address, e.g. `ETH:0x…`
 * @param send Full sending pipeline. The next one starts when it succeeds or fails
 */
export function runInSendQueue<T>(account: string, send: () => Promise<T>): Promise<T> {
  const key = account.toLowerCase()
  const previous = queues.get(key) ?? Promise.resolve()
  const result = previous.then(send)
  const settled = result.then(
    () => undefined,
    () => undefined
  )

  queues.set(key, settled)
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key)
  })

  return result
}
