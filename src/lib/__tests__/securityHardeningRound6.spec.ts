import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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

const ethRpcMock = vi.hoisted(() => ({
  useClient: vi.fn(),
  getClient: vi.fn(),
  assertAnyNodeOnline: vi.fn(() => Promise.resolve())
}))

const ethIndexerMock = vi.hoisted(() => ({
  walkHistory: vi.fn(),
  resetHistorySession: vi.fn(),
  getHistoryNodeUrl: vi.fn(() => 'https://eth-indexer.example'),
  getHistorySessionGeneration: vi.fn(() => 1)
}))

const uploadFileMock = vi.hoisted(() => vi.fn())
const erc20BalanceOfMock = vi.hoisted(() => vi.fn())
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
vi.mock('web3-eth-contract', () => ({
  default: vi.fn().mockImplementation(function () {
    return {
      setProvider: vi.fn(),
      methods: {
        balanceOf: (...args: any[]) => ({
          call: () => erc20BalanceOfMock(...args)
        })
      }
    }
  })
}))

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
import { Cryptos, CryptosInfo, Transactions, TransactionStatus } from '@/lib/constants'
import { AllNodesOfflineError } from '@/lib/nodes/utils/errors'
import { normalizeMessage } from '@/lib/chat/helpers/normalizeMessage'
import { Client } from '@/lib/nodes/abstract.client'
import { Node } from '@/lib/nodes/abstract.node'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { PendingTxStore } from '@/lib/pending-transactions/storage'
import { retryDelayFactory, retryFactory } from '@/hooks/queries/transaction/utils'
import { parseURI } from '@/lib/uri'
import admActions from '@/store/modules/adm/adm-actions'
import admMutations from '@/store/modules/adm/adm-mutations'
import admInitialState from '@/store/modules/adm/adm-state'
import chatModule from '@/store/modules/chat'
import partnerActions from '@/store/modules/partners/partner-actions'
import partnerMutations from '@/store/modules/partners/partner-mutations'
import partnerInitialState from '@/store/modules/partners/partners-state'
import erc20Actions from '@/store/modules/erc20/erc20-actions'
import ethActions from '@/store/modules/eth/actions'
import socketsPlugin from '@/store/plugins/socketsPlugin'
import {
  flushCryptoAddresses,
  resetKVSAddresses,
  storeCryptoAddress,
  validateStoredCryptoAddresses
} from '@/lib/store-crypto-address'
import QuotedMessage from '@/components/AChat/QuotedMessage.vue'
import SendFundsForm from '@/components/SendFundsForm.vue'
import ChatsStore from '@/lib/idb/stores/Chats'
import ModulesStore from '@/lib/idb/stores/Modules'
import SecurityStore from '@/lib/idb/stores/Security'
import { encrypt } from '@/lib/idb/crypto'
import { readPersistedState } from '@/lib/idb/state'

const MNEMONIC_A =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const MNEMONIC_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
const MNEMONIC_C = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above'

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

function signTx(
  tx: Record<string, any>,
  keypair: { publicKey: Buffer; privateKey: Buffer }
): Record<string, any> {
  const copy: Record<string, any> = { ...tx }
  delete copy.signature
  delete copy.id
  copy.signature = adamant.transactionSign(copy, keypair)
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
  amount = 0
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
            type: 1
          }
        }
      },
      sender.keypair
    ),
    recipientPublicKey: recipient.publicKeyHex,
    height,
    blockId: `block-${height}`,
    confirmations: 3
  }
}

function createTestChatStore(address: string, extraModules: Record<string, any> = {}) {
  return createStore<any>({
    state: { address, isOnline: true, options: { useSocketConnection: true } },
    modules: {
      chat: chatModule as any,
      botCommands: { namespaced: true, actions: { reInitCommands() {} } },
      ...extraModules
    }
  })
}

