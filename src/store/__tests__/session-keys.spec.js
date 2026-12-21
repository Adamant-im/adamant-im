import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Base64 } from 'js-base64'

const { admGet, admPost, coinKeys, persisted, emptyClients, silentNode, PUBLIC_KEY } = vi.hoisted(
  () => ({
    admGet: vi.fn(),
    admPost: vi.fn(),
    /** Private keys handed to the BTC, DOGE and DASH wallets */
    coinKeys: [],
    persisted: { security: [], chats: [] },
    emptyClients: new Proxy(
      {},
      { get: () => ({ getNodes: () => [], onStatusUpdate: () => {}, useFastest: true }) }
    ),
    silentNode: (name) => {
      const node = new Proxy({}, { get: () => () => new Promise(() => {}) })
      return { [name]: node, default: node }
    },
    PUBLIC_KEY: Uint8Array.from([
      2, 121, 190, 102, 126, 249, 220, 187, 172, 85, 160, 98, 149, 206, 135, 11, 7, 2, 155, 252,
      219, 45, 206, 40, 217, 89, 242, 129, 91, 22, 248, 23, 152
    ])
  })
)

vi.mock('tiny-secp256k1', () => ({}))
vi.mock('ecpair', () => ({
  ECPairFactory: () => ({
    fromPrivateKey: (key) => {
      const privateKey = Uint8Array.from(key)
      coinKeys.push(privateKey)
      return { privateKey, publicKey: PUBLIC_KEY }
    }
  })
}))
vi.mock('@/lib/nodes/adm', () => ({
  default: { get: admGet, post: admPost, assertAnyNodeOnline: () => Promise.resolve() }
}))
// Balance updates of the wallets are not a part of this spec: their nodes never answer
vi.mock('@/lib/nodes', () => ({
  nodes: emptyClients,
  ...silentNode('dogeIndexer'),
  ...silentNode('btcIndexer'),
  ...silentNode('ethIndexer')
}))
vi.mock('@/lib/nodes/services', () => ({ services: emptyClients, default: emptyClients }))
vi.mock('@/lib/nodes/eth', () => silentNode('eth'))
vi.mock('@/lib/nodes/btc', () => silentNode('btc'))
vi.mock('@/lib/nodes/dash', () => silentNode('dash'))
vi.mock('@/lib/nodes/doge', () => silentNode('doge'))
vi.mock('@/lib/nodes/eth-indexer', () => silentNode('ethIndexer'))
vi.mock('@/lib/nodes/btc-indexer', () => silentNode('btcIndexer'))
vi.mock('@/lib/nodes/doge-indexer', () => silentNode('dogeIndexer'))
vi.mock('@/lib/nodes/rate-info-service', () => silentNode('rateInfoClient'))
vi.mock('@/lib/nodes/ipfs', () => silentNode('ipfs'))
// The common test setup replaces it with a stub
vi.unmock('@/lib/idb/state')
vi.mock('@/lib/idb/db', () => ({ default: Promise.resolve(null) }))
vi.mock('@/lib/idb/stores/Modules', () => ({ default: { getAll: async () => [] } }))
vi.mock('@/lib/idb/stores/Chats', () => ({ default: { getAll: async () => persisted.chats } }))
vi.mock('@/lib/idb/stores/Security', () => ({
  default: { getAll: async () => persisted.security }
}))
vi.mock('@/lib/idb/crypto', () => ({ encryptPassword: async () => 'ab'.repeat(32) }))

import utils from '@/lib/adamant'
import * as admApi from '@/lib/adamant-api'
import { AttachmentApi } from '@/lib/attachment-api'
import { createPasswordKdfDescriptor, savePasswordKdfDescriptor } from '@/lib/idb/passwordKdf'
import { AllNodesOfflineError } from '@/lib/nodes/utils/errors'
import { createSessionGuard } from '@/lib/accountSession'
import cache from '@/store/cache'
import { getEthPrivateKey } from '@/store/modules/eth-base/eth-key-vault'
import store from '@/store'

const PASSPHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const ADDRESS = utils.getAddressFromPublicKey(
  utils.makeKeypair(utils.createPassphraseHash(PASSPHRASE)).publicKey
)
const account = { address: ADDRESS, balance: '0', unconfirmedBalance: '0' }
const isZeroed = (key) => key.every((byte) => byte === 0)

