import dbPromise from '@/lib/idb/db'
import { deriveStorageKey, encrypt, decrypt } from '../crypto'
import { hexToBytes } from '@/lib/hex'

const storeName = 'chatList'

export default {
  async getAll(passwordOverride) {
    try {
      const db = await dbPromise
      const rows = await db.transaction(storeName).objectStore(storeName).getAll()
      const resolvedByChatId = new Map()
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

        const existing = resolvedByChatId.get(decryptedChatId)
        // Always give the current deterministic keyed record precedence over legacy entries,
        // regardless of IndexedDB iteration order.
        if (!existing || isCurrentRecord) {
          resolvedByChatId.set(decryptedChatId, {
            name: decryptedChatId,
            value: decryptedValue,
            expectedKey,
            isCurrentRecord
          })
        }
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
        value: encrypt(value)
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
          value: encrypt(value)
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
