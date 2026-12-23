import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Buffer } from 'buffer'
import adamant from '@/lib/adamant'

const passwordHash = 'ab'.repeat(32)
const stores = vi.hoisted(() => ({
  chatList: new Map<string, any>(),
  common: new Map<string, any>(),
  security: new Map<string, any>()
}))

vi.mock('@/store', () => ({
  default: {
    state: { password: 'ab'.repeat(32) }
  }
}))

vi.mock('@/lib/idb/db', () => ({
  default: Promise.resolve({
    transaction(storeName: 'chatList' | 'common' | 'security') {
      const backing = stores[storeName]
      return {
        objectStore() {
          return {
            getAll: async () => Array.from(backing.values()),
            put: (record: any) => {
              backing.set(record.name, record)
            },
            delete: (key: string) => {
              backing.delete(key)
            },
            clear: () => {
              backing.clear()
            }
          }
        },
        done: Promise.resolve()
      }
    }
  })
}))

vi.unmock('@/lib/idb/state')
vi.unmock('@/lib/idb/crypto')
vi.unmock('@/lib/idb/stores/Chats')
vi.unmock('@/lib/idb/stores/Modules')
vi.unmock('@/lib/idb/stores/Security')

import { deriveStorageKey, encrypt } from '../crypto'
import Chats from '../stores/Chats'
import Modules from '../stores/Modules'
import Security from '../stores/Security'
import { readPersistedState } from '../state'
import { bytesToHex } from '@/lib/hex'

const ALICE_KP = adamant.makeKeypair(Buffer.alloc(32, 31)) as {
  publicKey: Buffer
  privateKey: Buffer
}
const BOB_KP = adamant.makeKeypair(Buffer.alloc(32, 32)) as {
  publicKey: Buffer
  privateKey: Buffer
}
const ALICE_PK = ALICE_KP.publicKey.toString('hex')
const BOB_PK = BOB_KP.publicKey.toString('hex')
const ALICE_ADDR = adamant.getAddressFromPublicKey(ALICE_PK)
const BOB_ADDR = adamant.getAddressFromPublicKey(BOB_PK)

describe('IndexedDB migration precedence and restore hardening', () => {
  beforeEach(() => {
    stores.chatList.clear()
    stores.common.clear()
    stores.security.clear()
  })

  it.each(['legacy-first', 'current-first'] as const)(
    'prefers the current deterministic chat record regardless of IDB key order (%s) and retires legacy entries',
    async (order) => {
      const chatId = ALICE_ADDR
      const legacyKey = bytesToHex(encrypt(chatId, passwordHash))
      const legacyRow = {
        name: legacyKey,
        value: encrypt({ messages: [{ id: 'stale' }], offset: 0 }, passwordHash)
      }
      const currentKey = deriveStorageKey('chatList', chatId, passwordHash)
      const currentRow = {
        name: currentKey,
        chatId: encrypt(chatId, passwordHash),
        value: encrypt({ messages: [{ id: 'fresh' }], offset: 1 }, passwordHash)
      }

      if (order === 'legacy-first') {
        stores.chatList.set(legacyRow.name, legacyRow)
        stores.chatList.set(currentRow.name, currentRow)
      } else {
        stores.chatList.set(currentRow.name, currentRow)
        stores.chatList.set(legacyRow.name, legacyRow)
      }

      const restored = await Chats.getAll(passwordHash)
      expect(restored).toEqual([
        { name: chatId, value: { messages: [{ id: 'fresh' }], offset: 1 } }
      ])
      expect(stores.chatList.has(currentKey)).toBe(true)
      expect(stores.chatList.has(legacyKey)).toBe(false)
    }
  )

  it('strips legacy wallet privateKey/web3Account, rejects unknown keys, and filters poisoned publicKeys on restore', async () => {
    await Modules.saveAll([
      {
        name: 'eth',
        value: {
          address: '0x1234',
          privateKey: '0xsecret',
          web3Account: { privateKey: '0xsecret' },
          balance: 1
        }
      },
      {
        name: 'injectedRootField',
        value: { evil: true }
      }
    ])

    await Security.saveAll([
      {
        name: 'publicKeys',
        value: {
          [ALICE_ADDR]: ALICE_PK,
          [BOB_ADDR]: ALICE_PK // poisoned: ALICE's key attributed to BOB!
        }
      },
      {
        name: 'password',
        value: 'should-be-ignored'
      }
    ])

    const persisted: any = await readPersistedState(passwordHash)
    expect(persisted.eth).toEqual({ address: '0x1234', balance: 1 })
    expect(persisted.eth.privateKey).toBeUndefined()
    expect(persisted.eth.web3Account).toBeUndefined()
    expect(persisted.injectedRootField).toBeUndefined()
    expect(persisted.password).toBeUndefined()
    expect(persisted.publicKeys).toEqual({ [ALICE_ADDR]: ALICE_PK })
  })
})
