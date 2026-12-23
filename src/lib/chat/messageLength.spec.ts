import { describe, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'

vi.mock('@/lib/nodes/ipfs/index', () => ({ ipfs: {} }))

import utils from '@/lib/adamant'
import { isMessageTooLong } from './messageLength'
import type { FileData } from '@/lib/files'

const NODE_LIMIT = 20480

describe('isMessageTooLong', () => {
  const { publicKey, secretKey } = nacl.sign.keyPair()
  const encryptedLength = (text: string) =>
    utils.encodeMessage(text, Buffer.from(publicKey), Buffer.from(secretKey)).message.length

  it.each([
    ['English', 'a', 10224],
    ['Russian', 'я', 5112],
    ['emojis', '🔥', 2556]
  ])('matches the limit of the nodes for a text in %s', (_name, character, maxCount) => {
    const longest = character.repeat(maxCount)
    expect(encryptedLength(longest)).toBeLessThanOrEqual(NODE_LIMIT)
    expect(isMessageTooLong({ message: longest })).toBe(false)

    const tooLong = character.repeat(maxCount + 1)
    expect(encryptedLength(tooLong)).toBeGreaterThan(NODE_LIMIT)
    expect(isMessageTooLong({ message: tooLong })).toBe(true)
  })

  it('counts what is sent along with a reply and files', () => {
    const message = 'a'.repeat(10200)
    const file = {
      cid: 'c'.repeat(59),
      encoded: { nonce: 'n'.repeat(48), binary: new Uint8Array() },
      file: new File([], 'photo.jpg', { type: 'image/jpeg' })
    } as unknown as FileData

    expect(isMessageTooLong({ message })).toBe(false)
    expect(isMessageTooLong({ message, replyToId: '1234567890' })).toBe(true)
    expect(isMessageTooLong({ message, files: [file] })).toBe(true)
    expect(isMessageTooLong({ message: '', files: [file] })).toBe(false)
  })
})
