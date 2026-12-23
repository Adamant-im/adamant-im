import dbPromise from '@/lib/idb/db'
import { deriveStorageKey, encrypt, decrypt } from '../crypto'
import { hexToBytes } from '@/lib/hex'
import { toPersistedChat } from '../persistedChat'

const storeName = 'chatList'

function getSnapshotMessages(snapshot) {
  return Array.isArray(snapshot?.messages) ? snapshot.messages : []
}

function getSnapshotMaxTimestamp(snapshot) {
  return getSnapshotMessages(snapshot).reduce((highest, msg) => {
    const ts = Number(msg?.timestamp)
    return Number.isFinite(ts) && ts > highest ? ts : highest
  }, 0)
}

function getSnapshotOrderKey(snapshot) {
  return getSnapshotMessages(snapshot)
    .map((msg) => String(msg?.id ?? ''))
    .sort()
    .join(',')
}

function compareLegacySnapshots(a, b) {
  const aMessages = getSnapshotMessages(a)
  const bMessages = getSnapshotMessages(b)
  if (bMessages.length !== aMessages.length) {
    return bMessages.length - aMessages.length
  }

  const maxTsDiff = getSnapshotMaxTimestamp(b) - getSnapshotMaxTimestamp(a)
  if (maxTsDiff !== 0) {
    return maxTsDiff
  }

  const aOffset = a?.offset === -1 ? Infinity : Number(a?.offset) || 0
  const bOffset = b?.offset === -1 ? Infinity : Number(b?.offset) || 0
  if (bOffset !== aOffset) {
    return bOffset > aOffset ? 1 : -1
  }

  const pageDiff = (Number(b?.page) || 0) - (Number(a?.page) || 0)
  if (pageDiff !== 0) {
    return pageDiff
  }

  return getSnapshotOrderKey(b).localeCompare(getSnapshotOrderKey(a))
}

function doLegacySnapshotsAgree(a, b) {
  const aMessages = getSnapshotMessages(a)
  const bMessages = getSnapshotMessages(b)
  if (aMessages.length !== bMessages.length) return false
  if ((a?.offset ?? 0) !== (b?.offset ?? 0) || (a?.page ?? 0) !== (b?.page ?? 0)) return false

  return aMessages.every(
    (msg, index) =>
      msg?.id === bMessages[index]?.id &&
      msg?.timestamp === bMessages[index]?.timestamp &&
      msg?.status === bMessages[index]?.status
  )
}

function reconcileLegacySnapshots(snapshots) {
  if (snapshots.length === 1) {
    return snapshots[0]
  }

  const sorted = [...snapshots].sort(compareLegacySnapshots)
  const primary = sorted[0]
  const allAgree = sorted.slice(1).every((snapshot) => doLegacySnapshotsAgree(primary, snapshot))

  if (allAgree) {
    return primary
  }

  if (!primary || typeof primary !== 'object' || Array.isArray(primary)) {
    return primary
  }

  const mergedById = new Map()
  const anonymousMessages = []

  for (const snapshot of sorted) {
    for (const msg of getSnapshotMessages(snapshot)) {
      if (!msg || typeof msg !== 'object') continue
      if (msg.id !== undefined && msg.id !== null && String(msg.id) !== '') {
        const key = String(msg.id)
        if (!mergedById.has(key)) {
          mergedById.set(key, msg)
        }
      } else if (snapshot === primary) {
        anonymousMessages.push(msg)
      }
    }
  }

  const mergedMessages = [...mergedById.values(), ...anonymousMessages].sort((left, right) => {
    const timeDiff = (Number(left?.timestamp) || 0) - (Number(right?.timestamp) || 0)
    if (timeDiff !== 0) return timeDiff
    return String(left?.id ?? '').localeCompare(String(right?.id ?? ''))
  })

  // Snapshots disagreed, so preserve all known messages and reset the history pagination cursor
  // to force a clean reload when the chat is opened.
  return {
    ...primary,
    messages: mergedMessages,
    offset: 0,
    page: 0
  }
}

