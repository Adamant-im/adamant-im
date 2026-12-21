import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Buffer } from 'buffer'

const { admGetMock, admPostMock, admCorroborateMock } = vi.hoisted(() => ({
  admGetMock: vi.fn(),
  admPostMock: vi.fn(),
  admCorroborateMock: vi.fn()
}))

vi.mock('@/store', () => ({
  default: {
    state: {},
    getters: {},
    commit: vi.fn(),
    dispatch: vi.fn()
  }
}))

vi.mock('@/lib/nodes/adm', () => ({
  default: {
    get: admGetMock,
    post: admPostMock,
    getTransactionWithCorroboration: admCorroborateMock,
    assertAnyNodeOnline: vi.fn().mockResolvedValue(undefined)
  }
}))

import utils from '@/lib/adamant'
import { Cryptos, TransactionStatus, Transactions } from '@/lib/constants'
import * as admApi from '@/lib/adamant-api'
import { parseCryptoAddressesKVStxs } from '@/lib/store-crypto-address'
import partnerMutations from '@/store/modules/partners/partner-mutations'
import partnerActions from '@/store/modules/partners/partner-actions'
import delegateActions from '@/store/modules/delegates/actions'
import chatModule from '@/store/modules/chat'
import cache from '@/store/cache'
import {
  clearEthAccountSecrets,
  getEthPrivateKey,
  setEthAccountSecrets
} from '@/store/modules/eth-base/eth-key-vault'
import { AttachmentApi } from '@/lib/attachment-api'

const PASSPHRASE_A =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PASSPHRASE_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow'

function makeAccount(passphrase: string) {
  const hash = utils.createPassphraseHash(passphrase)
  const keypair = utils.makeKeypair(hash) as { publicKey: Buffer; privateKey: Buffer }
  const address = utils.getAddressFromPublicKey(keypair.publicKey)
  return { passphrase, keypair, address, publicKeyHex: keypair.publicKey.toString('hex') }
}

function signTx(tx: Record<string, any>, keypair: { publicKey: Buffer; privateKey: Buffer }) {
  const copy = { ...tx }
  delete copy.signature
  delete copy.id
  copy.signature = utils.transactionSign(copy, keypair)
  copy.id = utils.getTransactionId(copy)
  return copy
}