/** Nothing that belongs to the account may be left in the store or in the API client */
function expectNoSession() {
  expect(admApi.isReady()).toBe(false)
  expect(store.state.passphrase).toBe('')
  expect(store.state.password).toBe('')
  expect(store.state.address).toBe('')
  expect(store.state.chat.chats).not.toHaveProperty('U42')
}

describe('account keys in memory', () => {
  beforeEach(async () => {
    await store.dispatch('reset')
    coinKeys.length = 0
    admPost.mockReset().mockResolvedValue({ success: false })
    admGet.mockReset().mockImplementation(async (url) => {
      if (url === '/api/accounts') return { success: true, account }
      return { success: false }
    })
    savePasswordKdfDescriptor(createPasswordKdfDescriptor())
    persisted.security = [
      { name: 'passphrase', value: Base64.encode(PASSPHRASE) },
      { name: 'address', value: ADDRESS }
    ]
    persisted.chats = [{ name: 'U42', value: { messages: [], offset: 0 } }]
  })

  it('are destroyed at logout in every module', async () => {
    const attachmentKeys = []
    const destroy = vi.spyOn(AttachmentApi.prototype, 'destroy').mockImplementation(function () {
      attachmentKeys.push(this.myKeypair.privateKey)
      destroy.mockRestore()
      this.destroy()
    })

    await store.dispatch('login', PASSPHRASE)
    const ethAddress = store.state.eth.address
    const seed = cache.mnemonicToSeedSync(PASSPHRASE)
    expect(admApi.isReady()).toBe(true)
    expect(coinKeys).toHaveLength(3)
    expect(coinKeys.some(isZeroed)).toBe(false)
    expect(getEthPrivateKey(ethAddress)).not.toBe('')

    // A contact edited a while ago used to interrupt the cleanup of the modules after it
    store.state.partners.lastChange = 1
    await store.dispatch('logout')

    expectNoSession()
    expect(() => admApi.sendTokens('U42', 1)).toThrow()
    expect(coinKeys.every(isZeroed)).toBe(true)
    expect(getEthPrivateKey(ethAddress)).toBe('')
    expect(isZeroed(seed)).toBe(true)
    expect(attachmentKeys).toHaveLength(1)
    expect(attachmentKeys.every(isZeroed)).toBe(true)
  })

  it('belong to a session that ends at logout', async () => {
    await store.dispatch('login', PASSPHRASE)
    const session = createSessionGuard()
    expect(session.isActive()).toBe(true)

    await store.dispatch('logout')
    await store.dispatch('login', PASSPHRASE)

    // The address is the same, but it is another session
    expect(store.state.address).toBe(ADDRESS)
    expect(session.isActive()).toBe(false)
  })

  it('are destroyed when a node rejects the login', async () => {
    let seed
    admGet.mockImplementation(async () => {
      seed = cache.mnemonicToSeedSync(PASSPHRASE)
      return { success: true, account: { ...account, address: 'U1' } }
    })

    await expect(store.dispatch('login', PASSPHRASE)).rejects.toThrow()

    expectNoSession()
    expect(isZeroed(seed)).toBe(true)
  })

  it('are destroyed when a node rejects the password login', async () => {
    let seed
    admGet.mockImplementation(async () => {
      seed = cache.mnemonicToSeedSync(PASSPHRASE)
      // The decrypted data waits for the answer of the node
      expect(store.state.passphrase).toBe('')
      expect(store.state.chat.chats).not.toHaveProperty('U42')
      throw new Error('Request failed with status code 500')
    })

    await expect(store.dispatch('loginViaPassword', 'password')).rejects.toThrow('500')

    expectNoSession()
    expect(isZeroed(seed)).toBe(true)
  })

  it('stay when the password login is accepted', async () => {
    await store.dispatch('loginViaPassword', 'password')

    expect(admApi.isReady()).toBe(true)
    expect(store.state.address).toBe(ADDRESS)
    expect(Base64.decode(store.state.passphrase)).toBe(PASSPHRASE)
    expect(store.state.chat.chats).toHaveProperty('U42')
  })

  it('stay when the account is unlocked without any node available and finish local setup', async () => {
    admGet.mockRejectedValue(new AllNodesOfflineError('adm'))

    await expect(store.dispatch('loginViaPassword', 'password')).rejects.toMatchObject({
      idbUnlocked: true
    })

    expect(admApi.isReady()).toBe(true)
    expect(store.state.IDBReady).toBe(true)
    expect(store.state.address).toBe(ADDRESS)
    expect(store.state.chat.chats).toHaveProperty('U42')
    expect(coinKeys).toHaveLength(3)
    expect(getEthPrivateKey(store.state.eth.address)).not.toBe('')
  })

  it('keeps the passphrase off the offline-login error and console output (#1043)', async () => {
    admGet.mockRejectedValue(new AllNodesOfflineError('adm'))
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})

    let caughtError
    try {
      await store.dispatch('loginViaPassword', 'password')
    } catch (err) {
      caughtError = err
    }

    expect(caughtError).toBeDefined()
    expect(caughtError.idbUnlocked).toBe(true)
    expect(caughtError.account).toBeUndefined()
    expect(JSON.stringify(caughtError)).not.toContain(PASSPHRASE)

    // Logging the safe code as LoginPasswordForm does must never leak the passphrase
    console.info(caughtError?.code || caughtError?.name || 'LoginError')
    const logged = infoSpy.mock.calls.flat().map(String).join(' ')
    expect(logged).not.toContain(PASSPHRASE)

    // Even after logout, the retained caught error holds no reference to the passphrase
    await store.dispatch('logout')
    expect(Object.values(caughtError)).not.toContain(PASSPHRASE)
    infoSpy.mockRestore()
  })

  it('cancels a pending password unlock on removePassword from login screen while preserving settings flow', async () => {
    let resolveAccount
    admGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAccount = resolve
        })
    )

    const pendingUnlock = store.dispatch('loginViaPassword', 'password')
    // Wait until decryption finishes and `/api/accounts` is in flight
    await new Promise((resolve) => setTimeout(resolve, 0))

    // User clicks "Remove password" on the login screen before `/api/accounts` returns
    await store.dispatch('removePassword')
    resolveAccount({ success: true, account })

    await expect(pendingUnlock).rejects.toMatchObject({ name: 'SessionChangedError' })
    expect(store.state.IDBReady).toBe(false)
    expectNoSession()

    // Separate Settings flow: removing the saved password while already logged in keeps session active
    savePasswordKdfDescriptor(createPasswordKdfDescriptor())
    admGet.mockResolvedValueOnce({ success: true, account })
    await store.dispatch('loginViaPassword', 'password')
    expect(store.getters.isLogged).toBe(true)
    expect(admApi.isReady()).toBe(true)

    await store.dispatch('removePassword')
    expect(store.getters.isLogged).toBe(true)
    expect(admApi.isReady()).toBe(true)
    expect(store.state.address).toBe(ADDRESS)
  })

  it('invalidates an in-flight login on logout and prevents overlapping logins from corrupting the active session', async () => {
    const PASSPHRASE_B =
      'legal winner thank year wave sausage worth useful legal winner thank yellow'
    const ADDRESS_B = utils.getAddressFromPublicKey(
      utils.makeKeypair(utils.createPassphraseHash(PASSPHRASE_B)).publicKey
    )

    let resolveA
    let rejectA
    admGet.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          resolveA = resolve
          rejectA = reject
        })
    )

    const loginA = store.dispatch('login', PASSPHRASE)
    await store.dispatch('logout')
    resolveA({ success: true, account })

    await expect(loginA).rejects.toMatchObject({ name: 'SessionChangedError' })
    expectNoSession()
    expect(coinKeys).toHaveLength(0)

    // Overlapping logins: A fails late after B succeeds -> must not lock B's session
    admGet.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectA = reject
        })
    )
    admGet.mockResolvedValueOnce({
      success: true,
      account: { address: ADDRESS_B, balance: '0', unconfirmedBalance: '0' }
    })

    const slowLoginA = store.dispatch('login', PASSPHRASE)
    await store.dispatch('login', PASSPHRASE_B)
    expect(store.state.address).toBe(ADDRESS_B)

    rejectA(new Error('late failure from A'))
    await expect(slowLoginA).rejects.toThrow('late failure from A')
    expect(admApi.isReady()).toBe(true)
    expect(store.state.address).toBe(ADDRESS_B)
  })
})