describe('PR #1064 Round 6 security and reliability regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    startNewSession()
    admApi.lock()
    resetKVSAddresses()
    PendingTxStore.clear()
    rootStoreMock.state.address = ''
    rootStoreMock.state.publicKeys = {}
    rootStoreMock.state.adm.addressesValidated = false
    rootStoreMock.state.adm.validatedCryptos = {}
    rootStoreMock.state.eth.address = ''
    rootStoreMock.state.btc.address = ''
    rootStoreMock.state.doge.address = ''
    rootStoreMock.state.dash.address = ''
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

  describe('ADM pagination & watermark cursor hardening (#1, #2, #3, #5, #6)', () => {
    it('ignores a malicious unverifiable row with height 1 so minHeight and bottomReached are not poisoned', async () => {
      admApi.unlock(bob.passphrase)
      const validNewest = makeSignedSend(alice, bob, 100_000_000, 10_001, 500)
      const validOlder = makeSignedSend(alice, bob, 100_000_000, 10_000, 480)
      const maliciousFake = {
        ...makeSignedSend(alice, bob, 100_000_000, 9_999, 1),
        signature: '00'.repeat(64)
      }
      const middlePayments = Array.from({ length: 22 }, (_, i) =>
        makeSignedSend(alice, bob, 100_000_000, 9_998 - i, 490)
      )
      const oldest = makeSignedSend(alice, bob, 100_000_000, 9_900, 450)
      const serverList = [validNewest, validOlder, maliciousFake, ...middlePayments, oldest]

      admMocks.get.mockImplementation((_url: string, { offset = 0, limit = 25 }: any) =>
        Promise.resolve({ success: true, transactions: serverList.slice(offset, offset + limit) })
      )

      const state: any = { ...admInitialState(), address: bob.address }
      const context = {
        state,
        commit: (name: string, payload: any) => (admMutations as any)[name](state, payload)
      }

      await admActions.getNewTransactions(context)

      expect(state.minHeight).toBe(480)
      expect(state.bottomReached).toBe(false)

      // Next getOldTransactions must page by offset rather than trusting unsigned `toHeight`
      await admActions.getOldTransactions(context)

      expect(admMocks.get.mock.calls[1][1]).not.toHaveProperty('and:toHeight')
      expect(admMocks.get.mock.calls[1][1].offset).toBeGreaterThan(0)
      expect(state.transactions[oldest.id]).toBeDefined()
      expect(state.minHeight).toBe(450)
      expect(state.oldOffset).toBe(26)
    })

    it('paginates older ADM history by offset when an entire page fails verification without collapsing minHeight', async () => {
      admApi.unlock(bob.passphrase)
      const maliciousPage = Array.from({ length: 25 }, (_, i) => ({
        ...makeSignedSend(alice, bob, 100_000_000, 9_900 - i, 1),
        signature: '00'.repeat(64)
      }))
      const realOlder = makeSignedSend(alice, bob, 100_000_000, 9_800, 400)
      const serverList = [...maliciousPage, realOlder]

      admMocks.get.mockImplementation((_url: string, { offset = 0, limit = 25 }: any) =>
        Promise.resolve({ success: true, transactions: serverList.slice(offset, offset + limit) })
      )

      const state: any = { ...admInitialState(), address: bob.address }
      const context = {
        state,
        commit: (name: string, payload: any) => (admMutations as any)[name](state, payload)
      }

      await admActions.getOldTransactions(context)
      expect(state.minHeight).toBe(Infinity)
      expect(state.oldOffset).toBe(25)
      expect(state.bottomReached).toBe(false)

      await admActions.getOldTransactions(context)
      expect(state.transactions[realOlder.id]).toBeDefined()
      expect(state.minHeight).toBe(400)
      expect(state.oldOffset).toBe(26)
    })

    it('requests intervening ADM transfers on refresh even if a node inflated height to syncedHeight + 1000', async () => {
      admApi.unlock(bob.passphrase)
      admMocks.getSyncedHeight.mockReturnValue(10_000)

      const inflatedTx = makeSignedSend(alice, bob, 100_000_000, 10_000, 11_000)
      const interveningTx = makeSignedSend(alice, bob, 200_000_000, 10_005, 10_005)

      admMocks.get
        .mockResolvedValueOnce({ success: true, transactions: [inflatedTx] })
        .mockResolvedValueOnce({ success: true, transactions: [interveningTx, inflatedTx] })

      const state: any = { ...admInitialState(), address: bob.address }
      const context = {
        state,
        commit: (name: string, payload: any) => (admMutations as any)[name](state, payload)
      }

      await admActions.getNewTransactions(context)
      await admActions.getNewTransactions(context)

      // Refresh must use descending offset pagination rather than skipping with fromHeight = 11001
      expect(admMocks.get.mock.calls[1][1]).not.toHaveProperty('and:fromHeight')
      expect(admMocks.get.mock.calls[1][1]).toMatchObject({ orderBy: 'timestamp:desc' })
      expect(state.transactions[interveningTx.id]).toBeDefined()
    })

    it('refuses to advance the chat polling height from a single node inflated height without corroboration', async () => {
      admApi.unlock(bob.passphrase)
      admMocks.getSyncedHeight.mockReturnValue(10_000)

      const inflatedMsg = makeSignedChat(alice, bob, 'hello', 10_000, 11_000)
      const interveningMsg = makeSignedChat(alice, bob, 'intervening', 10_005, 10_005)

      admMocks.get
        .mockResolvedValueOnce({
          count: 1,
          transactions: [inflatedMsg],
          nodeTimestamp: 10_000
        })
        .mockResolvedValueOnce({
          count: 2,
          transactions: [interveningMsg, inflatedMsg],
          nodeTimestamp: 10_010
        })
      // Peers do not corroborate the inflated height 11_000
      admMocks.getTransactionWithCorroboration.mockResolvedValueOnce({
        transaction: inflatedMsg,
        isInclusionCorroborated: false
      })

      const store = createTestChatStore(bob.address)
      store.commit('chat/setFulfilled', true)

      await store.dispatch('chat/getNewMessages')
      expect(store.state.chat.lastMessageHeight).toBe(0)

      // Next poll still fetches without jumping fromHeight to 11_000 and receives interveningMsg
      await store.dispatch('chat/getNewMessages')
      expect(admMocks.get.mock.calls[1][1]).not.toHaveProperty('fromHeight')
      expect(store.getters['chat/messages'](alice.address).map((m: any) => m.id)).toContain(
        interveningMsg.id
      )
    })

    it('does not advance chat poll fromHeight from inflated unsigned /api/chatrooms preview height', async () => {
      admApi.unlock(bob.passphrase)
      admMocks.getSyncedHeight.mockReturnValue(10_000)

      const unsignedPreview = {
        ...makeSignedChat(alice, bob, 'preview', 10_000, 11_000),
        signature: undefined
      }
      const realSigned = makeSignedChat(alice, bob, 'real msg', 10_005, 10_005)

      admMocks.get
        .mockResolvedValueOnce({
          count: 1,
          chats: [{ lastTransaction: unsignedPreview }]
        })
        .mockResolvedValueOnce({
          count: 1,
          transactions: [realSigned],
          nodeTimestamp: 10_010
        })
      admMocks.getTransactionWithCorroboration.mockResolvedValueOnce({
        transaction: realSigned,
        isInclusionCorroborated: true
      })

      const store = createTestChatStore(bob.address)

      await store.dispatch('chat/loadChats')
      expect(store.state.chat.lastMessageHeight).toBe(0)

      await store.dispatch('chat/getNewMessages')
      expect(admMocks.get.mock.calls[1][0]).toBe('/api/chats/get')
      expect(admMocks.get.mock.calls[1][1]).not.toHaveProperty('fromHeight')
      expect(store.state.chat.lastMessageHeight).toBe(10_005)
    })
  })

  describe('Unsigned /api/chatrooms previews (#4)', () => {
    it('never renders unsigned type 0 or amount-bearing type 8 previews as ADM payments and drops unconfirmed previews after signed history arrives', async () => {
      admApi.unlock(bob.passphrase)

      const fakeType0Preview = {
        id: '999999999999',
        type: Transactions.SEND,
        senderId: alice.address,
        senderPublicKey: alice.publicKeyHex,
        recipientId: bob.address,
        amount: 500_000_000_000,
        timestamp: 20_000,
        height: 9_500,
        confirmations: 5
      }
      const fakeType8Preview = {
        ...makeSignedChat(alice, bob, 'spoofed payment note', 20_001, 9_501, 250_000_000_000),
        id: '888888888888',
        signature: undefined
      }

      // 1. Normalization strips unverified payment type and amount
      const normType0 = normalizeMessage({ ...fakeType0Preview, isSignatureVerified: false } as any)
      expect(normType0.type).toBe('message')
      expect(normType0.amount).toBe(0)
      expect((normType0 as any).isSignatureVerified).toBe(false)

      const normType8 = normalizeMessage({
        ...fakeType8Preview,
        message: 'spoofed payment note',
        isSignatureVerified: false
      } as any)
      expect(normType8.type).toBe('message')
      expect(normType8.amount).toBe(0)
      expect(normType8.message).toBe('spoofed payment note')
      expect((normType8 as any).isSignatureVerified).toBe(false)

      // 2. Load unsigned previews via loadChats, then signed room history drops fabricated IDs
      const realRoomMsg = makeSignedChat(alice, bob, 'genuine message', 19_000, 9_000)

      admMocks.get
        .mockResolvedValueOnce({
          count: 1,
          chats: [{ lastTransaction: fakeType0Preview }]
        })
        .mockResolvedValueOnce({
          participants: [],
          messages: [realRoomMsg]
        })
        .mockResolvedValueOnce({
          participants: [],
          messages: []
        })

      const store = createTestChatStore(bob.address)

      await store.dispatch('chat/loadChats')
      expect(store.getters['chat/messages'](alice.address)[0].type).toBe('message')
      expect(store.getters['chat/messages'](alice.address)[0].amount).toBe(0)

      await store.dispatch('chat/getChatRoomMessages', { contactId: alice.address })
      expect(store.getters['chat/messages'](alice.address).map((m: any) => m.id)).toEqual([
        realRoomMsg.id
      ])
    })

    it('preserves unsigned previews for unrelated rooms and prunes only rooms that receive signed records', async () => {
      admApi.unlock(bob.passphrase)

      const charlieTransferPreview = {
        id: '777777777777',
        type: Transactions.SEND,
        senderId: charlie.address,
        senderPublicKey: charlie.publicKeyHex,
        recipientId: bob.address,
        amount: 999_000_000,
        timestamp: 20_005,
        height: 9_600
      }
      const aliceUnverifiedPreview = {
        id: '666666666666',
        type: Transactions.SEND,
        senderId: alice.address,
        senderPublicKey: alice.publicKeyHex,
        recipientId: bob.address,
        amount: 555_000_000,
        timestamp: 20_001,
        height: 9_501
      }
      const realSigned = makeSignedChat(alice, bob, 'real', 20_000, 9_500)

      admMocks.get
        .mockResolvedValueOnce({
          count: 2,
          chats: [
            { lastTransaction: charlieTransferPreview },
            { lastTransaction: aliceUnverifiedPreview }
          ]
        })
        .mockResolvedValueOnce({
          count: 1,
          transactions: [realSigned],
          nodeTimestamp: 20_010
        })
      admMocks.getTransactionWithCorroboration.mockResolvedValueOnce({
        transaction: realSigned,
        isInclusionCorroborated: true
      })

      const store = createTestChatStore(bob.address)

      await store.dispatch('chat/loadChats')
      expect(store.getters['chat/messages'](charlie.address)).toHaveLength(1)
      expect(store.getters['chat/messages'](alice.address)).toHaveLength(1)

      await store.dispatch('chat/getNewMessages')
      // Charlie was absent from this /api/chats/get page, so Charlie's chat stays intact
      // with unverified payment amount stripped and neutral preview text.
      const charlieMessages = store.getters['chat/messages'](charlie.address)
      expect(charlieMessages).toHaveLength(1)
      expect(charlieMessages[0]).toMatchObject({
        id: charlieTransferPreview.id,
        type: 'message',
        amount: 0,
        message: 'chats.adm_transfer_preview',
        i18n: true,
        isSignatureVerified: false
      })
      // Alice received a signed record, so Alice's stale unsigned preview is pruned.
      expect(store.getters['chat/messages'](alice.address).map((m: any) => m.id)).toEqual([
        realSigned.id
      ])
    })
  })

  describe('QuotedMessage & decodeTransaction participant checks (#8, #9)', () => {
    it('renders a quoted signed type-0 ADM transfer and rejects third-party transfers', async () => {
      admApi.unlock(bob.passphrase)
      const validTransfer = makeSignedSend(alice, bob, 250_000_000, 30_000, 8_000)
      const thirdPartyTransfer = makeSignedSend(alice, charlie, 500_000_000, 30_001, 8_001)

      // Direct decodeTransaction must reject non-participant transfers too
      expect(() => admApi.decodeTransaction(thirdPartyTransfer as any, bob.address)).toThrow(
        'does not belong to account'
      )

      const store = createStore<any>({
        state: { address: bob.address, options: { formatMessages: false } },
        modules: {
          chat: {
            namespaced: true,
            getters: {
              messageById: () => () => undefined,
              partnerMessageById: () => () => undefined
            }
          }
        }
      })

      admMocks.getTransactionWithCorroboration.mockResolvedValueOnce({
        transaction: validTransfer,
        isInclusionCorroborated: true
      })

      const validWrapper = mount(QuotedMessage, {
        props: { messageId: validTransfer.id, partnerId: alice.address },
        global: {
          plugins: [store, i18n],
          stubs: { 'v-progress-circular': true }
        }
      })
      await vi.waitFor(() => {
        expect(validWrapper.text()).toContain('2.5 ADM')
      })

      admMocks.getTransactionWithCorroboration.mockResolvedValueOnce({
        transaction: thirdPartyTransfer,
        isInclusionCorroborated: true
      })

      const invalidWrapper = mount(QuotedMessage, {
        props: { messageId: thirdPartyTransfer.id, partnerId: alice.address },
        global: {
          plugins: [store, i18n],
          stubs: { 'v-progress-circular': true }
        }
      })
      await vi.waitFor(() => {
        expect(invalidWrapper.find('.quoted-message__invalid-message').exists()).toBe(true)
      })
    })
  })

  describe('Encrypted contact_list KVS decode & write guard (#10)', () => {
    it('keeps contact writes blocked on unreadable envelope or invalid contact list array, while allowing empty or valid maps', async () => {
      admApi.unlock(alice.passphrase)

      const signKvs = (value: string, timestamp: number) =>
        signTx(
          {
            type: Transactions.STATE,
            amount: 0,
            timestamp,
            senderId: alice.address,
            senderPublicKey: alice.publicKeyHex,
            asset: { state: { key: 'contact_list', value, type: 0 } }
          },
          alice.keypair
        )

      // 1. Signed KVS tx whose encrypted envelope fails secretbox decryption (returns null internally)
      const unreadableEnvelope = JSON.stringify({
        message: 'aa'.repeat(32),
        nonce: 'bb'.repeat(24)
      })
      admMocks.get.mockResolvedValueOnce({
        success: true,
        transactions: [signKvs(unreadableEnvelope, 40_000)]
      })

      const state1: any = partnerInitialState()
      const ctx1 = {
        state: state1,
        commit: (m: string, p: any) => (partnerMutations as any)[m](state1, p)
      }
      await partnerActions.fetchContactsList(ctx1)
      expect(state1.lastUpdate).toBe(0)

      partnerActions.reset.handler(ctx1)

      // 2. Signed KVS tx encrypting an array instead of a contact map
      const encryptedArray = JSON.stringify(
        (adamant as any).encodeValue(['not', 'a', 'map'], alice.keypair.privateKey)
      )
      admMocks.get.mockResolvedValueOnce({
        success: true,
        transactions: [signKvs(encryptedArray, 40_001)]
      })
      const state2: any = partnerInitialState()
      const ctx2 = {
        state: state2,
        commit: (m: string, p: any) => (partnerMutations as any)[m](state2, p)
      }
      await partnerActions.fetchContactsList(ctx2)
      expect(state2.lastUpdate).toBe(0)

      partnerActions.reset.handler(ctx2)

      // 3. Genuinely empty KVS response is a valid success case
      admMocks.get.mockResolvedValueOnce({ success: true, transactions: [] })
      const state3: any = partnerInitialState()
      const ctx3 = {
        state: state3,
        commit: (m: string, p: any) => (partnerMutations as any)[m](state3, p)
      }
      await partnerActions.fetchContactsList(ctx3)
      expect(state3.lastUpdate).toBeGreaterThan(0)

      partnerActions.reset.handler(ctx3)

      // 4. Valid encrypted contact map succeeds and populates displayName
      const encryptedMap = JSON.stringify(
        (adamant as any).encodeValue(
          { [bob.address]: { displayName: 'Bob' } },
          alice.keypair.privateKey
        )
      )
      admMocks.get.mockResolvedValueOnce({
        success: true,
        transactions: [signKvs(encryptedMap, 40_002)]
      })
      const state4: any = partnerInitialState()
      const ctx4 = {
        state: state4,
        commit: (m: string, p: any) => (partnerMutations as any)[m](state4, p)
      }
      await partnerActions.fetchContactsList(ctx4)
      expect(state4.lastUpdate).toBeGreaterThan(0)
      expect(state4.list[bob.address]?.displayName).toBe('Bob')
    })
  })

  describe('Session guards across sockets, KVS address sync, and wallet polling/history (#11, #12, #13, #14, #15)', () => {
    it('drops a delayed socket decode after logout and same-address re-login (#11)', async () => {
      admApi.unlock(alice.passphrase)
      rootStoreMock.state.address = alice.address

      let resolvePublicKey!: (value: any) => void
      admMocks.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePublicKey = resolve
          })
      )

      const dispatched: any[] = []
      const mockStore: any = {
        state: {
          address: alice.address,
          chat: { isFulfilled: false, chats: {} },
          nodes: { useFastestAdmNode: false },
          options: { useSocketConnection: true }
        },
        getters: {
          'nodes/adm': []
        },
        watch: vi.fn(),
        subscribe: vi.fn(),
        dispatch: vi.fn((type: string, payload: any) => dispatched.push({ type, payload }))
      }

      socketsPlugin(mockStore)

      // Outgoing echo without recipientPublicKey triggers async getPublicKey(bob.address)
      const outgoingEcho = makeSignedChat(alice, bob, 'hello', 50_000, 0)
      delete outgoingEcho.recipientPublicKey

      socketHandlers.newMessage(outgoingEcho)

      // Simulate logout and immediate re-login into the SAME account address
      startNewSession()
      mockStore.state.address = alice.address

      resolvePublicKey({ success: true, publicKey: bob.publicKeyHex })
      await new Promise((r) => setTimeout(r, 10))

      expect(dispatched).toHaveLength(0)
    })

    it('ignores stale validateStoredCryptoAddresses and flushCryptoAddresses completions after logout (#12, #13)', async () => {
      admApi.unlock(alice.passphrase)
      rootStoreMock.state.address = alice.address
      rootStoreMock.state.eth.address = '0x1111111111111111111111111111111111111111'

      let resolveValidation!: (value: any) => void
      admMocks.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveValidation = resolve
          })
      )

      validateStoredCryptoAddresses()

      // Switch to account B
      startNewSession()
      admApi.unlock(bob.passphrase)
      rootStoreMock.state.address = bob.address
      rootStoreMock.state.eth.address = '0x2222222222222222222222222222222222222222'
      rootStoreMock.state.adm.validatedCryptos = {}

      resolveValidation({ success: true, transactions: [] })
      await new Promise((r) => setTimeout(r, 10))

      expect(rootStoreMock.state.adm.validatedCryptos.ETH).toBeUndefined()

      // Now test flushCryptoAddresses across logout + re-queue
      let resolvePublishRead!: (value: any) => void
      admMocks.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePublishRead = resolve
          })
      )

      storeCryptoAddress('ETH', '0x2222222222222222222222222222222222222222')
      flushCryptoAddresses()

      // Logout, reset queue, log into account C and queue ETH
      startNewSession()
      resetKVSAddresses()
      admApi.unlock(charlie.passphrase)
      storeCryptoAddress('ETH', '0x3333333333333333333333333333333333333333')

      resolvePublishRead({ success: true, transactions: [] })
      await new Promise((r) => setTimeout(r, 10))

      // Flushing now for account C must still invoke KVS lookup (queue was not deleted by old session)
      admMocks.get.mockResolvedValueOnce({ success: true, transactions: [] })
      admMocks.post.mockResolvedValueOnce({ success: true })
      flushCryptoAddresses()
      await new Promise((r) => setTimeout(r, 10))

      expect(admMocks.post).toHaveBeenCalledTimes(1)
    })

    it('discards stale ETH/ERC-20 history pages from the previous account (#14)', async () => {
      let resolveAccountANew!: (value: any) => void
      let resolveAccountAOld!: (value: any) => void

      ethIndexerMock.walkHistory
        .mockImplementationOnce((walk: any) =>
          walk({
            node: 'https://eth-indexer.example',
            generation: 1,
            getTransactionsPage: () =>
              new Promise((resolve) => {
                resolveAccountANew = resolve
              })
          })
        )
        .mockImplementationOnce((walk: any) =>
          walk({
            node: 'https://eth-indexer.example',
            generation: 1,
            getTransactionsPage: () =>
              new Promise((resolve) => {
                resolveAccountAOld = resolve
              })
          })
        )

      const makeEthContext = (address: string) => {
        const state: any = {
          address,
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
        return {
          state,
          commit: (name: string, payload: any) => {
            if (name === 'transactions') {
              payload.forEach((tx: any) => {
                state.transactions[tx.hash] = tx
              })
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
            } else if (name === 'setTimestampGroupCursor') {
              state.timestampGroupCursor = payload
            }
          }
        }
      }

      const ctx = makeEthContext('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      const newTxPromise = ethActions.getNewTransactions(ctx)
      const oldTxPromise = ethActions.getOldTransactions(ctx)

      // Reset session and switch to account B before account A's pages resolve
      startNewSession()
      ctx.state.address = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
      ctx.state.transactions = {}
      ctx.state.minHeight = Infinity
      ctx.state.maxHeight = -1
      ctx.state.bottomReached = false
      ctx.state.areRecentLoading = false
      ctx.state.areOlderLoading = false

      resolveAccountANew({
        items: [{ hash: '0xstale-a', time: 500, amount: 1 }],
        rawCount: 1,
        rawMinTime: 500,
        rawMaxTime: 500
      })
      resolveAccountAOld({ items: [], rawCount: 0, rawMinTime: null, rawMaxTime: null })

      await Promise.all([newTxPromise, oldTxPromise])

      expect(ctx.state.transactions).toEqual({})
      expect(ctx.state.minHeight).toBe(Infinity)
      expect(ctx.state.maxHeight).toBe(-1)
      expect(ctx.state.bottomReached).toBe(false)
    })

    it('ignores delayed ERC-20 and ETH balance responses that outlive logout (#15)', async () => {
      let resolveBalanceA!: (value: string) => void
      let resolveBalanceB!: (value: string) => void
      ethRpcMock.getClient.mockReturnValue({ provider: {} })
      erc20BalanceOfMock
        .mockImplementationOnce(() => new Promise((r) => (resolveBalanceA = r)))
        .mockImplementationOnce(() => new Promise((r) => (resolveBalanceB = r)))

      const state: any = {
        crypto: 'USDT',
        address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        contractAddress: '0xdac17f958d2ee523a2206206994597c13d831ec7',
        decimals: 6,
        balance: 0,
        balanceStatus: ''
      }
      const context: any = {
        state,
        rootGetters: { 'wallets/getVisibility': () => true },
        commit: (m: string, val: any) => {
          if (m === 'balance') state.balance = val
          if (m === 'setBalanceStatus') state.balanceStatus = val
        },
        dispatch: vi.fn()
      }

      // Account A starts updateStatus
      erc20Actions.updateStatus(context)

      // Logout and switch to account B
      erc20Actions.stopInterval.handler()
      startNewSession()
      state.address = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
      state.balance = 0

      // Account B starts and resolves with 3 USDT
      erc20Actions.updateStatus(context)
      resolveBalanceB('3000000')
      await new Promise((r) => setTimeout(r, 10))
      expect(state.balance).toBe(3)

      // Delayed account A response resolves with 44 USDT -> must be ignored
      resolveBalanceA('44000000')
      await new Promise((r) => setTimeout(r, 10))
      expect(state.balance).toBe(3)
      erc20Actions.stopInterval.handler()
    })
  })

  describe('IDB confirmation downgrade & legacy duplicate snapshot reconciliation (#16, #17)', () => {
    it('downgrades cached legacy ADM confirmations without inclusion corroboration to REGISTERED on restore (#16)', async () => {
      vi.spyOn(ModulesStore, 'getAll').mockResolvedValueOnce([])
      vi.spyOn(SecurityStore, 'getAll').mockResolvedValueOnce([])
      vi.spyOn(ChatsStore, 'getAll').mockResolvedValueOnce([
        {
          name: alice.address,
          value: {
            messages: [
              {
                id: 'legacy-type0',
                type: Cryptos.ADM,
                amount: 100_000_000,
                status: TransactionStatus.CONFIRMED,
                senderId: alice.address,
                recipientId: bob.address
              },
              {
                id: 'legacy-type8',
                type: Cryptos.ADM,
                amount: 50_000_000,
                message: 'with comment',
                status: TransactionStatus.CONFIRMED,
                senderId: alice.address,
                recipientId: bob.address
              },
              {
                id: 'corroborated-adm',
                type: Cryptos.ADM,
                amount: 200_000_000,
                status: TransactionStatus.CONFIRMED,
                isInclusionCorroborated: true,
                senderId: alice.address,
                recipientId: bob.address
              },
              {
                id: 'plain-text',
                type: 'message',
                amount: 0,
                message: 'hi',
                status: TransactionStatus.CONFIRMED,
                senderId: alice.address,
                recipientId: bob.address
              }
            ]
          }
        }
      ])

      const restored: any = await readPersistedState('test-password-hash')
      const messages = restored.chat.chats[alice.address].messages

      expect(messages.find((m: any) => m.id === 'legacy-type0').status).toBe(
        TransactionStatus.REGISTERED
      )
      expect(messages.find((m: any) => m.id === 'legacy-type8').status).toBe(
        TransactionStatus.REGISTERED
      )
      expect(messages.find((m: any) => m.id === 'corroborated-adm').status).toBe(
        TransactionStatus.CONFIRMED
      )
      expect(messages.find((m: any) => m.id === 'plain-text').status).toBe(
        TransactionStatus.CONFIRMED
      )
    })

    it('reconciles legacy-only duplicate chat snapshots in both key orders and invalidates cursor when snapshots disagree (#17)', async () => {
      const passwordHash = 'a'.repeat(64)
      const early = { id: 'm1', timestamp: 1000, message: 'early' }
      const recent = { id: 'm2', timestamp: 2000, message: 'recent' }

      for (const order of ['early-first', 'recent-first'] as const) {
        const snapshotEarly = { messages: [early], offset: 1, page: 1 }
        const snapshotFull = { messages: [early, recent], offset: 2, page: 1 }

        const legacyKey1 = Buffer.from(encrypt(alice.address, passwordHash)).toString('hex')
        const legacyKey2 = Buffer.from(encrypt(alice.address, passwordHash)).toString('hex')
        const rowMap = new Map<string, any>()

        if (order === 'early-first') {
          rowMap.set(legacyKey1, {
            name: legacyKey1,
            value: encrypt(snapshotEarly, passwordHash)
          })
          rowMap.set(legacyKey2, {
            name: legacyKey2,
            value: encrypt(snapshotFull, passwordHash)
          })
        } else {
          rowMap.set(legacyKey1, {
            name: legacyKey1,
            value: encrypt(snapshotFull, passwordHash)
          })
          rowMap.set(legacyKey2, {
            name: legacyKey2,
            value: encrypt(snapshotEarly, passwordHash)
          })
        }

        const mockDb = {
          transaction: () => ({
            objectStore: () => ({
              getAll: async () => Array.from(rowMap.values()),
              put: (record: any) => {
                rowMap.set(record.name, record)
              },
              delete: (key: string) => {
                rowMap.delete(key)
              }
            }),
            done: Promise.resolve()
          })
        }
        idbDbHolder.current = mockDb

        const firstRestore = await ChatsStore.getAll(passwordHash)
        expect(firstRestore).toHaveLength(1)
        expect(firstRestore[0].name).toBe(alice.address)
        expect(firstRestore[0].value.messages.map((m: any) => m.id)).toEqual(['m1', 'm2'])
        expect(firstRestore[0].value.offset).toBe(0)
        expect(firstRestore[0].value.page).toBe(0)
        expect(rowMap.size).toBe(1)

        // Second login returns the persisted reconciled deterministic row
        const secondRestore = await ChatsStore.getAll(passwordHash)
        expect(secondRestore[0].value.messages.map((m: any) => m.id)).toEqual(['m1', 'm2'])
      }
    })
  })

  describe('Pending transaction retry matching across multiple senders (#18)', () => {
    it('selects newPendingAttempts and newPendingInterval for sender B when sender A is also in sessionStorage', () => {
      const senderA = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      const senderB = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
      const hashA = '0x' + '1'.repeat(64)
      const hashB = '0x' + '2'.repeat(64)

      PendingTxStore.save(
        Cryptos.ETH,
        {
          id: hashA,
          hash: hashA,
          senderId: senderA,
          recipientId: '0xcccccccccccccccccccccccccccccccccccccccc',
          amount: 1,
          fee: 0.001,
          status: 'PENDING',
          direction: 'from',
          timestamp: Date.now()
        },
        senderA
      )
      PendingTxStore.save(
        Cryptos.ETH,
        {
          id: hashB,
          hash: hashB,
          senderId: senderB,
          recipientId: '0xdddddddddddddddddddddddddddddddddddddddd',
          amount: 2,
          fee: 0.001,
          status: 'PENDING',
          direction: 'from',
          timestamp: Date.now()
        },
        senderB
      )

      const ethFetchInfo = CryptosInfo.ETH.txFetchInfo!
      const retryB = retryFactory(Cryptos.ETH, hashB, () => senderB)
      const delayB = retryDelayFactory(Cryptos.ETH, hashB, () => senderB)

      expect(retryB(ethFetchInfo.oldPendingAttempts! + 1, new Error('TransactionNotFound'))).toBe(
        true
      )
      expect(retryB(ethFetchInfo.newPendingAttempts! - 1, new Error('TransactionNotFound'))).toBe(
        false
      )
      expect(delayB()).toBe(ethFetchInfo.newPendingInterval)

      // Even without senderAddress, exact hash lookup finds sender B's entry
      expect(retryDelayFactory(Cryptos.ETH, hashB)()).toBe(ethFetchInfo.newPendingInterval)
    })
  })

  describe('Overall request deadline across hanging failover nodes (#20)', () => {
    class StubNode extends Node<any> {
      constructor(url: string) {
        super({ url }, 'adm', 'node', NODE_LABELS.AdmNode)
        this.online = true
        this.active = true
        this.outOfSync = false
        this.ping = 10
        this.healthcheckAttemptCount = 1
      }
      protected buildClient() {
        return {}
      }
      protected async checkHealth() {
        return { height: 100, ping: 10 }
      }
    }

    class StubClient extends Client<StubNode> {
      constructor(urls: string[], deadlineMs: number) {
        super('adm', 'node', NODE_LABELS.AdmNode)
        this.overallRequestDeadlineMs = deadlineMs
        this.nodes = urls.map((url) => new StubNode(url))
        this.resolve()
      }
      run(fn: (node: StubNode) => Promise<string>) {
        return this.requestWithRetry(fn)
      }
      runHistory(fn: (node: StubNode, generation: number) => Promise<string>) {
        return this.requestHistoryWithRetry(fn)
      }
    }

    it('fails promptly when the overall deadline expires across hanging nodes without permanently disabling the cut-short node', async () => {
      vi.useFakeTimers()
      const client = new StubClient(
        ['https://node1.example', 'https://node2.example', 'https://node3.example'],
        500
      )
      vi.spyOn(client, 'checkHealth').mockImplementation(() => {})

      let attempts = 0
      const promise = client.run(
        () =>
          new Promise<string>(() => {
            attempts += 1
          })
      )
      const expectation = expect(promise).rejects.toBeInstanceOf(AllNodesOfflineError)

      await vi.advanceTimersByTimeAsync(500)
      await expectation

      expect(attempts).toBe(1)
      // The node cut short solely by the shared overall deadline must remain online
      expect(client.nodes.every((node) => node.online)).toBe(true)

      const historyPromise = client.runHistory(() => new Promise<string>(() => {}))
      const historyExpectation = expect(historyPromise).rejects.toBeInstanceOf(AllNodesOfflineError)
      await vi.advanceTimersByTimeAsync(500)
      await historyExpectation
    })
  })

  describe('IPFS offline attachment guard (#21)', () => {
    it('keeps attachment pending and never calls sendMessage/queueMessage when IPFS upload is offline in both sendAttachment and resendAttachment', async () => {
      admApi.unlock(alice.passphrase)
      rootStoreMock.state.address = alice.address
      rootStoreMock.state.publicKeys[bob.address] = bob.publicKeyHex

      uploadFileMock.mockRejectedValue(new AllNodesOfflineError('ipfs'))

      const store = createTestChatStore(alice.address, {
        nodes: {
          namespaced: true,
          getters: {
            adm: () => [{ url: 'https://adm.example', status: 'online' }]
          }
        },
        attachment: {
          namespaced: true,
          state: () => ({ uploadProgress: {} as Record<string, number> }),
          getters: {
            getUploadProgress: (state: any) => (cid: string) => state.uploadProgress[cid] ?? 0
          },
          mutations: {
            setUploadProgress: (state: any, { cid, progress }: any) => {
              state.uploadProgress[cid] = progress
            },
            resetUploadProgress: (state: any, { cid }: any) => {
              delete state.uploadProgress[cid]
            }
          }
        }
      })

      const file: any = {
        cid: 'QmFallbackCid1',
        file: {
          name: 'photo.jpg',
          size: 123,
          type: 'image/jpeg'
        },
        encoded: { binary: new Uint8Array([1, 2, 3]), nonce: 'aa'.repeat(24) }
      }

      await expect(
        store.dispatch('chat/sendAttachment', {
          files: [file],
          message: 'caption',
          recipientId: bob.address
        })
      ).rejects.toBeInstanceOf(AllNodesOfflineError)

      expect(admMocks.sendChatTransaction).not.toHaveBeenCalled()
      const sentMessages = store.getters['chat/messages'](bob.address)
      expect(sentMessages).toHaveLength(1)
      expect(sentMessages[0].status).toBe(TransactionStatus.PENDING)
      const pendingId = sentMessages[0].id
      expect(store.state.chat.pendingMessages[pendingId]).toBeDefined()

      // Resending while IPFS is still offline must also abort before sending ADM transaction
      await expect(
        store.dispatch('chat/resendAttachment', {
          recipientId: bob.address,
          messageId: pendingId,
          files: [file],
          cids: [['QmFallbackCid1', undefined]]
        })
      ).rejects.toBeInstanceOf(AllNodesOfflineError)

      expect(admMocks.sendChatTransaction).not.toHaveBeenCalled()
      expect(store.getters['chat/partnerMessageById'](bob.address, pendingId).status).toBe(
        TransactionStatus.PENDING
      )
    })
  })

  describe('QR payment URI scheme normalization & unknown scheme rejection (#24)', () => {
    it('normalizes uppercase schemes, resolves wallet prefixes, and rejects unrecognized explicit schemes in SendFundsForm', () => {
      const ethAddr = '0x1111111111111111111111111111111111111111'
      const btcAddr = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'

      expect(parseURI(`ETHEREUM:${ethAddr}?amount=0.01`)).toMatchObject({
        protocol: 'ethereum',
        crypto: Cryptos.ETH,
        address: ethAddr
      })
      expect(parseURI(`BITCOIN:${btcAddr}?amount=0.5`)).toMatchObject({
        protocol: 'bitcoin',
        crypto: Cryptos.BTC,
        address: btcAddr
      })
      expect(parseURI(`ethereumclassic:${ethAddr}?amount=0.01`)).toMatchObject({
        protocol: 'ethereumclassic',
        crypto: '',
        address: ethAddr
      })

      const emittedErrors: string[] = []
      const createVm = (currency: string) => ({
        currency,
        cryptoAddress: '',
        amountString: '',
        exponent: 8,
        maxToTransfer: 100,
        $t: (key: string) => key,
        $emit: (event: string, payload: string) => {
          if (event === 'error') emittedErrors.push(payload)
        }
      })

      // Uppercase ETHEREUM with amount on USDT must be rejected without filling fields
      const usdtVm = createVm('USDT')
      ;(SendFundsForm as any).methods.onScanQrcode.call(usdtVm, `ETHEREUM:${ethAddr}?amount=0.01`)
      expect(usdtVm.cryptoAddress).toBe('')
      expect(usdtVm.amountString).toBe('')
      expect(emittedErrors).toHaveLength(1)

      // Unrecognized scheme ethereumclassic on USDT or ETH must be rejected
      ;(SendFundsForm as any).methods.onScanQrcode.call(
        usdtVm,
        `ethereumclassic:${ethAddr}?amount=0.01`
      )
      expect(usdtVm.cryptoAddress).toBe('')
      expect(usdtVm.amountString).toBe('')
      expect(emittedErrors).toHaveLength(2)

      // Amount-free uppercase ETHEREUM receive QR on USDT stays supported
      ;(SendFundsForm as any).methods.onScanQrcode.call(usdtVm, `ETHEREUM:${ethAddr}`)
      expect(usdtVm.cryptoAddress).toBe(ethAddr)
      expect(usdtVm.amountString).toBe('')

      // Uppercase BITCOIN works for BTC and is rejected for DOGE
      const btcVm = createVm('BTC')
      ;(SendFundsForm as any).methods.onScanQrcode.call(btcVm, `BITCOIN:${btcAddr}?amount=0.5`)
      expect(btcVm.cryptoAddress).toBe(btcAddr)
      expect(btcVm.amountString).toBe('0.5')

      const dogeVm = createVm('DOGE')
      ;(SendFundsForm as any).methods.onScanQrcode.call(dogeVm, `BITCOIN:${btcAddr}?amount=0.5`)
      expect(dogeVm.cryptoAddress).toBe('')
      expect(emittedErrors).toHaveLength(3)
    })
  })

  describe('CI workflow checkout credential hardening (#25, #26)', () => {
    it('sets persist-credentials: false on every actions/checkout step in .github/workflows', () => {
      const currentDir = path.dirname(fileURLToPath(import.meta.url))
      const workflowsDir = path.resolve(currentDir, '../../../.github/workflows')
      const files = fs.readdirSync(workflowsDir).filter((file) => file.endsWith('.yml'))

      expect(files.length).toBeGreaterThan(0)

      for (const file of files) {
        const content = fs.readFileSync(path.join(workflowsDir, file), 'utf8')
        const lines = content.split('\n')

        lines.forEach((line, index) => {
          if (!line.includes('uses: actions/checkout@')) return
          const block = lines.slice(index, index + 8).join('\n')
          expect(block, `${file}:${index + 1}`).toContain('persist-credentials: false')
        })
      }
    })
  })
})