export default {
  async getAll(passwordOverride) {
    try {
      const db = await dbPromise
      const rows = await db.transaction(storeName).objectStore(storeName).getAll()
      const entriesByChatId = new Map()
      const legacyKeysToRetire = []

      for (const row of rows) {
        const decryptedChatId = row.chatId
          ? decrypt(row.chatId, passwordOverride)
          : decrypt(hexToBytes(row.name), passwordOverride)
        const decryptedValue = decrypt(row.value, passwordOverride)
        const expectedKey = deriveStorageKey(storeName, decryptedChatId, passwordOverride)
        const isCurrentRecord = Boolean(row.chatId) && row.name === expectedKey

        if (!isCurrentRecord) {
          legacyKeysToRetire.push(row.name)
        }

        let bucket = entriesByChatId.get(decryptedChatId)
        if (!bucket) {
          bucket = {
            name: decryptedChatId,
            expectedKey,
            currentValue: undefined,
            hasCurrentRecord: false,
            legacyValues: []
          }
          entriesByChatId.set(decryptedChatId, bucket)
        }

        if (isCurrentRecord) {
          bucket.currentValue = decryptedValue
          bucket.hasCurrentRecord = true
        } else {
          bucket.legacyValues.push(decryptedValue)
        }
      }

      const resolvedByChatId = new Map()
      for (const bucket of entriesByChatId.values()) {
        // Always give the current deterministic keyed record precedence over legacy entries,
        // regardless of IndexedDB iteration order. Reconcile legacy-only duplicates before
        // retiring old random-nonce keys so newer snapshots are never lost.
        const value = bucket.hasCurrentRecord
          ? bucket.currentValue
          : reconcileLegacySnapshots(bucket.legacyValues)

        resolvedByChatId.set(bucket.name, {
          name: bucket.name,
          value,
          expectedKey: bucket.expectedKey,
          isCurrentRecord: bucket.hasCurrentRecord
        })
      }

      if (legacyKeysToRetire.length > 0 && typeof db?.transaction === 'function') {
        try {
          const migrationTx = db.transaction(storeName, 'readwrite')
          const objectStore = migrationTx.objectStore(storeName)

          for (const entry of resolvedByChatId.values()) {
            if (!entry.isCurrentRecord) {
              objectStore.put({
                name: entry.expectedKey,
                chatId: encrypt(entry.name, passwordOverride),
                value: encrypt(entry.value, passwordOverride)
              })
            }
          }

          for (const legacyKey of legacyKeysToRetire) {
            objectStore.delete(legacyKey)
          }

          await migrationTx.done
        } catch {
          // Best-effort migration cleanup: decoded chat state is still returned accurately.
        }
      }

      return Array.from(resolvedByChatId.values(), ({ name, value }) => ({ name, value }))
    } catch {
      throw new Error('Invalid password')
    }
  },

  async set({ name, value }) {
    try {
      const db = await dbPromise
      const tx = db.transaction(storeName, 'readwrite')

      tx.objectStore(storeName).put({
        name: deriveStorageKey(storeName, name),
        chatId: encrypt(name),
        value: encrypt(toPersistedChat(value))
      })

      return tx.done
    } catch (err) {
      return Promise.reject(err)
    }
  },

  async saveAll(chats) {
    try {
      const db = await dbPromise
      const tx = db.transaction(storeName, 'readwrite')

      tx.objectStore(storeName).clear() // clear old chats

      chats.forEach(({ name, value }) => {
        tx.objectStore(storeName).put({
          name: deriveStorageKey(storeName, name),
          chatId: encrypt(name),
          value: encrypt(toPersistedChat(value))
        })
      })

      return tx.done
    } catch (err) {
      return Promise.reject(err)
    }
  },

  async clear() {
    const db = await dbPromise
    const tx = db.transaction(storeName, 'readwrite')

    tx.objectStore(storeName).clear()

    return tx.done
  }
}
