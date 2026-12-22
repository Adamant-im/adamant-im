import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'vuex'
import { mount } from '@vue/test-utils'

const admMocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  getSyncedHeight: vi.fn(() => 10_000),
  getTransactionWithCorroboration: vi.fn(),
  assertAnyNodeOnline: vi.fn(() => Promise.resolve()),
  sendChatTransaction: vi.fn()
}))

const socketHandlers = vi.hoisted(() => ({}) as Record<string, (tx: any) => void>)
const socketClientMock = vi.hoisted(() => ({
  subscribe: vi.fn((event: string, cb: (tx: any) => void) => {
    socketHandlers[event] = cb
  }),
  setNodes: vi.fn(),
  setUseFastest: vi.fn(),
  setSocketEnabled: vi.fn(),
  init: vi.fn(),
  destroy: vi.fn()
}))

const btcIndexerMock = vi.hoisted(() => ({
  getBalance: vi.fn(),
  getUnspents: vi.fn(),
  getFeeRate: vi.fn(),
  getHeight: vi.fn(),
  walkHistory: vi.fn(),
  resetHistorySession: vi.fn(),
  getHistoryNodeUrl: vi.fn(() => 'https://btc-indexer.example'),
  getHistorySessionGeneration: vi.fn(() => 1)
}))

const dogeIndexerMock = vi.hoisted(() => ({
  useClient: vi.fn(),
  walkHistory: vi.fn(),
  resetHistorySession: vi.fn(),
  getHistoryNodeUrl: vi.fn(() => 'https://doge-indexer.example'),
  getHistorySessionGeneration: vi.fn(() => 1)
}))

const dashApiGetTransactionsMock = vi.hoisted(() => vi.fn())
const ethIndexerMock = vi.hoisted(() => ({
  walkHistory: vi.fn(),
  resetHistorySession: vi.fn(),
  getHistoryNodeUrl: vi.fn(() => 'https://eth-indexer.example'),
  getHistorySessionGeneration: vi.fn(() => 1)
}))

const ethRpcMock = vi.hoisted(() => ({
  useClient: vi.fn(),
  getClient: vi.fn(),
  assertAnyNodeOnline: vi.fn(() => Promise.resolve())
}))

const uploadFileMock = vi.hoisted(() => vi.fn())
const idbDbHolder = vi.hoisted(() => ({ current: null as any }))

const rootStoreMock = vi.hoisted(() => ({
  state: {
    address: '',
    password: '',
    publicKeys: {} as Record<string, string>,
    isOnline: true,
    options: {
      useSocketConnection: false,
      formatMessages: false,
      suppressWarningOnAddressesNotification: true
    },
    adm: {
      addressesValidated: false,
      validatedCryptos: {} as Record<string, any>
    },
    eth: { address: '' },
    btc: { address: '' },
    doge: { address: '' },
    dash: { address: '' },
    nodes: { useFastestAdmNode: false }
  },
  getters: {
    publicKey: (address: string) => rootStoreMock.state.publicKeys[address],
    isAccountNew: () => false,
    'nodes/adm': []
  },
  commit: vi.fn((mutation: string, payload: any) => {
    if (mutation === 'setPublicKey') {
      rootStoreMock.state.publicKeys[payload.adamantAddress] = payload.publicKey
    }
  })
}))

vi.mock('@/store', () => ({ default: rootStoreMock }))
vi.mock('@/lib/nodes/adm', () => ({ default: admMocks }))
vi.mock('@/lib/nodes/eth', () => ({ default: ethRpcMock }))
vi.mock('@/lib/nodes/eth-indexer', () => ({ default: ethIndexerMock }))
vi.mock('@/lib/nodes', () => ({
  adm: admMocks,
  btcIndexer: btcIndexerMock,
  dogeIndexer: dogeIndexerMock,
  ethIndexer: ethIndexerMock,
  eth: ethRpcMock
}))
vi.mock('@/lib/bitcoin/dash-api', () => ({
  default: vi.fn().mockImplementation(function (this: any) {
    this.address = 'XdashAddress1'
    this.getTransactions = (...args: any[]) => dashApiGetTransactionsMock(...args)
    this.getBalance = vi.fn().mockResolvedValue(0)
  })
}))
vi.mock('@/lib/sockets', () => ({ default: socketClientMock }))
vi.mock('@/lib/files', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    uploadFile: (...args: any[]) => uploadFileMock(...args)
  }
})
vi.mock('@/lib/nodes/ipfs/index', () => ({ ipfs: {} }))
vi.mock('@/lib/idb/db', () => ({
  default: {
    then: (onFulfilled: any) => Promise.resolve(onFulfilled(idbDbHolder.current))
  }
}))
vi.mock('@/hooks/useConsiderOffline.js', () => ({
  useConsiderOffline: () => ({ subscribeOffline: () => () => {} })
}))
vi.mock('@/store/utils/coinUpdatesGuard', () => ({ default: () => true }))

// Restore real IDB modules (setup.js mocks them globally)
vi.unmock('@/lib/idb/state')
vi.unmock('@/lib/idb/crypto')
vi.unmock('@/lib/idb/stores/Chats')
vi.unmock('@/lib/idb/stores/Modules')
vi.unmock('@/lib/idb/stores/Security')

import adamant from '@/lib/adamant'
import * as admApi from '@/lib/adamant-api'
import { i18n } from '@/i18n'
import { startNewSession } from '@/lib/accountSession'
import { Cryptos, FetchStatus, Transactions, TransactionStatus } from '@/lib/constants'
import { AllNodesOfflineError } from '@/lib/nodes/utils/errors'
import { normalizeMessage } from '@/lib/chat/helpers/normalizeMessage'
import { AdmClient } from '@/lib/nodes/adm/AdmClient'
import { IpfsClient } from '@/lib/nodes/ipfs/IpfsClient'
import { EthIndexerClient } from '@/lib/nodes/eth-indexer/EthIndexerClient'
import { parseURI } from '@/lib/uri'
import admActions from '@/store/modules/adm/adm-actions'
import admMutations from '@/store/modules/adm/adm-mutations'
import admInitialState from '@/store/modules/adm/adm-state'
import btcActions from '@/store/modules/btc/btc-actions'
import dogeActions from '@/store/modules/doge/doge-actions'
import dashActions from '@/store/modules/dash/dash-actions'
import ethActions from '@/store/modules/eth/actions'
import chatModule from '@/store/modules/chat'
import socketsPlugin from '@/store/plugins/socketsPlugin'
import ChatPreview from '@/components/ChatPreview.vue'
import SendFundsForm from '@/components/SendFundsForm.vue'
import ChatsStore from '@/lib/idb/stores/Chats'
import ModulesStore from '@/lib/idb/stores/Modules'
import SecurityStore from '@/lib/idb/stores/Security'
import {
  CHAT_LAST_MESSAGE_HEIGHT_VERSION,
  readPersistedState,
  toPersistedModule
} from '@/lib/idb/state'

