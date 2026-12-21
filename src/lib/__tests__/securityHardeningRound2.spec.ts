import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'crypto'
import * as bitcoin from 'bitcoinjs-lib'
import { ECPairFactory } from 'ecpair'
import * as tinysecp from 'tiny-secp256k1'
import { flushPromises, mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { createStore } from 'vuex'
import nacl from 'tweetnacl'

vi.mock('@/store', () => ({ default: { state: { options: {} }, getters: {} } }))
vi.unmock('@/lib/idb/state')

import adamant from '@/lib/adamant'
import admMutations from '@/store/modules/adm/adm-mutations'
import partnerMutations from '@/store/modules/partners/partner-mutations'
import partnerGetters from '@/store/modules/partners/partners-getters'
import { toPersistedModule } from '@/lib/idb/state'
import {
  getSafeNativeMimeType,
  isAllowedNativeAttachmentExtension,
  isBlockedNativeAttachmentExtension
} from '@/lib/files/nativeAttachmentPath'
import { isTransactionQueryNotFoundError } from '@/hooks/queries/transaction/utils'
import { PendingTxStore } from '@/lib/pending-transactions'
import BtcBaseApi from '@/lib/bitcoin/btc-base-api'

const ECPair = ECPairFactory(tinysecp)

describe('PR #1064 Round 2 security and reliability regressions', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  describe('ADM second-signature transaction ID interoperability (#7)', () => {
    const deriveKeypair = (secret: string) => {
      const hash = createHash('sha256').update(secret, 'utf8').digest()
      return nacl.sign.keyPair.fromSeed(new Uint8Array(hash))
    }

    const buildNodeCompatiblePayment = (withSecondSignature: boolean) => {
      const senderKp = deriveKeypair('round2 sender passphrase fixture alpha')
      const secondKp = deriveKeypair('round2 second signature fixture beta')
      const recipientKp = deriveKeypair('round2 recipient passphrase fixture gamma')
      const senderPublicKey = Buffer.from(senderKp.publicKey).toString('hex')
      const senderId = adamant.getAddressFromPublicKey(senderPublicKey)
      const recipientId = adamant.getAddressFromPublicKey(
        Buffer.from(recipientKp.publicKey).toString('hex')
      )

      const tx: Record<string, any> = {
        type: 0,
        amount: 50_000_000,
        fee: 50_000_000,
        timestamp: 250_000_123,
        senderId,
        senderPublicKey,
        recipientId,
        asset: {}
      }

      // First signature over unsigned bytes (matches Node `logic/transaction.js`)
      const unsignedHash = adamant.getHash(tx, true, true)
      tx.signature = Buffer.from(
        nacl.sign.detached(new Uint8Array(unsignedHash), senderKp.secretKey)
      ).toString('hex')

      if (withSecondSignature) {
        // Second signature over bytes including first signature, excluding second signature
        const firstSignedHash = adamant.getHash(tx, false, true)
        tx.signSignature = Buffer.from(
          nacl.sign.detached(new Uint8Array(firstSignedHash), secondKp.secretKey)
        ).toString('hex')
      }

      // Node computes tx.id from complete bytes including both signatures (skipSignature=false, skipSecondSignature=false)
      const nodeIdHash = adamant.getHash(tx, false, false)
      const expectedNodeId = BigInt(
        `0x${Buffer.from(nodeIdHash.subarray(0, 8)).reverse().toString('hex')}`
      ).toString(10)
      tx.id = expectedNodeId

      return {
        tx,
        expectedNodeId,
        secondPublicKeyHex: Buffer.from(secondKp.publicKey).toString('hex')
      }
    }

    it('matches Node ID and requires a matching secondPublicKey whenever signSignature is present', () => {
      const single = buildNodeCompatiblePayment(false)
      expect(adamant.getTransactionId(single.tx)).toBe(single.expectedNodeId)
      expect(adamant.verifyTransaction(single.tx)).toBe(true)

      const secondSigned = buildNodeCompatiblePayment(true)
      expect(adamant.getTransactionId(secondSigned.tx)).toBe(secondSigned.expectedNodeId)
      // Reject when signSignature is present without a trusted secondPublicKey to verify it
      expect(adamant.verifyTransaction(secondSigned.tx)).toBe(false)
      // Verify when the matching secondPublicKey is supplied
      expect(
        adamant.verifyTransaction(secondSigned.tx, {
          secondPublicKey: secondSigned.secondPublicKeyHex
        })
      ).toBe(true)

      // Attaching a forged well-formed signSignature and recomputing ID on a genuine signed tx must fail
      const forgedKeypair = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9))
      const forgedSignSignature = Buffer.from(
        nacl.sign.detached(
          new Uint8Array(adamant.getHash(single.tx, false, true)),
          forgedKeypair.secretKey
        )
      ).toString('hex')
      const forgedSecondSigned: Record<string, any> = {
        ...single.tx,
        signSignature: forgedSignSignature
      }
      forgedSecondSigned.id = adamant.getTransactionId(forgedSecondSigned)
      expect(adamant.verifyTransaction(forgedSecondSigned)).toBe(false)
      expect(
        adamant.verifyTransaction(forgedSecondSigned, {
          secondPublicKey: secondSigned.secondPublicKeyHex
        })
      ).toBe(false)

      // Tampering signSignature must change the transaction ID and fail verification
      const tampered = {
        ...secondSigned.tx,
        signSignature: `${secondSigned.tx.signSignature.slice(0, -2)}ff`
      }
      expect(adamant.getTransactionId(tampered)).not.toBe(secondSigned.expectedNodeId)
      expect(
        adamant.verifyTransaction(tampered, { secondPublicKey: secondSigned.secondPublicKeyHex })
      ).toBe(false)
    })
  })

  describe('ADM mutations height cursor bounds (#4)', () => {
    it('preserves bounded API maxHeight=-1 even when a signed tx reports a spoofed height 20000', () => {
      const state: any = {
        address: 'U1111111111111111111',
        transactions: {},
        transactionsCount: 0,
        minHeight: Infinity,
        maxHeight: -1
      }

      // Simulates admApi.getTransactions() output when synced height is 10,000 and a tx claims height 20,000
      admMutations.transactions(state, {
        transactions: [
          {
            id: 'tx-spoofed-height',
            senderId: 'U2222222222222222222',
            recipientId: 'U1111111111111111111',
            amount: 100_000_000,
            height: 20_000,
            confirmations: 1,
            isInclusionCorroborated: false
          }
        ],
        updateTimestamps: true,
        minHeight: Infinity,
        maxHeight: -1
      })

      expect(state.maxHeight).toBe(-1)
      expect(state.minHeight).toBe(Infinity)

      // Next refresh derives fromHeight from state.maxHeight (still unset, NOT 20,001)
      const nextFromHeight = state.maxHeight > 0 ? state.maxHeight + 1 : undefined
      expect(nextFromHeight).toBeUndefined()
    })
  })

  describe('Partners transient deep-link labels and failed KVS reads (#5, #8, #22)', () => {
    it('keeps transient deep-link labels readable via getter but excluded from state.list and IDB', () => {
      const state: any = {
        list: {},
        transientNames: {},
        lastChange: 0,
        lastUpdate: 0
      }

      partnerMutations.displayName(state, {
        partner: 'U9999999999999999999',
        displayName: 'DeepLink Label',
        persist: false
      })

      expect(partnerGetters.displayName(state)('U9999999999999999999')).toBe('DeepLink Label')
      expect(state.list['U9999999999999999999']).toBeUndefined()
      expect(state.lastChange).toBe(0)

      // Editing a different real contact must never absorb the transient label into state.list or IDB
      partnerMutations.displayName(state, {
        partner: 'U1111111111111111111',
        displayName: 'Saved Friend'
      })
      expect(Object.keys(state.list)).toEqual(['U1111111111111111111'])
      expect(state.list['U9999999999999999999']).toBeUndefined()

      const persisted = toPersistedModule('partners', state) as Record<string, any>
      expect(persisted.transientNames).toBeUndefined()
      expect(persisted.list['U9999999999999999999']).toBeUndefined()
      expect(persisted.list['U1111111111111111111'].displayName).toBe('Saved Friend')
    })

    it('keeps contact writes disabled after failed KVS reads and throttles failed retries', async () => {
      vi.resetModules()
      const getStoredMock = vi.fn().mockRejectedValue(new Error('KVS read unavailable'))
      const storeValueMock = vi.fn().mockResolvedValue({ success: true })

      vi.doMock('@/lib/adamant-api', () => ({
        getStored: getStoredMock,
        storeValue: storeValueMock,
        isReady: () => true
      }))

      const { default: partnerActions } = await import('@/store/modules/partners/partner-actions')
      const state: any = {
        list: {
          U1111111111111111111: { displayName: 'Local Rename Only' }
        },
        transientNames: {
          U9999999999999999999: 'Transient Label'
        },
        lastUpdate: 0,
        lastChange: Date.now() - 60_000
      }
      const context: any = {
        state,
        rootState: { balance: 10 },
        commit: vi.fn((mutation: string, payload: any) => {
          if (mutation === 'contactList') partnerMutations.contactList(state, payload)
        }),
        dispatch: vi.fn()
      }

      await partnerActions.reset.handler(context)
      state.list = { U1111111111111111111: { displayName: 'Local Rename Only' } }
      state.transientNames = { U9999999999999999999: 'Transient Label' }
      state.lastChange = Date.now() - 60_000

      // First fetch fails -> must pass throwOnUnavailable: true and leave lastUpdate === 0
      await partnerActions.fetchContactsList(context)
      expect(getStoredMock).toHaveBeenCalledWith('contact_list', undefined, 1, {
        requireEncrypted: true,
        throwOnUnavailable: true
      })
      expect(state.lastUpdate).toBe(0)

      // Immediate retry within 30s failure cooldown is throttled
      await partnerActions.fetchContactsList(context)
      expect(getStoredMock).toHaveBeenCalledTimes(1)

      // Save must refuse to overwrite KVS while lastUpdate === 0
      await partnerActions.saveContactsList(context)
      expect(storeValueMock).not.toHaveBeenCalled()

      // Once a real fetch succeeds, saving sends ONLY state.list (never transientNames)
      state.lastUpdate = Date.now()
      await partnerActions.saveContactsList(context)
      expect(storeValueMock).toHaveBeenCalledTimes(1)
      const [key, savedPayload] = storeValueMock.mock.calls[0]
      expect(key).toBe('contact_list')
      expect(savedPayload).toEqual({
        U1111111111111111111: { displayName: 'Local Rename Only' }
      })
      expect(savedPayload['U9999999999999999999']).toBeUndefined()

      vi.doUnmock('@/lib/adamant-api')
    })
  })

  describe('UTXO send lookup binding, 404/DASH -5 recovery, and 502 regex boundaries (#6, #10, #18, #19)', () => {
    it('recognizes HTTP 404 and DASH RPC -5 as definitive not-found errors', () => {
      expect(isTransactionQueryNotFoundError({ response: { status: 404 } })).toBe(true)
      expect(
        isTransactionQueryNotFoundError({
          code: 'DASH_API',
          details: { code: -5, message: 'No such mempool or blockchain transaction.' }
        })
      ).toBe(true)
      expect(
        isTransactionQueryNotFoundError({
          response: { status: 500, data: { error: { code: -5, message: 'No such mempool' } } }
        })
      ).toBe(true)
      expect(isTransactionQueryNotFoundError(new Error('timeout of 5000ms exceeded'))).toBe(false)
    })

    it('rejects mismatched lookup txid, releases reservation on 400+404/DASH-5, and keeps reservation on timeout', async () => {
      vi.resetModules()
      const apiSpies = {
        createTransaction: vi.fn(),
        sendTransaction: vi.fn(),
        getTransaction: vi.fn(),
        getBalance: vi.fn().mockResolvedValue(10)
      }

      vi.doMock('@/lib/nodes', () => ({
        nodes: {
          adm: { assertAnyNodeOnline: vi.fn().mockResolvedValue(undefined) },
          btc: { assertAnyNodeOnline: vi.fn().mockResolvedValue(undefined) }
        }
      }))
      vi.doMock('@/lib/store-crypto-address', () => ({
        storeCryptoAddress: vi.fn(),
        validateStoredCryptoAddresses: vi.fn()
      }))

      const { default: createBtcActions } =
        await import('@/store/modules/btc-base/btc-base-actions')
      class StubBtcApi {
        address = '1SenderAddress'
        createTransaction(...args: any[]) {
          return apiSpies.createTransaction(...args)
        }
        sendTransaction(...args: any[]) {
          return apiSpies.sendTransaction(...args)
        }
        getTransaction(...args: any[]) {
          return apiSpies.getTransaction(...args)
        }
        getBalance() {
          return apiSpies.getBalance()
        }
      }

      const actions: any = createBtcActions({ apiCtor: StubBtcApi } as any)
      const context: any = {
        state: { crypto: 'BTC', address: '1SenderAddress', transactions: {} },
        commit: vi.fn(),
        dispatch: vi.fn().mockResolvedValue(true)
      }
      actions.afterLogin.handler(context, 'test passphrase')

      // 1. Broadcast hash mismatch + lookup returning DIFFERENT txid must fail and keep reservation
      apiSpies.createTransaction.mockResolvedValueOnce({ txid: 'local-tx-1', hex: '00' })
      apiSpies.sendTransaction.mockResolvedValueOnce('wrong-response-hash')
      apiSpies.getTransaction.mockResolvedValueOnce({
        id: 'unrelated-tx-999',
        hash: 'unrelated-tx-999',
        confirmations: 6
      })

      await expect(
        actions.sendTokens(context, { address: '1Dest', amount: 0.01, fee: 0.0001 })
      ).rejects.toThrow(/unexpected BTC transaction hash/i)
      expect(PendingTxStore.get('BTC', '1SenderAddress')?.id).toBe('local-tx-1')

      // 2. Next send: invalidatePendingTransaction gets a DIFFERENT txid with confirmations > 0 -> must NOT clear local-tx-1
      apiSpies.getTransaction.mockResolvedValueOnce({
        id: 'unrelated-tx-999',
        hash: 'unrelated-tx-999',
        confirmations: 10
      })
      apiSpies.createTransaction.mockResolvedValueOnce({ txid: 'local-tx-2', hex: '01' })
      await expect(
        actions.sendTokens(context, { address: '1Dest', amount: 0.01, fee: 0.0001 })
      ).rejects.toThrow(/pending/i)
      expect(PendingTxStore.get('BTC', '1SenderAddress')?.id).toBe('local-tx-1')

      // Clear local-tx-1 via matching finalized lookup, then test definitive rejection (400 dust) + 404 recovery
      apiSpies.getTransaction.mockResolvedValueOnce({
        id: 'local-tx-1',
        hash: 'local-tx-1',
        confirmations: 1
      })
      apiSpies.createTransaction.mockResolvedValueOnce({ txid: 'local-tx-dust', hex: '02' })
      apiSpies.sendTransaction.mockRejectedValueOnce(
        Object.assign(new Error('dust (tx cost 15020000000000000)'), { response: { status: 400 } })
      )
      apiSpies.getTransaction.mockRejectedValueOnce(
        Object.assign(new Error('Request failed with status code 404'), {
          response: { status: 404 }
        })
      )

      await expect(
        actions.sendTokens(context, { address: '1Dest', amount: 0.000001, fee: 0.0001 })
      ).rejects.toThrow(/dust/i)
      // Reservation MUST be released after definitive rejection + 404 (and digits `1502...` must NOT match 502!)
      expect(PendingTxStore.get('BTC', '1SenderAddress')).toBeNull()

      // Corrected second send succeeds immediately
      apiSpies.createTransaction.mockResolvedValueOnce({ txid: 'local-tx-ok', hex: '03' })
      apiSpies.sendTransaction.mockResolvedValueOnce('local-tx-ok')
      await expect(
        actions.sendTokens(context, { address: '1Dest', amount: 0.05, fee: 0.0001 })
      ).resolves.toBe('local-tx-ok')

      // Same recovery with DASH JSON-RPC -5 error
      PendingTxStore.remove('BTC', '1SenderAddress')
      apiSpies.createTransaction.mockResolvedValueOnce({ txid: 'local-tx-dash-reject', hex: '04' })
      apiSpies.sendTransaction.mockRejectedValueOnce(new Error('min relay fee not met'))
      apiSpies.getTransaction.mockRejectedValueOnce({
        code: 'DASH_API',
        details: { code: -5, message: 'No such mempool or blockchain transaction' }
      })
      await expect(
        actions.sendTokens(context, { address: '1Dest', amount: 0.001, fee: 0.0001 })
      ).rejects.toThrow(/min relay fee/i)
      expect(PendingTxStore.get('BTC', '1SenderAddress')).toBeNull()

      // Timeout + 404 MUST retain reservation
      apiSpies.createTransaction.mockResolvedValueOnce({ txid: 'local-tx-timeout', hex: '05' })
      apiSpies.sendTransaction.mockRejectedValueOnce(new Error('timeout of 10000ms exceeded'))
      apiSpies.getTransaction.mockRejectedValueOnce(
        Object.assign(new Error('Request failed with status code 404'), {
          response: { status: 404 }
        })
      )
      await expect(
        actions.sendTokens(context, { address: '1Dest', amount: 0.01, fee: 0.0001 })
      ).rejects.toThrow(/timeout/i)
      expect(PendingTxStore.get('BTC', '1SenderAddress')?.id).toBe('local-tx-timeout')

      vi.doUnmock('@/lib/nodes')
      vi.doUnmock('@/lib/store-crypto-address')
    })

    it('does not lock ETH_SHARED_NONCE when a definitive rejection message contains digits like 15020000000000000 (#19)', async () => {
      vi.resetModules()
      const sendSignedTransactionMock = vi.fn()
      const isTransactionKnownMock = vi.fn().mockResolvedValue(false)
      const isTransactionFinalizedMock = vi.fn().mockResolvedValue(false)

      vi.doMock('@/lib/nodes/eth', () => ({
        default: {
          assertAnyNodeOnline: vi.fn().mockResolvedValue(undefined),
          getNonce: vi.fn().mockResolvedValue(7),
          sendSignedTransaction: sendSignedTransactionMock,
          isTransactionKnown: isTransactionKnownMock,
          isTransactionFinalized: isTransactionFinalizedMock
        }
      }))
      vi.doMock('@/lib/nodes/adm', () => ({
        default: { assertAnyNodeOnline: vi.fn().mockResolvedValue(undefined) }
      }))
      vi.doMock('@/lib/nodes/eth-indexer', () => ({
        default: { resetHistorySession: vi.fn() }
      }))
      vi.doMock('web3-eth-accounts', () => ({
        signTransaction: vi.fn().mockResolvedValue({
          rawTransaction: '0xdeadbeef',
          transactionHash: '0x1111111111111111111111111111111111111111111111111111111111111111'
        }),
        TransactionFactory: { fromTxData: vi.fn((tx) => tx) }
      }))
      vi.doMock('@/store/modules/eth-base/eth-key-vault', () => ({
        setEthAccountSecrets: vi.fn(),
        clearEthAccountSecrets: vi.fn(),
        getEthPrivateKey: vi.fn(() => '0x' + '22'.repeat(32))
      }))

      const { default: createEthActions } =
        await import('@/store/modules/eth-base/eth-base-actions')
      const { ETH_SHARED_NONCE_LOCK_KEY } = await import('@/lib/pending-transactions')

      const senderAddress = '0x7e0Bd3F27EC0997A3B17045023097372b4c563B3'
      const actions = createEthActions({
        initTransaction: vi.fn().mockResolvedValue({
          from: senderAddress,
          to: '0x1111111111111111111111111111111111111111',
          nonce: 7,
          gasLimit: 21_000,
          gasPrice: 1_000_000_000
        }),
        createSpecificActions: () => ({})
      })
      const context: any = {
        state: { crypto: 'ETH', address: senderAddress, transactions: {} },
        commit: vi.fn(),
        dispatch: vi.fn().mockResolvedValue(true)
      }

      // Error message containing `15020000000000000` must NOT match HTTP 502
      sendSignedTransactionMock.mockRejectedValueOnce(
        new Error(
          'insufficient funds for gas * price + value: balance 100, tx cost 15020000000000000'
        )
      )
      await expect(
        actions.sendTokens(context, {
          address: '0x1111111111111111111111111111111111111111',
          amount: 1
        })
      ).rejects.toThrow(/insufficient funds/i)

      expect(PendingTxStore.get(ETH_SHARED_NONCE_LOCK_KEY, senderAddress)).toBeNull()
      expect(PendingTxStore.get('ETH', senderAddress)).toBeNull()

      // Actual HTTP 502 status MUST retain the nonce reservation
      sendSignedTransactionMock.mockRejectedValueOnce(
        Object.assign(new Error('Bad Gateway'), { response: { status: 502 } })
      )
      await expect(
        actions.sendTokens(context, {
          address: '0x1111111111111111111111111111111111111111',
          amount: 1
        })
      ).rejects.toThrow(/Bad Gateway/i)

      expect(PendingTxStore.get(ETH_SHARED_NONCE_LOCK_KEY, senderAddress)).not.toBeNull()

      vi.doUnmock('@/lib/nodes/eth')
      vi.doUnmock('@/lib/nodes/adm')
      vi.doUnmock('@/lib/nodes/eth-indexer')
      vi.doUnmock('web3-eth-accounts')
      vi.doUnmock('@/store/modules/eth-base/eth-key-vault')
    })
  })

  describe('DASH bounded batching and pagination through dash-actions (#12)', () => {
    it('chunks 501 txids into <=50 RPC calls per POST and pages older IDs cleanly', async () => {
      vi.resetModules()
      const allTxIds = Array.from(
        { length: 501 },
        (_, i) => `dash-tx-${String(i + 1).padStart(4, '0')}`
      )
      const postCalls: any[] = []

      vi.doMock('@/lib/nodes/dash', () => ({
        MAX_DASH_RPC_BATCH_SIZE: 50,
        MAX_DASH_HISTORY_TX_IDS: 500,
        dash: {
          useClient: vi.fn((fn: any) =>
            fn({
              post: vi.fn((_url: string, body: any) => {
                postCalls.push(body)
                if (!Array.isArray(body) && body.method === 'getaddresstxids') {
                  return Promise.resolve({ data: { result: allTxIds } })
                }
                if (Array.isArray(body)) {
                  return Promise.resolve({
                    data: body.map((call) => ({
                      result: {
                        txid: call.params[0],
                        time: 1_700_000_000,
                        confirmations: 10,
                        vin: [{ address: 'Xother', value: 1 }],
                        vout: [{ value: 0.99, scriptPubKey: { addresses: ['Xwallet'] } }]
                      }
                    }))
                  })
                }
                return Promise.resolve({ data: { result: null } })
              })
            })
          )
        }
      }))
      vi.doMock('@/lib/store-crypto-address', () => ({
        storeCryptoAddress: vi.fn(),
        validateStoredCryptoAddresses: vi.fn()
      }))

      const { default: dashActions } = await import('@/store/modules/dash/dash-actions')
      const state: any = {
        crypto: 'DASH',
        address: '',
        transactions: {},
        bottomReached: false
      }
      const context: any = {
        state,
        commit: vi.fn((mutation: string, payload: any) => {
          if (mutation === 'address') state.address = payload
          if (mutation === 'bottom') state.bottomReached = payload
          if (mutation === 'transactions') {
            for (const tx of payload) state.transactions[tx.id] = tx
          }
        }),
        dispatch: vi.fn().mockResolvedValue(undefined)
      }

      dashActions.afterLogin.handler(context, 'dash test passphrase for pagination')

      // Page 1: newest 500 txids across 10 batches of 50 calls each; bottom stays false
      await dashActions.getNewTransactions(context)
      const firstRunBatches = postCalls.filter(Array.isArray)
      expect(firstRunBatches).toHaveLength(10)
      expect(Math.max(...firstRunBatches.map((b) => b.length))).toBeLessThanOrEqual(50)
      expect(Object.keys(state.transactions)).toHaveLength(500)
      expect(state.transactions['dash-tx-0501']).toBeDefined()
      expect(state.transactions['dash-tx-0001']).toBeUndefined()
      expect(state.bottomReached).toBe(false)

      // Page 2: getOldTransactions fetches the remaining oldest txid and sets bottomReached = true
      postCalls.length = 0
      await dashActions.getOldTransactions(context)
      const secondRunBatches = postCalls.filter(Array.isArray)
      expect(secondRunBatches).toHaveLength(1)
      expect(secondRunBatches[0]).toHaveLength(1)
      expect(secondRunBatches[0][0].params[0]).toBe('dash-tx-0001')
      expect(Object.keys(state.transactions)).toHaveLength(501)
      expect(state.transactions['dash-tx-0001']).toBeDefined()
      expect(state.bottomReached).toBe(true)

      vi.doUnmock('@/lib/nodes/dash')
      vi.doUnmock('@/lib/store-crypto-address')
    })
  })

  describe('BTC high-fee headroom in buildTransaction (#25)', () => {
    const createPrevTx = (address: string, valueSats: number, seedByte: number) => {
      const tx = new bitcoin.Transaction()
      tx.version = 1
      tx.addInput(new Uint8Array(32).fill(seedByte), 0)
      tx.addOutput(
        bitcoin.address.toOutputScript(address, bitcoin.networks.bitcoin),
        BigInt(valueSats)
      )
      return { txid: tx.getId(), vout: 0, amount: valueSats, txHex: tx.toHex() }
    }

    it('builds valid BTC transactions at 900 sat/vB (1 input) and 650 sat/vB + 30% (5 inputs) while still capping extreme rates', () => {
      const api = new BtcBaseApi('BTC', 'btc fee headroom test passphrase fixture')
      const recipient = bitcoin.payments.p2pkh({
        pubkey: ECPair.makeRandom({ network: bitcoin.networks.bitcoin }).publicKey,
        network: bitcoin.networks.bitcoin
      }).address!

      // 1 input at 900 sat/vB using the app's 181-byte/input + 78-byte estimate
      const oneInputFeeSats = (181 * 1 + 78) * 900
      const oneInputUtxo = [createPrevTx(api.address!, 10_000_000, 1)]
      expect(() =>
        api.buildTransaction(recipient, 0.05, oneInputUtxo, oneInputFeeSats / 1e8)
      ).not.toThrow()

      // 5 inputs at 650 sat/vB * 1.3 (increaseFee)
      const fiveInputsFeeSats = Math.ceil((181 * 5 + 78) * 650 * 1.3)
      const fiveInputUtxos = Array.from({ length: 5 }, (_, i) =>
        createPrevTx(api.address!, 5_000_000, i + 2)
      )
      expect(() =>
        api.buildTransaction(recipient, 0.2, fiveInputUtxos, fiveInputsFeeSats / 1e8)
      ).not.toThrow()

      // Extreme fee rate (3,000 sat/vB) is still blocked by the 2,000 sat/vB ceiling
      const extremeFeeSats = (181 * 1 + 78) * 3_000
      expect(() =>
        api.buildTransaction(recipient, 0.05, oneInputUtxo, extremeFeeSats / 1e8)
      ).toThrow(/setMaximumFeeRate/i)
    })
  })

  describe('getChats multi-page max verified height preservation (#24)', () => {
    it('preserves earlier page max height when the final page has only rejected records', async () => {
      vi.resetModules()
      const getChatsMock = vi
        .fn()
        .mockResolvedValueOnce({
          transactions: [{ id: '1', height: 150 }],
          lastProcessedHeight: 150,
          count: 100
        })
        .mockResolvedValueOnce({
          transactions: [],
          lastProcessedHeight: 0,
          count: 100
        })
      vi.doMock('@/lib/adamant-api', () => ({ getChats: getChatsMock }))

      const { getChats } = await import('@/lib/chat/helpers/getChats')
      const result = await getChats(1)

      expect(result.lastMessageHeight).toBe(150)
      expect(result.messages).toHaveLength(1)

      vi.doUnmock('@/lib/adamant-api')
    })
  })

  describe('Native attachment allowlist and unsupported-type snackbar (#23)', () => {
    it('allows common non-executable office, media, and archive types while blocking active formats', () => {
      for (const [file, expectedMime] of [
        ['report.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        ['budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
        ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
        ['notes.odt', 'application/vnd.oasis.opendocument.text'],
        ['letter.rtf', 'application/rtf'],
        ['clip.mov', 'video/quicktime'],
        ['voice.m4a', 'audio/mp4'],
        ['photo.heic', 'image/heic'],
        ['archive.7z', 'application/x-7z-compressed']
      ]) {
        expect(isBlockedNativeAttachmentExtension(file)).toBe(false)
        expect(isAllowedNativeAttachmentExtension(file)).toBe(true)
        expect(getSafeNativeMimeType(file)).toBe(expectedMime)
      }

      for (const dangerous of ['payload.apk', 'page.html', 'vector.svg', 'macro.docm', 'run.exe']) {
        expect(isAllowedNativeAttachmentExtension(dangerous)).toBe(false)
      }
    })

    it('shows chats.unsupported_file_type instead of chats.file_not_found when native open is blocked', async () => {
      vi.resetModules()
      vi.doMock('@capacitor/core', () => ({
        Capacitor: { isNativePlatform: () => true }
      }))
      vi.doMock('@capacitor/filesystem', () => ({
        Directory: { Cache: 'CACHE' },
        Filesystem: { writeFile: vi.fn() }
      }))
      vi.doMock('@capacitor-community/file-opener', () => ({
        FileOpener: { open: vi.fn() }
      }))

      const { default: AChatImageModal } =
        await import('@/components/AChat/AChatAttachment/AChatImageModal.vue')
      const snackbarShow = vi.fn()
      const store = createStore({
        state: { address: 'U111111' },
        modules: {
          attachment: {
            namespaced: true,
            actions: { getAttachmentUrl: () => 'blob:mock-url' }
          },
          snackbar: {
            namespaced: true,
            actions: { show: (_ctx, payload) => snackbarShow(payload) }
          }
        }
      })

      const wrapper = mount(AChatImageModal, {
        props: {
          transaction: {
            id: '1',
            senderId: 'U222222',
            recipientId: 'U111111',
            senderPublicKey: 'pk',
            recipientPublicKey: 'my-pk'
          } as any,
          files: [
            { id: 'bafkreiapk', nonce: 'n', size: 123, name: 'installer', extension: 'apk' } as any
          ],
          index: 0,
          modal: true
        },
        global: {
          plugins: [
            store,
            createI18n({
              legacy: false,
              locale: 'en',
              messages: {
                en: {
                  chats: {
                    unsupported_file_type: 'This file type cannot be opened on this device',
                    file_not_found: 'File not found'
                  }
                }
              },
              missingWarn: false
            })
          ],
          stubs: {
            VDialog: { template: '<div><slot /></div>' },
            VCard: { template: '<div><slot /></div>' },
            VToolbar: { template: '<div><slot /></div>' },
            VBtn: { template: '<button @click="$emit(\'click\')"><slot /></button>' },
            VCarousel: { template: '<div><slot /></div>' },
            VIcon: true,
            AChatImageModalItem: true,
            AChatModalFile: { template: '<div><slot /></div>' }
          }
        }
      })

      await (wrapper.vm as any).downloadFile()
      await flushPromises()

      expect(snackbarShow).toHaveBeenCalledWith({
        message: 'This file type cannot be opened on this device'
      })

      vi.doUnmock('@capacitor/core')
      vi.doUnmock('@capacitor/filesystem')
      vi.doUnmock('@capacitor-community/file-opener')
    })
  })
})
