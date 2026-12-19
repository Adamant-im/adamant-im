import ed2curve from 'ed2curve'
import nacl from 'tweetnacl/nacl-fast'
import { describe, expect, it } from 'vitest'

import adamant from './adamant'

// The 8 small-order Ed25519 points plus the two non-canonical encodings (y = p and y = p + 1).
// ed2curve accepts all of them and every one yields an all-zero X25519 shared secret.
const REJECTED_KEYS = [
  '0100000000000000000000000000000000000000000000000000000000000000', // identity
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', // order 2
  '0000000000000000000000000000000000000000000000000000000000000000', // order 4
  '0000000000000000000000000000000000000000000000000000000000000080', // order 4
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a', // order 8
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa', // order 8
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', // order 8
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85', // order 8
  `ed${'ff'.repeat(30)}7f`, // y = p
  `ee${'ff'.repeat(30)}7f` // y = p + 1
]

const WRONG_LENGTH_KEYS = ['00'.repeat(31), '00'.repeat(33)]

const REFUSAL = /Recipient public key is not a valid public key for encryption/

describe('adamant small-order public keys', () => {
  const sender = adamant.makeKeypair(Buffer.alloc(32, 7))
  const recipient = adamant.makeKeypair(Buffer.alloc(32, 8))
  const text = 'Confidential message 👋'
  const bytes = Uint8Array.from([0, 1, 127, 128, 254, 255])

  const nonce = new Uint8Array(24)
  // Payload an attacker can produce without any private key: the box key here is the hash of an
  // all-zero shared secret, which is what every rejected public key derives to. tweetnacl rejects
  // the cross-realm array jsdom's TextEncoder returns, so it is copied into a local Uint8Array.
  const forged = nacl.box(
    Uint8Array.from(new TextEncoder().encode('forged')),
    nonce,
    new Uint8Array(32),
    new Uint8Array(32).fill(1)
  )

  const asVariants = (key) => [key, Buffer.from(key, 'hex')]

  it.each(REJECTED_KEYS)('encodeMessage and encodeBinary refuse %s', (key) => {
    for (const variant of asVariants(key)) {
      expect(() => adamant.encodeMessage(text, variant, sender.privateKey)).toThrow(REFUSAL)
      expect(() => adamant.encodeBinary(bytes, variant, sender.privateKey)).toThrow(REFUSAL)
    }
  })

  it.each(REJECTED_KEYS)('decodeMessage and decodeBinary refuse %s', (key) => {
    for (const variant of asVariants(key)) {
      expect(adamant.decodeMessage(forged, variant, recipient.privateKey, nonce)).toBe('')
      expect(adamant.decodeBinary(forged, variant, recipient.privateKey, nonce)).toBeNull()
    }
  })

  it.each(WRONG_LENGTH_KEYS)('refuses a key that is not 32 bytes: %s', (key) => {
    for (const variant of asVariants(key)) {
      expect(() => adamant.encodeMessage(text, variant, sender.privateKey)).toThrow(REFUSAL)
      expect(() => adamant.encodeBinary(bytes, variant, sender.privateKey)).toThrow(REFUSAL)
      expect(adamant.decodeMessage(forged, variant, recipient.privateKey, nonce)).toBe('')
      expect(adamant.decodeBinary(forged, variant, recipient.privateKey, nonce)).toBeNull()
    }
  })

  it('refuses a public key that is not on the curve', () => {
    const key = Buffer.alloc(32)
    let coordinate = 2

    for (; coordinate < 256; coordinate++) {
      key[0] = coordinate
      if (!ed2curve.convertPublicKey(key)) break
    }

    expect(coordinate).toBeLessThan(256)
    expect(() => adamant.encodeMessage(text, key, sender.privateKey)).toThrow(REFUSAL)
    expect(() => adamant.encodeBinary(bytes, key, sender.privateKey)).toThrow(REFUSAL)
    expect(adamant.decodeMessage(forged, key, recipient.privateKey, nonce)).toBe('')
    expect(adamant.decodeBinary(forged, key, recipient.privateKey, nonce)).toBeNull()
  })

  it('keeps the round trip for valid key pairs', () => {
    const encoded = adamant.encodeMessage(text, recipient.publicKey, sender.privateKey)

    expect(
      adamant.decodeMessage(encoded.message, sender.publicKey, recipient.privateKey, encoded.nonce)
    ).toBe(text)

    const encodedBinary = adamant.encodeBinary(bytes, recipient.publicKey, sender.privateKey)

    expect(
      adamant.decodeBinary(
        encodedBinary.binary,
        sender.publicKey,
        recipient.privateKey,
        encodedBinary.nonce
      )
    ).toEqual(bytes)
  })
})