const MNEMONIC_A =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const MNEMONIC_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
const MNEMONIC_C = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above'
const MNEMONIC_SECOND = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong'

type DerivedAccount = {
  passphrase: string
  keypair: { publicKey: Buffer; privateKey: Buffer }
  publicKeyHex: string
  address: string
}

function deriveAccount(passphrase: string): DerivedAccount {
  const hash = adamant.createPassphraseHash(passphrase)
  const keypair = adamant.makeKeypair(hash) as { publicKey: Buffer; privateKey: Buffer }
  const publicKeyHex = keypair.publicKey.toString('hex')
  const address = adamant.getAddressFromPublicKey(keypair.publicKey)
  return { passphrase, keypair, publicKeyHex, address }
}

const alice = deriveAccount(MNEMONIC_A)
const bob = deriveAccount(MNEMONIC_B)
const charlie = deriveAccount(MNEMONIC_C)
const aliceSecond = deriveAccount(MNEMONIC_SECOND)

function signTx(
  tx: Record<string, any>,
  keypair: { publicKey: Buffer; privateKey: Buffer },
  secondKeypair?: { publicKey: Buffer; privateKey: Buffer }
): Record<string, any> {
  const copy: Record<string, any> = { ...tx }
  delete copy.signature
  delete copy.signSignature
  delete copy.id
  copy.signature = adamant.transactionSign(copy, keypair)
  if (secondKeypair) {
    const secondHash = (adamant as any).getHash(copy, false, true)
    copy.signSignature = (adamant as any).sign(secondHash, secondKeypair).toString('hex')
  }
  copy.id = adamant.getTransactionId(copy)
  return copy
}

function makeSignedSend(
  sender: DerivedAccount,
  recipient: DerivedAccount,
  amount: number,
  timestamp: number,
  height: number
): Record<string, any> {
  return {
    ...signTx(
      {
        type: Transactions.SEND,
        amount,
        timestamp,
        senderId: sender.address,
        senderPublicKey: sender.publicKeyHex,
        recipientId: recipient.address,
        asset: {}
      },
      sender.keypair
    ),
    height,
    blockId: `block-${height}`,
    confirmations: 3
  }
}

function makeSignedChat(
  sender: DerivedAccount,
  recipient: DerivedAccount,
  plaintext: string,
  timestamp: number,
  height: number,
  {
    amount = 0,
    chatType = 1,
    secondKeypair
  }: {
    amount?: number
    chatType?: number
    secondKeypair?: { publicKey: Buffer; privateKey: Buffer }
  } = {}
): Record<string, any> {
  const encoded = adamant.encodeMessage(
    plaintext,
    recipient.publicKeyHex,
    sender.keypair.privateKey
  )
  return {
    ...signTx(
      {
        type: Transactions.CHAT_MESSAGE,
        amount,
        timestamp,
        senderId: sender.address,
        senderPublicKey: sender.publicKeyHex,
        recipientId: recipient.address,
        asset: {
          chat: {
            message: encoded.message,
            own_message: encoded.nonce,
            type: chatType
          }
        }
      },
      sender.keypair,
      secondKeypair
    ),
    recipientPublicKey: recipient.publicKeyHex,
    height,
    blockId: `block-${height}`,
    confirmations: 3
  }
}

function createTestChatStore(address: string, extraModules: Record<string, any> = {}) {
  return createStore<any>({
    state: {
      address,
      isOnline: true,
      options: { useSocketConnection: true, formatMessages: false }
    },
    modules: {
      chat: chatModule as any,
      botCommands: { namespaced: true, actions: { reInitCommands() {} } },
      partners: {
        namespaced: true,
        getters: {
          displayName: () => () => ''
        }
      },
      ...extraModules
    }
  })
}

function createFakeIdb() {
  const stores: Record<string, Map<string, any>> = {}
  const getStore = (storeName: string) => {
    if (!stores[storeName]) {
      stores[storeName] = new Map()
    }
    return stores[storeName]
  }

  return {
    getAll: async (storeName: string) => Array.from(getStore(storeName).values()),
    put: async (storeName: string, entry: any) => {
      getStore(storeName).set(entry.name, entry)
    },
    transaction: (storeName: string) => {
      const storeApi = {
        clear: () => {
          getStore(storeName).clear()
        },
        put: async (entry: any) => {
          getStore(storeName).set(entry.name, entry)
        },
        getAll: async () => Array.from(getStore(storeName).values())
      }
      return {
        objectStore: () => storeApi,
        store: storeApi,
        complete: Promise.resolve(),
        done: Promise.resolve()
      }
    },
    clear: async (storeName: string) => {
      getStore(storeName).clear()
    },
    stores
  }
}

