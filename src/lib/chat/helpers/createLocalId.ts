let lastId = 0

/**
 * Creates an ID for a message that does not have a transaction ID yet. It must be unique: messages
 * of a chat are matched by ID, so of two messages with the same one only the first is shown.
 */
export function createLocalId(): string {
  lastId = Math.max(Date.now(), lastId + 1)

  return String(lastId)
}