describe('Security hardening: ADM crypto, KVS, chat authenticity, account binding & key zeroing', () => {
  const alice = makeAccount(PASSPHRASE_A)
  const bob = makeAccount(PASSPHRASE_B)

  beforeEach(() => {
    vi.restoreAllMocks()
    admGetMock.mockReset()
    admPostMock.mockReset()
    admCorroborateMock.mockReset()
    admApi.lock()
  })

  it('rejects mismatched account addresses returned by /api/accounts and /api/accounts/new', async () => {
    admApi.unlock(alice.passphrase)

    admGetMock.mockResolvedValueOnce({
      success: true,
      account: { address: bob.address, balance: '100000000', unconfirmedBalance: '100000000' }
    })

    await expect(admApi.getCurrentAccount()).rejects.toThrow(/expected locally derived/i)

    admGetMock.mockResolvedValueOnce({
      success: false,
      error: 'Account not found'
    })
    admPostMock.mockResolvedValueOnce({
      success: true,
      account: { address: bob.address, balance: '0', unconfirmedBalance: '0' }
    })

    await expect(admApi.getCurrentAccount()).rejects.toThrow(/expected locally derived/i)
  })

  it('verifies KVS signatures and rejects unsigned, forged, or mismatched-sender KVS records', async () => {
    admApi.unlock(alice.passphrase)

    const validTx = signTx(
      {
        type: Transactions.STATE,
        amount: 0,
        timestamp: 1000,
        senderId: alice.address,
        senderPublicKey: alice.publicKeyHex,
        recipientId: null,
        asset: {
          state: {
            key: 'eth:address',
            value: '0x7e0Bd3F27EC0997A3B17045023097372b4c563B3',
            type: 0
          }
        }
      },
      alice.keypair
    )

    const forgedTx = {
      ...validTx,
      id: '999999999999999999',
      timestamp: 2000,
      asset: {
        state: {
          key: 'eth:address',
          value: '0x000000000000000000000000000000000000dead',
          type: 0
        }
      }
    }

    const unsignedTx = {
      ...forgedTx,
      signature: undefined,
      timestamp: 3000
    }

    admGetMock.mockResolvedValueOnce({
      success: true,
      transactions: [unsignedTx, forgedTx, validTx]
    })

    const value = await admApi.getStored('eth:address', alice.address)
    expect(value).toBe('0x7e0Bd3F27EC0997A3B17045023097372b4c563B3')

    // Reject even a single unauthenticated KVS record
    admGetMock.mockResolvedValueOnce({
      success: true,
      transactions: [unsignedTx]
    })
    const singleUnauth = await admApi.getStored('eth:address', alice.address)
    expect(singleUnauth).toBeNull()
  })

  it('rejects unencrypted plaintext contact_list KVS values and filters prototype pollution keys', async () => {
    admApi.unlock(alice.passphrase)

    const plaintextContactListTx = signTx(
      {
        type: Transactions.STATE,
        amount: 0,
        timestamp: 1000,
        senderId: alice.address,
        senderPublicKey: alice.publicKeyHex,
        recipientId: null,
        asset: {
          state: {
            key: 'contact_list',
            value: JSON.stringify({ [bob.address]: { displayName: 'Spoofed' } }),
            type: 0
          }
        }
      },
      alice.keypair
    )

    admGetMock.mockResolvedValueOnce({
      success: true,
      transactions: [plaintextContactListTx]
    })

    const commit = vi.fn()
    await partnerActions.fetchContactsList({
      commit,
      state: { lastUpdate: 0 },
      rootState: { address: alice.address }
    })
    expect(commit).not.toHaveBeenCalled()

    // Prototype pollution and field allowlist check on partners/contactList mutation
    const state = { list: {} as Record<string, any> }
    partnerMutations.contactList(state, {
      __proto__: { displayName: 'evil' },
      constructor: { displayName: 'evil' },
      prototype: { displayName: 'evil' },
      notAnAddress: { displayName: 'invalid' },
      [bob.address]: { displayName: 'Bob', balance: 999999, extraField: 'drop-me' }
    } as any)

    expect(Object.keys(state.list)).toEqual([bob.address])
    expect(state.list[bob.address]).toEqual({ displayName: 'Bob' })
    expect(({} as any).displayName).toBeUndefined()
  })

  it('filters invalid crypto addresses in parseCryptoAddressesKVStxs', () => {
    const validEth = '0x7e0Bd3F27EC0997A3B17045023097372b4c563B3'
    const parsed = parseCryptoAddressesKVStxs(
      [
        { asset: { state: { value: 'not-an-eth-address' } } },
        { asset: { state: { value: validEth } } }
      ],
      Cryptos.ETH
    )
    expect(parsed?.storedAddresses).toEqual([validEth])
    expect(parsed?.mainAddress).toBe(validEth)
  })

  it('discards node-supplied top-level message, rejects failed chat decryption even with valid sender key, and preserves valid empty comments', () => {
    admApi.unlock(bob.passphrase)

    // 1. Valid sender key, tampered ciphertext, node injects spoofed top-level `message`
    const encoded = utils.encodeMessage(
      'real secret',
      bob.keypair.publicKey,
      alice.keypair.privateKey
    )
    const tamperedBytes = Buffer.from(encoded.message, 'hex')
    tamperedBytes[0] ^= 0xff

    const forgedChatTx = signTx(
      {
        type: Transactions.CHAT_MESSAGE,
        amount: 0,
        timestamp: 5000,
        senderId: alice.address,
        senderPublicKey: alice.publicKeyHex,
        recipientId: bob.address,
        recipientPublicKey: bob.publicKeyHex,
        message: 'NODE-INJECTED SPOOFED TEXT',
        asset: {
          chat: {
            message: tamperedBytes.toString('hex'),
            own_message: encoded.nonce,
            type: 1
          }
        }
      },
      alice.keypair
    )

    const decodedForged = admApi.decodeChat(forgedChatTx as any, alice.publicKeyHex)
    expect(decodedForged.id).toBe(forgedChatTx.id)
    expect(decodedForged.message).toBeUndefined()
    expect(decodedForged.i18n).toBeUndefined()

    // 2. Valid empty comment "" must decode cleanly to "" (and discard node-supplied message)
    const encodedEmpty = utils.encodeMessage('', bob.keypair.publicKey, alice.keypair.privateKey)
    const validEmptyTx = signTx(
      {
        type: Transactions.CHAT_MESSAGE,
        amount: 0,
        timestamp: 5001,
        senderId: alice.address,
        senderPublicKey: alice.publicKeyHex,
        recipientId: bob.address,
        recipientPublicKey: bob.publicKeyHex,
        message: 'NODE-INJECTED TEXT ON EMPTY COMMENT',
        asset: {
          chat: {
            message: encodedEmpty.message,
            own_message: encodedEmpty.nonce,
            type: 1
          }
        }
      },
      alice.keypair
    )

    const decodedEmpty = admApi.decodeChat(validEmptyTx as any, alice.publicKeyHex)
    expect(decodedEmpty.message).toBe('')
  })

  it('rejects delegate records whose publicKey does not derive to delegate.address', async () => {
    admGetMock
      .mockResolvedValueOnce({ success: true, delegates: [] }) // getDelegatesWithVotes
      .mockResolvedValueOnce({ success: true, count: 2 }) // getDelegatesCount
      .mockResolvedValueOnce({
        success: true,
        delegates: [
          { address: alice.address, publicKey: alice.publicKeyHex, username: 'legit' },
          { address: bob.address, publicKey: alice.publicKeyHex, username: 'mismatched' }
        ]
      })

    const commit = vi.fn()
    await delegateActions.getDelegates({ commit }, { address: alice.address })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledWith(
      'delegate_info',
      expect.objectContaining({ address: alice.address, username: 'legit' })
    )
  })

  it('accepts only the requested authentic transaction and takes corroboration from the client', async () => {
    const transfer: any = {
      ...signTx(
        {
          type: Transactions.SEND,
          amount: 100000000,
          timestamp: 7000,
          senderId: alice.address,
          senderPublicKey: alice.publicKeyHex,
          recipientId: bob.address
        },
        alice.keypair
      ),
      confirmations: 5,
      height: 100,
      blockId: '1'
    }

    // Whatever the node claims about the checks of the app itself is dropped
    admCorroborateMock.mockResolvedValueOnce({
      transaction: { ...transfer, isInclusionCorroborated: true, status: 'CONFIRMED' },
      isInclusionCorroborated: false
    })
    const uncorroborated = (await admApi.getTransaction(transfer.id)) as any
    expect(uncorroborated.isInclusionCorroborated).toBe(false)
    expect(uncorroborated.status).toBeUndefined()

    admCorroborateMock.mockResolvedValueOnce({
      transaction: transfer,
      isInclusionCorroborated: true
    })
    const corroborated = (await admApi.getTransaction(transfer.id)) as any
    expect(corroborated.isInclusionCorroborated).toBe(true)

    admCorroborateMock.mockResolvedValueOnce({ transaction: null, isInclusionCorroborated: false })
    await expect(admApi.getTransaction(transfer.id)).resolves.toBeNull()

    const isAcceptable = admCorroborateMock.mock.calls[0][1]
    const unsigned = { ...transfer, signature: undefined }
    expect(isAcceptable(transfer)).toBe(true)
    expect(isAcceptable({ ...transfer, amount: 999999999 })).toBe(false)
    expect(isAcceptable(unsigned)).toBe(false)
    // Authentic, but not the one that was asked for
    expect(
      isAcceptable(
        signTx({ ...transfer, timestamp: 7001, signature: undefined, id: undefined }, alice.keypair)
      )
    ).toBe(false)
  })

  it('keeps ADM transfers with a comment in the history and drops unsigned records', async () => {
    admApi.unlock(bob.passphrase)
    const base = {
      amount: 100000000,
      senderId: alice.address,
      senderPublicKey: alice.publicKeyHex,
      recipientId: bob.address
    }
    const withComment: Record<string, any> = {
      ...signTx(
        {
          ...base,
          type: Transactions.CHAT_MESSAGE,
          timestamp: 7100,
          asset: { chat: { message: 'ff', own_message: 'ee', type: 1 } }
        },
        alice.keypair
      ),
      height: 300,
      status: 'CONFIRMED',
      isInclusionCorroborated: true
    }
    const unsigned = {
      ...signTx({ ...base, type: Transactions.SEND, timestamp: 7101 }, alice.keypair),
      signature: undefined,
      height: 200
    }
    admGetMock.mockResolvedValueOnce({ success: true, transactions: [withComment, unsigned] })

    const response = (await admApi.getTransactions({})) as any

    // The signature covers the asset, so it has to be requested
    expect(admGetMock.mock.calls[0][1]).toMatchObject({ returnAsset: 1 })
    expect(response.transactions.map((tx: any) => tx.id)).toEqual([withComment.id])
    expect(response.transactions[0].status).toBeUndefined()
    expect(response.transactions[0].isInclusionCorroborated).toBeUndefined()
    // `fetchedCount` reflects raw page occupancy while `minHeight` and `maxHeight` come strictly
    // from verified rows so dropped rows cannot collapse lower pagination bounds.
    expect(response).toMatchObject({ fetchedCount: 2, minHeight: 300, maxHeight: 300 })
  })

  it('isolates malformed Type-2 messages and deduplicates transfer hashes case-insensitively within a chat', () => {
    const state = chatModule.state() as any
    const validMsg = {
      id: 'valid-msg-1',
      senderId: alice.address,
      recipientId: bob.address,
      timestamp: 100,
      type: 1,
      message: 'hello'
    }
    const malformedType2 = {
      id: 'bad-type-2',
      senderId: alice.address,
      recipientId: bob.address,
      timestamp: 101,
      type: 2,
      message: {
        type: { toLowerCase: null }, // non-string type
        files: 'not-an-array',
        reply_message: { type: 12345 }
      }
    }

    // Should not throw when malformed message is mixed with valid message
    const commit = vi.fn()
    const dispatch = vi.fn()
    expect(() =>
      chatModule.actions.pushMessages({ commit, dispatch, rootState: { address: bob.address } }, [
        malformedType2,
        validMsg
      ])
    ).not.toThrow()
    expect(commit).toHaveBeenCalled()

    const transfer = {
      id: 'adm-tx-1',
      senderId: alice.address,
      recipientId: bob.address,
      timestamp: 200,
      type: Cryptos.ETH,
      hash: '0xAbCdEf123456',
      amount: 1,
      status: TransactionStatus.PENDING
    }
    const push = (message: Record<string, unknown>) =>
      chatModule.mutations.pushMessage(state, { message, userId: bob.address })

    push(transfer)
    push({ ...transfer, id: 'adm-tx-2', hash: '0xabcdef123456' })
    expect(state.chats[alice.address].messages).toHaveLength(1)

    // The hash is public: a stranger repeating it must not hide the message of the real sender
    push({ ...transfer, id: 'adm-tx-3', senderId: 'U999999999999999999', hash: '0xabcdef123456' })
    expect(state.chats['U999999999999999999'].messages).toHaveLength(1)

    const strangerFirst = chatModule.state() as any
    chatModule.mutations.pushMessage(strangerFirst, {
      message: { ...transfer, id: 'adm-tx-4', senderId: 'U999999999999999999' },
      userId: bob.address
    })
    chatModule.mutations.pushMessage(strangerFirst, { message: transfer, userId: bob.address })
    expect(strangerFirst.chats[alice.address].messages).toHaveLength(1)

    // A repeated ID still updates the message that is already there
    push({ ...transfer, status: TransactionStatus.CONFIRMED, height: 10 })
    expect(state.chats[alice.address].messages[0]).toMatchObject({
      status: TransactionStatus.CONFIRMED,
      height: 10
    })
  })

  it('zeroes and drops in-memory keys, cached seeds, ETH vault, and AttachmentApi keys on logout', () => {
    admApi.unlock(alice.passphrase)
    expect(admApi.isReady()).toBe(true)

    const seed = cache.mnemonicToSeedSync(alice.passphrase) as unknown as Uint8Array
    expect(seed.some((b: number) => b !== 0)).toBe(true)

    setEthAccountSecrets('0x1111111111111111111111111111111111111111', {
      privateKey: '0xdeadbeef',
      web3Account: { address: '0x1111111111111111111111111111111111111111' }
    })
    expect(getEthPrivateKey('0x1111111111111111111111111111111111111111')).toBe('0xdeadbeef')
    const attachmentApi = new AttachmentApi(alice.passphrase)
    expect(attachmentApi.myKeypair.privateKey.some((b: number) => b !== 0)).toBe(true)

    admApi.lock()
    cache.resetCachedSeed()
    clearEthAccountSecrets()
    attachmentApi.destroy()

    expect(admApi.isReady()).toBe(false)
    expect(seed.every((b: number) => b === 0)).toBe(true)
    expect(getEthPrivateKey('0x1111111111111111111111111111111111111111')).toBe('')
    expect(attachmentApi.myKeypair.privateKey.every((b: number) => b === 0)).toBe(true)
  })
})