describe('PR #1064 Round 7 security and reliability regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    startNewSession()
    admApi.lock()
    rootStoreMock.state.address = ''
    rootStoreMock.state.password = ''
    rootStoreMock.state.publicKeys = {}
    admMocks.getSyncedHeight.mockReturnValue(10_000)
    admMocks.getTransactionWithCorroboration.mockResolvedValue({
      transaction: null,
      isInclusionCorroborated: false
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('ADM transaction history pagination (#1, #6, #7)', () => {
    it('does not collapse older ADM pagination when a verified row reports a deflated height of 2 (#1)', async () => {
      admApi.unlock(bob.passphrase)

      const newest = makeSignedSend(alice, bob, 100_000_000, 20_002, 500)
      const deflatedVerified = makeSignedSend(alice, bob, 100_000_000, 20_001, 2)
      const middlePayments = Array.from({ length: 23 }, (_, i) =>
        makeSignedSend(alice, bob, 100_000_000, 20_000 - i, 499 - i)
      )
      const olderPayment = makeSignedSend(alice, bob, 100_000_000, 19_000, 450)
      const allPayments = [newest, deflatedVerified, ...middlePayments, olderPayment] // 26 total

      admMocks.get.mockImplementation((_url: string, { offset = 0, limit = 25 }: any) =>
        Promise.resolve({ success: true, transactions: allPayments.slice(offset, offset + limit) })
      )

      const state: any = { ...admInitialState(), address: bob.address }
      const context = {
        state,
        commit: (name: string, payload: any) => (admMutations as any)[name](state, payload)
      }

      await admActions.getNewTransactions(context)
      expect(state.transactions[olderPayment.id]).toBeUndefined()
      await admActions.getOldTransactions(context)

      expect(admMocks.get.mock.calls[1][1]).not.toHaveProperty('and:toHeight')
      expect(admMocks.get.mock.calls[1][1].offset).toBeGreaterThan(0)
      expect(state.transactions[olderPayment.id]).toBeDefined()
      expect(Object.keys(state.transactions)).toHaveLength(26)
    })

    it('fetches both payments in the same block when they straddle a 25-row page boundary (#7)', async () => {
      admApi.unlock(bob.passphrase)

      const allPayments = Array.from({ length: 26 }, (_, i) => {
        const indexFromNewest = i
        // Rows 25 and 26 (indices 24 and 25) share block height 106
        const height = indexFromNewest >= 24 ? 106 : 130 - indexFromNewest
        return makeSignedSend(alice, bob, 100_000_000, 30_000 - indexFromNewest, height)
      })

      admMocks.get.mockImplementation((_url: string, query: any) => {
        const offset = query.offset || 0
        const limit = query.limit || 25
        return Promise.resolve({
          success: true,
          transactions: allPayments.slice(offset, offset + limit)
        })
      })

      const state: any = { ...admInitialState(), address: bob.address }
      const context = {
        state,
        commit: (name: string, payload: any) => (admMutations as any)[name](state, payload)
      }

      await admActions.getNewTransactions(context)
      expect(Object.keys(state.transactions)).toHaveLength(25)

      await admActions.getOldTransactions(context)
      expect(Object.keys(state.transactions)).toHaveLength(26)
      expect(state.transactions[allPayments[25].id]).toBeDefined()

      await admActions.getOldTransactions(context)
      expect(state.bottomReached).toBe(true)
    })

    it('resumes an unfinished ADM catch-up across timeout errors and ignores locally pending outgoing transfers (#6)', async () => {
      admApi.unlock(bob.passphrase)

      const initialPayment = makeSignedSend(alice, bob, 100_000_000, 10_000, 100)
      const newerPayments = Array.from({ length: 30 }, (_, i) =>
        makeSignedSend(alice, bob, 100_000_000, 10_030 - i, 130 - i)
      )
      const serverList = [...newerPayments, initialPayment] // 31 total newest-first

      const state: any = { ...admInitialState(), address: bob.address }
      const context = {
        state,
        commit: (name: string, payload: any) => (admMutations as any)[name](state, payload)
      }

      // 1. Complete initial sync with 1 payment
      admMocks.get.mockResolvedValueOnce({ success: true, transactions: [initialPayment] })
      await admActions.getNewTransactions(context)
      expect(Object.keys(state.transactions)).toHaveLength(1)

      // 2. 30 newer payments arrive; the second page times out on first refresh
      let failedOnce = false
      admMocks.get.mockImplementation((_url: string, query: any) => {
        const offset = query.offset || 0
        const limit = query.limit || 25
        if (offset > 0 && !failedOnce) {
          failedOnce = true
          return Promise.reject(new Error('Request timed out'))
        }
        return Promise.resolve({
          success: true,
          transactions: serverList.slice(offset, offset + limit)
        })
      })

      await expect(admActions.getNewTransactions(context)).rejects.toThrow('Request timed out')
      expect(Object.keys(state.transactions)).toHaveLength(26)
      expect(state.newTxCatchUp).toMatchObject({ offset: 25 })

      // 3. Retry completes the walk without stopping early on its own partial page
      await admActions.getNewTransactions(context)
      expect(Object.keys(state.transactions)).toHaveLength(31)
      expect(state.newTxCatchUp).toBeNull()

      // Scrolling older reaches the true bottom with all 31 payments present
      await admActions.getOldTransactions(context)
      expect(state.bottomReached).toBe(true)
      expect(Object.keys(state.transactions)).toHaveLength(31)

      // 4. Local outgoing PENDING transfer must never establish continuity
      const state2: any = { ...admInitialState(), address: bob.address }
      const ctx2 = {
        state: state2,
        commit: (name: string, payload: any) => (admMutations as any)[name](state2, payload)
      }
      admMocks.get.mockReset()
      admMocks.get.mockResolvedValueOnce({ success: true, transactions: [initialPayment] })
      await admActions.getNewTransactions(ctx2)

      const outgoing = makeSignedSend(bob, alice, 50_000_000, 10_040, 140)
      admMocks.post.mockResolvedValueOnce({ success: true, transactionId: outgoing.id })
      await admActions.sendTokens(ctx2, { address: alice.address, amount: 0.5 })
      expect(state2.transactions[outgoing.id]?.status).toBe('PENDING')

      const listWithOutgoing = [outgoing, ...newerPayments, initialPayment] // 32 total
      admMocks.get.mockImplementation((_url: string, query: any) => {
        const offset = query.offset || 0
        const limit = query.limit || 25
        return Promise.resolve({
          success: true,
          transactions: listWithOutgoing.slice(offset, offset + limit)
        })
      })

      await admActions.getNewTransactions(ctx2)
      expect(Object.keys(state2.transactions)).toHaveLength(32)
    })
  })

  describe('Chat polling, single-node catch-up, ordering, pruning & previews (#2, #3, #4, #9, #16)', () => {
    it('delivers >25 newer messages and walks past hidden AIP-6 signal pages on a single node (#2)', async () => {
      admApi.unlock(bob.passphrase)
      // Single-node setup: corroboration never succeeds
      admMocks.getTransactionWithCorroboration.mockResolvedValue({
        transaction: null,
        isInclusionCorroborated: false
      })

      const baselineMsg = makeSignedChat(alice, bob, 'initial', 10_000, 100)
      const hiddenSignals = Array.from({ length: 25 }, (_, i) =>
        makeSignedChat(alice, bob, `signal-${i}`, 10_200 - i, 200 - i, { chatType: 3 })
      )
      const newerVisible = Array.from({ length: 5 }, (_, i) =>
        makeSignedChat(alice, bob, `newer-${i}`, 10_150 - i, 150 - i)
      )

      let serverChats = [baselineMsg]
      admMocks.get.mockImplementation((_url: string, params: any) => {
        const offset = params.offset || 0
        return Promise.resolve({
          count: serverChats.length,
          transactions: serverChats.slice(offset, offset + (params.limit || 100)),
          nodeTimestamp: 10_500
        })
      })

      const store = createTestChatStore(bob.address)
      store.commit('chat/setFulfilled', true)

      // Baseline poll on single node: watermark stays 0, baselineMsg is recorded as synced
      await store.dispatch('chat/getNewMessages')
      expect(store.state.chat.lastMessageHeight).toBe(0)
      expect(store.getters['chat/messages'](alice.address).map((m: any) => m.id)).toEqual([
        baselineMsg.id
      ])

      // Now 25 hidden AIP-6 signals + 5 visible messages arrive ahead of baselineMsg
      serverChats = [...hiddenSignals, ...newerVisible, baselineMsg]
      await store.dispatch('chat/getNewMessages')

      expect(store.state.chat.lastMessageHeight).toBe(0)
      const deliveredIds = store.getters['chat/messages'](alice.address).map((m: any) => m.id)
      for (const msg of newerVisible) {
        expect(deliveredIds).toContain(msg.id)
      }
      expect(deliveredIds).toContain(baselineMsg.id)
    })

    it('delivers more than 25 signed messages by the first poll while lastMessageHeight is 0 (#3)', async () => {
      admApi.unlock(bob.passphrase)

      const newest25 = Array.from({ length: 25 }, (_, i) =>
        makeSignedChat(alice, bob, `msg-${i}`, 20_030 - i, 300 - i)
      )
      const olderFromCharlie = makeSignedChat(charlie, bob, 'older charlie', 20_000, 250)
      const serverChats = [...newest25, olderFromCharlie] // 26 total

      admMocks.get.mockImplementation((_url: string, params: any) => {
        const offset = params.offset || 0
        return Promise.resolve({
          count: serverChats.length,
          transactions: serverChats.slice(offset, offset + (params.limit || 100)),
          nodeTimestamp: 20_100
        })
      })
      admMocks.getTransactionWithCorroboration.mockResolvedValue({
        transaction: newest25[0],
        isInclusionCorroborated: true
      })

      const store = createTestChatStore(bob.address)
      store.commit('chat/setFulfilled', true)

      await store.dispatch('chat/getNewMessages')

      // Must deliver both the newest 25 AND the 26th older message from Charlie before advancing height
      expect(store.getters['chat/messages'](alice.address)).toHaveLength(25)
      expect(store.getters['chat/messages'](charlie.address).map((m: any) => m.id)).toEqual([
        olderFromCharlie.id
      ])
      expect(store.state.chat.lastMessageHeight).toBe(300)
    })

    it('does not delete Charlie chat when an account-wide signed poll returns only Alice (#4)', async () => {
      admApi.unlock(bob.passphrase)

      const alicePreview = {
        ...makeSignedChat(alice, bob, 'alice preview', 15_000, 200),
        signature: undefined
      }
      const charliePreview = {
        ...makeSignedChat(charlie, bob, 'charlie preview', 15_001, 201),
        signature: undefined
      }
      const aliceSigned = makeSignedChat(alice, bob, 'alice signed', 15_000, 200)

      admMocks.get
        .mockResolvedValueOnce({
          count: 2,
          chats: [{ lastTransaction: alicePreview }, { lastTransaction: charliePreview }]
        })
        .mockResolvedValueOnce({
          count: 1,
          transactions: [aliceSigned],
          nodeTimestamp: 15_010
        })
      admMocks.getTransactionWithCorroboration.mockResolvedValueOnce({
        transaction: aliceSigned,
        isInclusionCorroborated: true
      })

      const store = createTestChatStore(bob.address)
      await store.dispatch('chat/loadChats')
      await store.dispatch('chat/getNewMessages')

      expect(store.getters['chat/partners']).toContain(charlie.address)
      expect(store.getters['chat/messages'](charlie.address)).toHaveLength(1)
      expect(store.getters['chat/messages'](alice.address)).toHaveLength(1)
    })

    it('preserves chronological preview order (203, not 201) after loadChats followed by descending first poll (#9)', async () => {
      admApi.unlock(bob.passphrase)

      const m203 = makeSignedChat(alice, bob, 'newest 203', 10_203, 203)
      const m202 = makeSignedChat(alice, bob, 'middle 202', 10_202, 202)
      const m201 = makeSignedChat(alice, bob, 'oldest 201', 10_201, 201)
      const preview203 = { ...m203, signature: undefined }

      admMocks.get
        .mockResolvedValueOnce({
          count: 1,
          chats: [{ lastTransaction: preview203 }]
        })
        .mockResolvedValueOnce({
          count: 3,
          transactions: [m203, m202, m201],
          nodeTimestamp: 10_210
        })
      admMocks.getTransactionWithCorroboration.mockResolvedValueOnce({
        transaction: m203,
        isInclusionCorroborated: true
      })

      const store = createTestChatStore(bob.address)
      await store.dispatch('chat/loadChats')
      expect(store.getters['chat/lastMessage'](alice.address)?.id).toBe(m203.id)

      await store.dispatch('chat/getNewMessages')
      expect(store.getters['chat/lastMessage'](alice.address)?.id).toBe(m203.id)
      expect(store.getters['chat/lastMessage'](alice.address)?.message).toBe('newest 203')
      expect(store.getters['chat/messages'](alice.address).map((m: any) => m.id)).toEqual([
        m201.id,
        m202.id,
        m203.id
      ])
    })

    it('renders neutral localized text without an unverified amount for unsigned ADM transfer previews (#16)', () => {
      const unsignedTransferPreview = normalizeMessage({
        id: '999888777',
        type: Transactions.SEND,
        senderId: alice.address,
        recipientId: bob.address,
        amount: 500_000_000,
        timestamp: 25_000,
        height: 400,
        isSignatureVerified: false
      } as any)

      expect(unsignedTransferPreview).toMatchObject({
        type: 'message',
        amount: 0,
        message: 'chats.adm_transfer_preview',
        i18n: true,
        isSignatureVerified: false,
        isUnverifiedTransfer: true
      })

      const store = createTestChatStore(bob.address)
      const wrapper = mount(ChatPreview, {
        props: {
          userId: bob.address,
          contactId: alice.address,
          transaction: unsignedTransferPreview as any
        },
        global: {
          plugins: [store, i18n],
          mocks: {
            $route: { query: {} },
            $router: { push: vi.fn() }
          },
          stubs: {
            'v-list-item': { template: '<div><slot name="prepend" /><slot /></div>' },
            'v-list-item-title': { template: '<div><slot /></div>' },
            'v-list-item-subtitle': { template: '<div class="subtitle"><slot /></div>' },
            'v-badge': true,
            'v-icon': true,
            'chat-avatar': true,
            icon: true
          }
        }
      })

      expect(wrapper.find('.subtitle').text()).toContain('ADM transfer')
      expect(wrapper.find('.subtitle').text()).not.toContain('5')
    })
  })

  describe('Second-signature verification via signed type-1 registration (#5)', () => {
    it('verifies genuine second-signed chat, KVS, and socket transactions while rejecting forged signSignature', async () => {
      admApi.unlock(bob.passphrase)

      const registrationTx = signTx(
        {
          type: Transactions.SIGNATURE,
          amount: 0,
          timestamp: 1_000,
          senderId: alice.address,
          senderPublicKey: alice.publicKeyHex,
          asset: {
            signature: {
              publicKey: aliceSecond.publicKeyHex
            }
          }
        },
        alice.keypair
      )

      const secondSignedChat = makeSignedChat(alice, bob, 'hello with 2nd sig', 2_000, 100, {
        secondKeypair: aliceSecond.keypair
      })
      const forgedSecondSignedChat = makeSignedChat(alice, bob, 'forged 2nd sig', 2_001, 101, {
        secondKeypair: charlie.keypair
      })

      const encryptedKvsValue = JSON.stringify(
        (adamant as any).encodeValue(
          { [bob.address]: { displayName: 'Bob' } },
          alice.keypair.privateKey
        )
      )
      const secondSignedKvs = signTx(
        {
          type: Transactions.STATE,
          amount: 0,
          timestamp: 2_002,
          senderId: alice.address,
          senderPublicKey: alice.publicKeyHex,
          asset: { state: { key: 'contact_list', value: encryptedKvsValue, type: 0 } }
        },
        alice.keypair,
        aliceSecond.keypair
      )

      admMocks.get.mockImplementation((url: string, params: any) => {
        if (url === '/api/transactions' && params?.['and:type'] === Transactions.SIGNATURE) {
          return Promise.resolve({ success: true, transactions: [registrationTx] })
        }
        if (url === '/api/chats/get') {
          return Promise.resolve({
            count: 2,
            transactions: [secondSignedChat, forgedSecondSignedChat],
            nodeTimestamp: 2_010
          })
        }
        if (url === '/api/states/get') {
          return Promise.resolve({
            success: true,
            transactions: [secondSignedKvs]
          })
        }
        return Promise.resolve({ success: true, transactions: [] })
      })

      // 1. Chat polling accepts genuine second-signed message and drops forged one
      const chats = await admApi.getChats(0, 0, 'desc')
      expect(chats.transactions.map((t: any) => t.id)).toEqual([secondSignedChat.id])
      expect(chats.transactions[0].message).toBe('hello with 2nd sig')

      // 2. KVS read accepts genuine second-signed STATE transaction
      admApi.unlock(alice.passphrase)
      const kvsValue = await admApi.getStored('contact_list', alice.address, 1, {
        requireEncrypted: true
      })
      expect(kvsValue).toEqual({ [bob.address]: { displayName: 'Bob' } })

      // 3. Socket plugin accepts genuine second-signed socket message asynchronously
      admApi.unlock(bob.passphrase)
      const dispatched: any[] = []
      const mockStore: any = {
        state: {
          address: bob.address,
          chat: { isFulfilled: true, chats: {} },
          nodes: { useFastestAdmNode: false },
          options: { useSocketConnection: true }
        },
        getters: { 'nodes/adm': [] },
        watch: vi.fn(),
        subscribe: vi.fn(),
        dispatch: vi.fn((type: string, payload: any) => dispatched.push({ type, payload }))
      }
      socketsPlugin(mockStore)
      socketHandlers.newMessage(secondSignedChat)
      await vi.waitFor(() => {
        expect(dispatched).toHaveLength(1)
      })
      expect(dispatched[0].payload[0].message).toBe('hello with 2nd sig')
    })
  })

  describe('IndexedDB chat polling cursor migration (#8)', () => {
    it('resets unversioned legacy chat.lastMessageHeight to 0 and preserves versioned cursors', async () => {
      const fakeDb = createFakeIdb()
      idbDbHolder.current = fakeDb
      const passwordHash = '22'.repeat(32)
      rootStoreMock.state.password = passwordHash

      // 1. Legacy unversioned chat module with poisoned lastMessageHeight: 509
      await ModulesStore.saveAll([
        {
          name: 'chat',
          value: {
            isFulfilled: true,
            lastMessageHeight: 509,
            offset: 25
          }
        }
      ])
      await ChatsStore.saveAll([])
      await SecurityStore.saveAll([
        { name: 'address', value: bob.address },
        { name: 'publicKeys', value: {} }
      ])

      const restoredLegacy: any = await readPersistedState(passwordHash)
      expect(restoredLegacy.chat.isFulfilled).toBe(true)
      expect(restoredLegacy.chat.lastMessageHeight).toBe(0)

      // Polling after restoring legacy cursor must NOT send fromHeight: 509 and receives height 505
      admApi.unlock(bob.passphrase)
      const msg505 = makeSignedChat(alice, bob, 'signed at 505', 30_000, 505)
      admMocks.get.mockResolvedValueOnce({
        count: 1,
        transactions: [msg505],
        nodeTimestamp: 30_010
      })
      admMocks.getTransactionWithCorroboration.mockResolvedValueOnce({
        transaction: msg505,
        isInclusionCorroborated: true
      })

      const store = createTestChatStore(bob.address)
      store.commit('chat/setFulfilled', restoredLegacy.chat.isFulfilled)
      store.commit('chat/setHeight', restoredLegacy.chat.lastMessageHeight)

      await store.dispatch('chat/getNewMessages')
      expect(admMocks.get.mock.calls[0][1]).not.toHaveProperty('fromHeight')
      expect(store.getters['chat/messages'](alice.address).map((m: any) => m.id)).toEqual([
        msg505.id
      ])
      expect(store.state.chat.lastMessageHeight).toBe(505)

      // 2. Versioned snapshot persisted by the new build preserves lastMessageHeight: 505
      const persistedChat: any = toPersistedModule('chat', {
        isFulfilled: true,
        lastMessageHeight: 505,
        chats: {},
        noActiveNodesDialog: true
      })
      expect(persistedChat.lastMessageHeightVersion).toBe(CHAT_LAST_MESSAGE_HEIGHT_VERSION)
      expect(persistedChat.chats).toBeUndefined()
      expect(persistedChat.noActiveNodesDialog).toBeUndefined()

      await ModulesStore.saveAll([
        {
          name: 'chat',
          value: persistedChat
        }
      ])
      const restoredVersioned: any = await readPersistedState(passwordHash)
      expect(restoredVersioned.chat.lastMessageHeight).toBe(505)
      expect(restoredVersioned.chat.lastMessageHeightVersion).toBeUndefined()
    })
  })

  describe('UTXO account session guards (#10, #11)', () => {
    it('guards exported BTC updateStatus and updateHeight callbacks against stale account A responses (#10)', async () => {
      let resolveBalanceA!: (v: number) => void
      let resolveUtxoA!: (v: any[]) => void
      let resolveFeeA!: (v: Record<string, number>) => void
      let resolveHeightA!: (v: number) => void

      btcIndexerMock.getBalance.mockImplementationOnce(
        () => new Promise((resolve) => (resolveBalanceA = resolve))
      )
      btcIndexerMock.getUnspents.mockImplementationOnce(
        () => new Promise((resolve) => (resolveUtxoA = resolve))
      )
      btcIndexerMock.getFeeRate.mockImplementationOnce(
        () => new Promise((resolve) => (resolveFeeA = resolve))
      )
      btcIndexerMock.getHeight.mockImplementationOnce(
        () => new Promise((resolve) => (resolveHeightA = resolve))
      )

      const state: any = {
        address: '1AccountA',
        balance: 0,
        balanceStatus: FetchStatus.Loading,
        utxo: [],
        feeRate: 1,
        height: 0
      }
      const ctx: any = {
        state,
        commit: (type: string, payload: any) => {
          if (type === 'status') state.balance = payload.balance
          else if (type === 'setBalanceStatus') state.balanceStatus = payload
          else if (type === 'utxo') state.utxo = payload
          else if (type === 'feeRate') state.feeRate = payload
          else if (type === 'height') state.height = payload
          else if (type === 'reset') {
            state.balance = 0
            state.utxo = []
            state.feeRate = 1
            state.height = 0
          }
        },
        dispatch: (type: string) => {
          if (type === 'updateHeight') return (btcActions as any).updateHeight(ctx)
        }
      }

      // Initialize internal api reference via afterLogin, then start A's updateStatus
      ;(btcActions as any).afterLogin.handler(
        { ...ctx, dispatch: vi.fn(), commit: vi.fn() },
        alice.passphrase
      )
      ;(btcActions as any).updateStatus(ctx)

      // Reset session and switch to account B with balance 3
      startNewSession()
      state.address = '1AccountB'
      state.balance = 3
      state.utxo = [{ txid: 'utxo-b', amount: 300_000_000 }]
      state.feeRate = 12
      state.height = 900_000

      // Now release account A's delayed responses
      resolveBalanceA(44)
      resolveUtxoA([{ txid: 'utxo-a', amount: 4_400_000_000 }])
      resolveFeeA({ '2': 99 })
      resolveHeightA(123_456)
      await new Promise((r) => setTimeout(r, 10))

      expect(state.balance).toBe(3)
      expect(state.utxo).toEqual([{ txid: 'utxo-b', amount: 300_000_000 }])
      expect(state.feeRate).toBe(12)
      expect(state.height).toBe(900_000)
    })

    it('discards stale DASH, BTC, and DOGE history pages and bottom flags after account switch (#11)', async () => {
      // 1. DASH
      let resolveDashA!: (v: any) => void
      dashApiGetTransactionsMock.mockImplementationOnce(
        () => new Promise((resolve) => (resolveDashA = resolve))
      )
      const dashState: any = {
        address: 'XAccountA',
        transactions: {},
        bottomReached: false,
        areRecentLoading: false,
        areOlderLoading: false
      }
      const dashCtx: any = {
        state: dashState,
        commit: (type: string, payload: any) => {
          if (type === 'transactions') {
            payload.forEach((tx: any) => (dashState.transactions[tx.hash] = tx))
          } else if (type === 'bottom') dashState.bottomReached = payload
          else if (type === 'areRecentLoading') dashState.areRecentLoading = payload
          else if (type === 'areOlderLoading') dashState.areOlderLoading = payload
        },
        dispatch: vi.fn()
      }
      ;(dashActions as any).afterLogin.handler(dashCtx, alice.passphrase)
      const dashPromise = (dashActions as any).getNewTransactions(dashCtx)

      // 2. BTC
      let resolveBtcA!: (v: any) => void
      btcIndexerMock.walkHistory.mockImplementationOnce((walk: any) =>
        walk({
          node: 'https://btc-indexer.example',
          generation: 1,
          getTransactions: () => new Promise((resolve) => (resolveBtcA = resolve))
        })
      )
      const btcState: any = {
        address: '1AccountA',
        transactions: {},
        bottomReached: false,
        oldTxState: null,
        areOlderLoading: false
      }
      const btcCtx: any = {
        state: btcState,
        commit: (type: string, payload: any) => {
          if (type === 'transactions') {
            payload.forEach((tx: any) => (btcState.transactions[tx.hash] = tx))
          } else if (type === 'bottom') btcState.bottomReached = payload
          else if (type === 'oldTxState') btcState.oldTxState = payload
          else if (type === 'areOlderLoading') btcState.areOlderLoading = payload
        },
        dispatch: vi.fn()
      }
      ;(btcActions as any).afterLogin.handler(btcCtx, alice.passphrase)
      const btcPromise = (btcActions as any).getOldTransactions(btcCtx)

      // 3. DOGE
      let resolveDogeA!: (v: any) => void
      dogeIndexerMock.walkHistory.mockImplementationOnce((walk: any) =>
        walk({
          node: 'https://doge-indexer.example',
          generation: 1,
          get: () => new Promise((resolve) => (resolveDogeA = resolve))
        })
      )
      const dogeState: any = {
        address: 'DAccountA',
        transactions: {},
        bottomReached: false,
        oldTxState: null,
        areOlderLoading: false
      }
      const dogeCtx: any = {
        state: dogeState,
        commit: (type: string, payload: any) => {
          if (type === 'transactions') {
            payload.forEach((tx: any) => (dogeState.transactions[tx.hash] = tx))
          } else if (type === 'bottom') dogeState.bottomReached = payload
          else if (type === 'oldTxState') dogeState.oldTxState = payload
          else if (type === 'areOlderLoading') dogeState.areOlderLoading = payload
        },
        dispatch: vi.fn()
      }
      ;(dogeActions as any).afterLogin.handler(dogeCtx, alice.passphrase)
      const dogePromise = (dogeActions as any).getOldTransactions(dogeCtx)

      // Switch session to account B before A's pages resolve
      startNewSession()
      dashState.transactions = {}
      dashState.bottomReached = false
      btcState.transactions = {}
      btcState.bottomReached = false
      dogeState.transactions = {}
      dogeState.bottomReached = false

      resolveDashA({ items: [{ hash: 'dash-tx-a' }], hasMore: false })
      resolveBtcA([{ hash: 'btc-tx-a' }])
      resolveDogeA({ items: [], totalItems: 0 })

      await Promise.all([dashPromise, btcPromise, dogePromise])

      expect(dashState.transactions).toEqual({})
      expect(dashState.bottomReached).toBe(false)
      expect(btcState.transactions).toEqual({})
      expect(btcState.bottomReached).toBe(false)
      expect(dogeState.transactions).toEqual({})
      expect(dogeState.bottomReached).toBe(false)
    })
  })

  describe('Partial IPFS attachment retry identity (#12)', () => {
    it('retains a changed first CID and retries only the unfinished second file without calling uploadFile(undefined)', async () => {
      admApi.unlock(alice.passphrase)
      rootStoreMock.state.address = alice.address
      rootStoreMock.state.publicKeys[alice.address] = alice.publicKeyHex
      rootStoreMock.state.publicKeys[bob.address] = bob.publicKeyHex

      const file1 = {
        cid: 'orig-cid-1',
        encoded: { nonce: 'n1', binary: new Uint8Array([1, 2]) },
        file: {
          cid: 'orig-cid-1',
          isImage: false,
          name: 'a.bin',
          size: 2,
          type: 'application/octet-stream'
        }
      }
      const file2 = {
        cid: 'orig-cid-2',
        encoded: { nonce: 'n2', binary: new Uint8Array([3, 4]) },
        file: {
          cid: 'orig-cid-2',
          isImage: false,
          name: 'b.bin',
          size: 2,
          type: 'application/octet-stream'
        }
      }

      // First attempt: file1 returns a DIFFERENT CID, file2 fails with IPFS offline
      uploadFileMock
        .mockResolvedValueOnce({ cids: ['returned-cid-1'] })
        .mockRejectedValueOnce(new AllNodesOfflineError('ipfs'))

      const store = createTestChatStore(alice.address, {
        nodes: {
          namespaced: true,
          getters: { adm: () => [{ status: 'online' }] }
        },
        attachment: {
          namespaced: true,
          state: () => ({ uploadProgress: {} as Record<string, number> }),
          getters: {
            getUploadProgress: (s: any) => (cid: string) => s.uploadProgress[cid] ?? 0
          },
          mutations: {
            setUploadProgress: (s: any, { cid, progress }: any) => {
              s.uploadProgress[cid] = progress
            },
            resetUploadProgress: (s: any, { cid }: any) => {
              delete s.uploadProgress[cid]
            }
          }
        }
      })

      await expect(
        store.dispatch('chat/sendAttachment', {
          files: [file1, file2],
          message: 'two files',
          recipientId: bob.address
        })
      ).rejects.toThrow()

      const pendingIds = Object.keys(store.state.chat.pendingMessages)
      expect(pendingIds).toHaveLength(1)
      const pendingId = pendingIds[0]
      const pending = store.state.chat.pendingMessages[pendingId]
      expect(pending.cids).toEqual([['returned-cid-1'], ['orig-cid-2', undefined]])
      expect(pending.uploadedCids).toEqual([['returned-cid-1'], null])

      // IPFS recovers: retry must upload ONLY file2 and retain returned-cid-1 for file1
      uploadFileMock.mockReset()
      uploadFileMock.mockImplementationOnce(async (file: any) => {
        expect(file).toBeDefined()
        expect(file.cid).toBe('orig-cid-2')
        return { cids: ['returned-cid-2'] }
      })
      admMocks.sendChatTransaction.mockResolvedValueOnce({
        success: true,
        transactionId: 'registered-tx-id'
      })

      await store.dispatch('chat/resendAttachment', {
        recipientId: bob.address,
        messageId: pendingId,
        files: pending.files,
        cids: pending.cids,
        uploadedCids: pending.uploadedCids
      })

      expect(uploadFileMock).toHaveBeenCalledTimes(1)
      const delivered = store.getters['chat/messages'](bob.address)[0]
      expect(delivered.status).toBe(TransactionStatus.REGISTERED)
      expect(delivered.asset.files.map((f: any) => f.id)).toEqual([
        'returned-cid-1',
        'returned-cid-2'
      ])
    })
  })

  describe('IPFS transfer budget, history walk cancellation & corroboration budget (#13, #14, #15)', () => {
    it('allows a progressing IPFS upload to finish at 70s and aborts a stalled upload on inactivity (#13)', async () => {
      vi.useFakeTimers()

      const client = new IpfsClient([])
      const fakeNode: any = {
        url: 'https://ipfs-slow.example',
        online: true,
        active: true,
        outOfSync: false,
        hasSupportedProtocol: true,
        hasMinNodeVersion: () => true,
        startHealthcheck: vi.fn().mockResolvedValue(undefined),
        request: vi.fn()
      }
      client.nodes = [fakeNode]
      client.resolve()

      // 1. Progress at 40s, completes at 70s -> succeeds
      fakeNode.request.mockImplementationOnce((cfg: any) => {
        return new Promise((resolve) => {
          setTimeout(() => {
            cfg.onUploadProgress?.({ loaded: 50, total: 100 })
          }, 40_000)
          setTimeout(() => {
            resolve({ cids: ['bafy-finished'] })
          }, 70_000)
        })
      })

      const uploadPromise = client.upload(new FormData())
      await vi.advanceTimersByTimeAsync(40_000)
      await vi.advanceTimersByTimeAsync(30_000)
      await expect(uploadPromise).resolves.toEqual({ cids: ['bafy-finished'] })

      // 2. Stalled upload with no progress -> aborts underlying signal at 45s and throws AllNodesOfflineError
      let capturedSignal: AbortSignal | undefined
      fakeNode.request.mockImplementationOnce((cfg: any) => {
        capturedSignal = cfg.signal
        return new Promise(() => {})
      })

      const stalledPromise = client.upload(new FormData())
      const stalledHandled = stalledPromise.catch((err) => err)
      await vi.advanceTimersByTimeAsync(45_001)
      const stalledError = await stalledHandled

      expect(stalledError).toBeInstanceOf(AllNodesOfflineError)
      expect(capturedSignal?.aborted).toBe(true)
    })

    it('stops an expired ETH history walk from mutating Vuex after a newer walk succeeds in the same session (#14)', async () => {
      vi.useFakeTimers()

      const realClient = new EthIndexerClient([])
      let resolveOldPage!: (v: any) => void
      let firstCall = true

      const indexerNode: any = {
        url: 'https://eth-indexer.example',
        online: true,
        active: true,
        outOfSync: false,
        hasSupportedProtocol: true,
        hasMinNodeVersion: () => true,
        startHealthcheck: vi.fn().mockResolvedValue(undefined),
        request: vi.fn((_endpoint: any, params: any) => {
          if (firstCall) {
            firstCall = false
            return new Promise((resolve) => {
              resolveOldPage = resolve
            })
          }
          // Replacement walk returns a single tx at timestamp 600
          const isTo = String(params?.and || '').includes('txto.eq.')
          return Promise.resolve(
            isTo
              ? [
                  {
                    txhash: '0xnew600',
                    txfrom: '0x1111111111111111111111111111111111111111',
                    txto: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                    value: '1000000000000000000',
                    time: 600,
                    block: 600,
                    gas: 21000,
                    gasprice: 1
                  }
                ]
              : []
          )
        })
      }
      realClient.nodes = [indexerNode]
      realClient.resolve()

      ethIndexerMock.walkHistory.mockImplementation((walk: any) => realClient.walkHistory(walk))
      ethIndexerMock.resetHistorySession.mockImplementation(() => realClient.resetHistorySession())
      ethIndexerMock.getHistoryNodeUrl.mockImplementation(
        () => realClient.getHistoryNodeUrl() ?? ''
      )
      ethIndexerMock.getHistorySessionGeneration.mockImplementation(() =>
        realClient.getHistorySessionGeneration()
      )

      const state: any = {
        address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        crypto: 'ETH',
        decimals: 18,
        transactions: {},
        transactionsCount: 0,
        minHeight: Infinity,
        maxHeight: -1,
        bottomReached: false,
        areRecentLoading: false,
        areOlderLoading: false,
        historySession: null,
        timestampGroupCursor: null
      }
      const ctx: any = {
        state,
        commit: (name: string, payload: any) => {
          if (name === 'transactions') {
            payload.forEach((tx: any) => (state.transactions[tx.hash] = tx))
          } else if (name === 'setMinHeight') state.minHeight = payload
          else if (name === 'setMaxHeight') state.maxHeight = payload
          else if (name === 'bottom') state.bottomReached = payload
          else if (name === 'areRecentLoading') state.areRecentLoading = payload
          else if (name === 'areOlderLoading') state.areOlderLoading = payload
          else if (name === 'setHistorySession') state.historySession = payload
          else if (name === 'resetHistoryPagination') {
            state.minHeight = Infinity
            state.maxHeight = -1
            state.bottomReached = false
            state.timestampGroupCursor = null
          }
        }
      }

      // 1. Start old walk and let the 45s overall deadline expire
      const oldWalkHandled = ethActions.getNewTransactions(ctx).catch((err: any) => err)
      await vi.advanceTimersByTimeAsync(45_001)
      expect(await oldWalkHandled).toBeInstanceOf(AllNodesOfflineError)

      // 2. Reset indexer session and run a successful walk in the SAME account session
      realClient.resetHistorySession()
      await ethActions.getNewTransactions(ctx)
      expect(state.minHeight).toBe(600)
      expect(Object.keys(state.transactions)).toEqual(['0xnew600'])

      // 3. Delayed old response arrives with timestamp 500 -> MUST be discarded!
      resolveOldPage([
        {
          txhash: '0xold500',
          txfrom: '0x1111111111111111111111111111111111111111',
          txto: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          value: '1000000000000000000',
          time: 500,
          block: 500,
          gas: 21000,
          gasprice: 1
        }
      ])
      await vi.advanceTimersByTimeAsync(10)

      expect(state.transactions['0xold500']).toBeUndefined()
      expect(state.minHeight).toBe(600)
    })

    it('bounds slow sequential peer checks in getTransactionWithCorroboration so chat delivery is not blocked for 80s (#15)', async () => {
      vi.useFakeTimers()

      const admClient = new AdmClient([])
      const abortedSignals: AbortSignal[] = []
      const makeSlowPeer = (url: string): any => ({
        url,
        online: true,
        active: true,
        outOfSync: false,
        hasSupportedProtocol: true,
        hasMinNodeVersion: () => true,
        ping: 10,
        startHealthcheck: vi.fn().mockResolvedValue(undefined),
        request: vi.fn((cfg: any) => {
          if (cfg?.signal) abortedSignals.push(cfg.signal)
          return new Promise((resolve) => {
            setTimeout(() => {
              resolve({
                success: true,
                transaction: { id: 'tx-1', confirmations: 0, height: 0 }
              })
            }, 20_000)
          })
        })
      })

      admClient.nodes = [
        makeSlowPeer('https://peer1.example'),
        makeSlowPeer('https://peer2.example'),
        makeSlowPeer('https://peer3.example'),
        makeSlowPeer('https://peer4.example')
      ]
      admClient.resolve()

      const start = Date.now()
      const promise = admClient.getTransactionWithCorroboration('tx-1', () => true, {
        timeoutMs: 4_000,
        returnOnTimeout: true
      })

      await vi.advanceTimersByTimeAsync(4_001)
      const result = await promise
      const elapsed = Date.now() - start

      expect(elapsed).toBeLessThan(5_000)
      expect(result).toEqual({ transaction: null, isInclusionCorroborated: false })
      expect(abortedSignals.length).toBeGreaterThanOrEqual(1)
      expect(abortedSignals[0].aborted).toBe(true)
    })
  })

  describe('Dogecoin payment URI scheme in parseURI and SendFundsForm (#17)', () => {
    it('accepts dogecoin: links on both scan and paste in SendFundsForm', () => {
      const dogeAddr = 'D8vFz4p1L37jdg47HXKtSujChhP9f3doTK'
      const uri = `dogecoin:${dogeAddr}?amount=5`

      expect(parseURI(uri)).toEqual({
        address: dogeAddr,
        crypto: Cryptos.DOGE,
        params: { amount: '5' },
        protocol: 'dogecoin'
      })

      const emittedErrors: string[] = []
      const dogeVm: any = {
        currency: Cryptos.DOGE,
        cryptoAddress: '',
        amountString: '',
        exponent: 8,
        maxToTransfer: 100,
        $t: (key: string) => key,
        $emit: (event: string, payload: string) => {
          if (event === 'error') emittedErrors.push(payload)
        }
      }

      // 1. Scan QR code with dogecoin: URI
      ;(SendFundsForm as any).methods.onScanQrcode.call(dogeVm, uri)
      expect(dogeVm.cryptoAddress).toBe(dogeAddr)
      expect(String(dogeVm.amountString)).toBe('5')
      expect(emittedErrors).toHaveLength(0)

      // 2. Paste dogecoin: URI into address input
      dogeVm.cryptoAddress = ''
      const preventDefault = vi.fn()
      ;(SendFundsForm as any).methods.onPasteURIAddress.call(dogeVm, {
        clipboardData: { getData: () => uri },
        preventDefault
      })
      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(dogeVm.cryptoAddress).toBe(dogeAddr)
      expect(emittedErrors).toHaveLength(0)
    })
  })
})
