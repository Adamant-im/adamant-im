import { describe, expect, it, vi } from 'vitest'

import utils from '@/lib/adamant'

vi.mock('@/store', () => ({
  default: {
    state: { address: '', password: '' },
    getters: { publicKey: () => undefined },
    commit: vi.fn()
  }
}))

const { decodeTransaction, getVerifiedCounterpartyPublicKey } = await import('../index')

const makeKeypair = (seed) => utils.makeKeypair(Buffer.alloc(32, seed))
const MY_KEYPAIR = makeKeypair(1)
const PARTNER_KEYPAIR = makeKeypair(2)

const MY_KEY = MY_KEYPAIR.publicKey.toString('hex')
const PARTNER_KEY = PARTNER_KEYPAIR.publicKey.toString('hex')
const HOSTILE_KEY = makeKeypair(3).publicKey.toString('hex')

const MY_ADDRESS = utils.getAddressFromPublicKey(MY_KEY)
const PARTNER_ADDRESS = utils.getAddressFromPublicKey(PARTNER_KEY)

const incoming = (overrides = {}) => ({
  id: '1234567890',
  type: 8,
  senderId: PARTNER_ADDRESS,
  senderPublicKey: PARTNER_KEY,
  recipientId: MY_ADDRESS,
  recipientPublicKey: MY_KEY,
  asset: { chat: { message: 'deadbeef', own_message: 'beefdead', type: 1 } },
  ...overrides
})

function sign({ id: _id, ...transaction }, keypair) {
  const signed = { amount: 0, timestamp: 1000, ...transaction }
  signed.signature = utils.transactionSign(signed, keypair)

  return { ...signed, id: utils.getTransactionId(signed) }
}

/**
 * `/api/transactions/get` is a single-transaction fetch, so nothing else has had a chance to
 * check the keys it carries. It reaches the user through transaction details and through a
 * quoted message, both of which render the decoded text as the counterparty's words.
 */
describe('direct transaction fetch key binding', () => {
  it('accepts the counterparty key when it derives the address it is attributed to', () => {
    expect(getVerifiedCounterpartyPublicKey(incoming(), MY_ADDRESS)).toBe(PARTNER_KEY)
  })

  it('rejects a substituted sender key on an incoming transaction', () => {
    expect(() =>
      getVerifiedCounterpartyPublicKey(incoming({ senderPublicKey: HOSTILE_KEY }), MY_ADDRESS)
    ).toThrow(/does not derive the address/)
  })

  it('rejects a substituted recipient key on an outgoing transaction', () => {
    const outgoing = incoming({
      senderId: MY_ADDRESS,
      senderPublicKey: MY_KEY,
      recipientId: PARTNER_ADDRESS,
      recipientPublicKey: HOSTILE_KEY
    })

    expect(() => getVerifiedCounterpartyPublicKey(outgoing, MY_ADDRESS)).toThrow(
      /does not derive the address/
    )
  })

  it('does not decode a chat message carrying an unbound key', () => {
    // The signature does not cover the recipient key, so a node can replace it
    const outgoing = {
      ...sign(
        incoming({
          senderId: MY_ADDRESS,
          senderPublicKey: MY_KEY,
          recipientId: PARTNER_ADDRESS
        }),
        MY_KEYPAIR
      ),
      recipientPublicKey: HOSTILE_KEY
    }

    expect(() => decodeTransaction(outgoing, MY_ADDRESS)).toThrow(/does not derive the address/)
  })

  it('refuses a transaction that is unsigned or signed by another key', () => {
    const { signature: _signature, ...unsigned } = sign(incoming(), PARTNER_KEYPAIR)
    const forged = sign(incoming({ senderPublicKey: HOSTILE_KEY }), makeKeypair(3))

    expect(() => decodeTransaction(unsigned, MY_ADDRESS)).toThrow(/Invalid transaction signature/)
    expect(() => decodeTransaction(forged, MY_ADDRESS)).toThrow(/Invalid transaction signature/)
  })

  it('leaves plain ADM transfers alone and strips node-injected local fields', () => {
    const transfer = sign(
      {
        type: 0,
        amount: 100,
        senderId: PARTNER_ADDRESS,
        senderPublicKey: PARTNER_KEY,
        recipientId: MY_ADDRESS
      },
      PARTNER_KEYPAIR
    )

    expect(decodeTransaction({ ...transfer, message: 'spoofed', i18n: true }, MY_ADDRESS)).toEqual({
      ...transfer,
      isInclusionCorroborated: false
    })
  })

  it('matches the address case-insensitively, as the rest of the API does', () => {
    const transaction = incoming({ recipientId: MY_ADDRESS.toLowerCase() })

    expect(getVerifiedCounterpartyPublicKey(transaction, MY_ADDRESS)).toBe(PARTNER_KEY)
  })
})
