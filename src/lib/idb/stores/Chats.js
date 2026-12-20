import dbPromise from '@/lib/idb/db'
import { deriveStorageKey, encrypt, decrypt } from '../crypto'
import { hexToBytes } from '@/lib/hex'

const storeName = 'chatList'

export default {
  async getAll(passwordOverride) {
    try {
      const db = await dbPromise
      const chats = await db.transaction(storeName).objectStore(storeName).getAll()

      return chats.map(({ name, chatId, value }) => {
        return {
          name: chatId
            ? decrypt(chatId, passwordOverride)
            : decrypt(hexToBytes(name), passwordOverride),
          value: decrypt(value, passwordOverride)
        }
      })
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
