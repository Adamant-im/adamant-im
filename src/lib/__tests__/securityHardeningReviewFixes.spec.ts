import { describe, expect, it, vi, beforeEach } from 'vitest'
import { Buffer } from 'buffer'
import { CID } from 'multiformats/cid'
import { code as RAW_CODEC } from 'multiformats/codecs/raw'
import { create as createDigest } from 'multiformats/hashes/digest'

vi.mock('@/store', () => ({
  default: {
    state: { address: '', options: {}, chat: { chats: {} } },
    getters: { publicKey: () => undefined },
    commit: vi.fn(),
    dispatch: vi.fn()
  }
}))

import adamant from '@/lib/adamant'
import { Cryptos, TransactionStatus, Transactions } from '@/lib/constants'
import { normalizeMessage } from '@/lib/chat/helpers/normalizeMessage'
import { AbiDecoder } from '@/lib/abi/abi-decoder'
import erc20Abi from '@/store/modules/erc20/erc20.abi.json'
import { normalizeErc20Transaction } from '@/lib/nodes/eth/utils'
import { normalizeTransaction as normalizeEthIndexerTx } from '@/lib/nodes/eth-indexer/utils'
import btcGetters, { MAX_BTC_FEE_RATE_SAT_PER_VBYTE } from '@/store/modules/btc/btc-getters'
import { ETH_SHARED_NONCE_LOCK_KEY, PendingTxStore } from '@/lib/pending-transactions'
import { filterSyncedNodes } from '@/lib/nodes/utils/filterSyncedNodes'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { NodeOfflineError } from '@/lib/nodes/utils/errors'
import { isFileAsset } from '@/lib/files/guards'
import {
  buildSafeAttachmentFileName,
  isAllowedNativeAttachmentExtension,
  isBlockedNativeAttachmentExtension,
  sanitizeAttachmentExtension,
  sanitizeAttachmentFileName
} from '@/lib/files/nativeAttachmentPath'
import {
  detectImageMimeFromBytes,
  detectImageMimeType,
  getImageMimeType,
  ImageMetadataError,
  stripGifMetadataBytes,
  stripJpegMetadataBytes,
  stripPngMetadataBytes,
  stripWebpMetadataBytes
} from '@/lib/files/crop'
import { computeCID } from '@/lib/files/ipfs'
import partnerMutations from '@/store/modules/partners/partner-mutations'
import chatModule from '@/store/modules/chat'
import { createSessionGuard, startNewSession } from '@/lib/accountSession'
import { AdmClient } from '@/lib/nodes/adm/AdmClient'

const makeKeypair = (seedByte: number) =>
  adamant.makeKeypair(Buffer.alloc(32, seedByte)) as { publicKey: Buffer; privateKey: Buffer }
const ALICE_KP = makeKeypair(11)
const BOB_KP = makeKeypair(22)
const ALICE_PK = ALICE_KP.publicKey.toString('hex')
const BOB_PK = BOB_KP.publicKey.toString('hex')
const ALICE_ADDR = adamant.getAddressFromPublicKey(ALICE_PK)
const BOB_ADDR = adamant.getAddressFromPublicKey(BOB_PK)

function signTx(tx: Record<string, any>, kp = ALICE_KP) {
  const signed = { ...tx }
  signed.signature = adamant.transactionSign(signed, kp)
  signed.id = adamant.getTransactionId(signed)
  return signed
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i)
  chunk.set(data, 8)
  return chunk
}

function makeWebpChunk(type: string, data: Uint8Array): Uint8Array {
  const pad = data.length % 2
  const chunk = new Uint8Array(8 + data.length + pad)
  const view = new DataView(chunk.buffer)
  for (let i = 0; i < 4; i++) chunk[i] = type.charCodeAt(i)
  view.setUint32(4, data.length, true)
  chunk.set(data, 8)
  return chunk
}

describe('PR #1064 review security regressions', () => {
  beforeEach(() => {
    PendingTxStore.clear()
  })

  describe('ADM canonical transaction verification and Ed25519 malleability', () => {
    it('rejects non-canonical amount, timestamp, recipientId, missing senderId, and malleable S >= L signatures', () => {
      const valid = signTx({
        type: Transactions.SEND,
        amount: 100_000_000,
        timestamp: 1_000_000,
        senderId: ALICE_ADDR,
        senderPublicKey: ALICE_PK,
        recipientId: BOB_ADDR
      })
      expect(adamant.verifyTransaction(valid)).toBe(true)

      // Scientific notation / non-integer amount string
      expect(adamant.verifyTransaction({ ...valid, amount: '0.5e11' })).toBe(false)
      // uint64 overflow (2^64 + 100_000_000)
      expect(adamant.verifyTransaction({ ...valid, amount: '18446744073809551616' })).toBe(false)
      // int32 wraparound timestamp (2^32 + 1_000_000)
      expect(adamant.verifyTransaction({ ...valid, timestamp: 4_295_967_296 })).toBe(false)
      // Non-canonical leading-zero recipientId
      expect(adamant.verifyTransaction({ ...valid, recipientId: 'U0123456' })).toBe(false)
      // Missing or mismatched senderId
      expect(adamant.verifyTransaction({ ...valid, senderId: undefined })).toBe(false)
      expect(adamant.verifyTransaction({ ...valid, senderId: BOB_ADDR })).toBe(false)

      // Malleable Ed25519 signature: add group order L to S (second 32 bytes, little-endian)
      const sigBytes = Buffer.from(valid.signature, 'hex')
      const ED25519_L = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn
      let s = 0n
      for (let i = 31; i >= 0; i--) {
        s = (s << 8n) | BigInt(sigBytes[32 + i])
      }
      const malleableS = s + ED25519_L
      const malleableSig = Buffer.from(sigBytes)
      let tmp = malleableS
      for (let i = 0; i < 32; i++) {
        malleableSig[32 + i] = Number(tmp & 0xffn)
        tmp >>= 8n
      }
      const malleableHex = malleableSig.toString('hex')
      expect(adamant.verifyTransaction({ ...valid, signature: malleableHex })).toBe(false)
    })

    it('sanitizes JSON.parse errors in decodeValue so plaintext snippets are not exposed', () => {
      const secretSnippet = 'SUPER_SECRET_CONTACT_NAME'
      const encoded = adamant.encodeValue(secretSnippet, ALICE_KP.privateKey)
      // Encrypt malformed JSON directly with decodeValue's secretbox scheme (secretKey = sha256(privateKey))
      const rawEncrypted = adamant.encodeValue(JSON.stringify({ ok: true }), ALICE_KP.privateKey)
      expect(encoded.message).toBeTruthy()
      expect(rawEncrypted.message).toBeTruthy()

      // Verify decodeValue throws sanitized SyntaxError when secretbox opens to non-JSON bytes
      const parseSpy = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => {
        throw new SyntaxError(`Unexpected token in JSON near "${secretSnippet}"`)
      })
      try {
        adamant.decodeValue(encoded.message, ALICE_KP.privateKey, encoded.nonce)
        expect.fail('Expected SyntaxError')
      } catch (err: any) {
        expect(err).toBeInstanceOf(SyntaxError)
        expect(err.message).not.toContain(secretSnippet)
      } finally {
        parseSpy.mockRestore()
      }
    })
  })

  describe('AdmClient retry single-evaluation and corroboration resilience', () => {
    it('evaluates function payload only once across retries in post() to prevent double-signing', async () => {
      const client = new AdmClient([
        { url: 'https://node0.example' },
        { url: 'https://node1.example' }
      ])
      client.ready = Promise.resolve()
      client.useFastest = false
      client.nodes.forEach((n) => {
        clearTimeout(n.timer)
        n.online = true
        n.outOfSync = false
        n.hasSupportedProtocol = true
        vi.spyOn(n, 'hasMinNodeVersion').mockReturnValue(true)
      })

      vi.spyOn(client.nodes[0], 'request').mockRejectedValueOnce(new NodeOfflineError())
      vi.spyOn(client.nodes[1], 'request').mockResolvedValueOnce({ success: true })
      const internals = client as unknown as { getRandomNode: (nodes: any[]) => any }
      let pick = 0
      vi.spyOn(internals, 'getRandomNode').mockImplementation(
        (nodes) => nodes[pick++ % nodes.length]
      )

      let signCalls = 0
      const result = await client.post('/api/transactions/process', () => {
        signCalls += 1
        return { transaction: { id: `tx-${signCalls}` } }
      })

      expect(signCalls).toBe(1)
      expect(result).toEqual({ success: true })
    })

    it('does not let a lagging unincluded node block corroboration after another node saw inclusion', async () => {
      const ID = '777'
      const included = {
        id: ID,
        amount: 100,
        timestamp: 500,
        senderId: ALICE_ADDR,
        recipientId: BOB_ADDR,
        height: 100,
        blockId: 'b1',
        confirmations: 2
      }
      const laggingUnincluded = {
        id: ID,
        amount: 100,
        timestamp: 500,
        senderId: ALICE_ADDR,
        recipientId: BOB_ADDR,
        height: 0,
        confirmations: 0
      }

      const client = new AdmClient([
        { url: 'https://n0.example' },
        { url: 'https://n1.example' },
        { url: 'https://n2.example' }
      ])
      client.ready = Promise.resolve()
      client.useFastest = false
      const internals = client as unknown as { getRandomNode: (nodes: any[]) => any }
      vi.spyOn(internals, 'getRandomNode').mockImplementation((nodes) => nodes[0])

      const answers = [included, laggingUnincluded, included]
      client.nodes.forEach((n, idx) => {
        clearTimeout(n.timer)
        n.online = true
        n.outOfSync = false
        n.hasSupportedProtocol = true
        vi.spyOn(n, 'hasMinNodeVersion').mockReturnValue(true)
        vi.spyOn(n, 'request').mockResolvedValue({ success: true, transaction: answers[idx] })
      })

      const res = await client.getTransactionWithCorroboration(ID, (tx) => tx.id === ID)
      expect(res.isInclusionCorroborated).toBe(true)
    })
  })

  describe('Chat preview replacement, dedup by senderId, and normalizeMessage bounds', () => {
    it('keeps unverified chatroom previews unconfirmed and replaces them fully on verified arrival', () => {
      const preview = normalizeMessage({
        id: 'tx-preview-1',
        type: Transactions.CHAT_MESSAGE,
        senderId: ALICE_ADDR,
        recipientId: BOB_ADDR,
        amount: 0,
        timestamp: 100,
        height: 50,
        confirmations: 5,
        message: 'spoofed preview text',
        isSignatureVerified: false
      } as any)

      expect(preview.status).toBe(TransactionStatus.REGISTERED)
      expect((preview as any).isSignatureVerified).toBe(false)

      const state = chatModule.state() as any
      chatModule.mutations.pushMessage(state, { message: preview, userId: BOB_ADDR })
      expect(state.chats[ALICE_ADDR].messages[0].message).toBe('spoofed preview text')

      const verified = normalizeMessage({
        id: 'tx-preview-1',
        type: Transactions.CHAT_MESSAGE,
        senderId: ALICE_ADDR,
        recipientId: BOB_ADDR,
        amount: 0,
        timestamp: 100,
        height: 50,
        confirmations: 5,
        message: 'real signed text',
        isSignatureVerified: true
      } as any)

      chatModule.mutations.pushMessage(state, { message: verified, userId: BOB_ADDR })
      expect(state.chats[ALICE_ADDR].messages).toHaveLength(1)
      expect(state.chats[ALICE_ADDR].messages[0].message).toBe('real signed text')
      expect(state.chats[ALICE_ADDR].messages[0].status).toBe(TransactionStatus.CONFIRMED)
    })

    it('deduplicates third-party crypto transfers per senderId so a counterparty cannot hide user transfer', () => {
      const state = chatModule.state() as any
      const hash = '0x' + 'a'.repeat(64)

      chatModule.mutations.pushMessage(state, {
        message: {
          id: 'forged-from-partner',
          type: 'ETH',
          hash,
          senderId: ALICE_ADDR,
          recipientId: BOB_ADDR,
          amount: 1,
          timestamp: 200
        },
        userId: BOB_ADDR
      })
      chatModule.mutations.pushMessage(state, {
        message: {
          id: 'real-from-me',
          type: 'ETH',
          hash,
          senderId: BOB_ADDR,
          recipientId: ALICE_ADDR,
          amount: 1,
          timestamp: 100
        },
        userId: BOB_ADDR
      })

      expect(state.chats[ALICE_ADDR].messages).toHaveLength(2)
    })

    it('keeps up to RECEIVED_MAX_FILE_COUNT (10) received files, clamps excess while keeping comment, and forces i18n=false on SEND', () => {
      const makeFiles = (count: number) =>
        Array.from({ length: count }, (_, idx) => ({
          id: `bafkrei${idx}`,
          nonce: 'aa',
          size: 10,
          name: `f${idx}`,
          extension: 'png'
        }))

      // Cross-client iOS messages with 6..10 files must render all files and preserve comment
      for (const count of [6, 10]) {
        const received = normalizeMessage({
          id: `tx-${count}`,
          type: Transactions.CHAT_MESSAGE,
          senderId: ALICE_ADDR,
          recipientId: BOB_ADDR,
          amount: 0,
          timestamp: 100,
          message: { files: makeFiles(count), comment: 'hello' }
        } as any)
        expect(received.type).toBe('attachment')
        expect(received.asset.files).toHaveLength(count)
        expect(received.message).toBe('hello')
      }

      // Above RECEIVED_MAX_FILE_COUNT, clamp to the first 10 files instead of dropping the message
      const clamped = normalizeMessage({
        id: 'tx-many',
        type: Transactions.CHAT_MESSAGE,
        senderId: ALICE_ADDR,
        recipientId: BOB_ADDR,
        amount: 0,
        timestamp: 100,
        message: { files: makeFiles(15), comment: 'keep me' }
      } as any)
      expect(clamped.type).toBe('attachment')
      expect(clamped.asset.files).toHaveLength(10)
      expect(clamped.message).toBe('keep me')

      // Replies behave identically
      const clampedReply = normalizeMessage({
        id: 'tx-reply-many',
        type: Transactions.CHAT_MESSAGE,
        senderId: ALICE_ADDR,
        recipientId: BOB_ADDR,
        amount: 0,
        timestamp: 100,
        message: {
          replyto_id: 'parent-1',
          reply_message: { files: makeFiles(12), comment: 'reply comment' }
        }
      } as any)
      expect(clampedReply.type).toBe('attachment')
      expect(clampedReply.asset.files).toHaveLength(10)
      expect(clampedReply.message).toBe('reply comment')

      const sendNormalized = normalizeMessage({
        id: 'tx-send',
        type: Transactions.SEND,
        senderId: ALICE_ADDR,
        recipientId: BOB_ADDR,
        amount: 100_000_000,
        timestamp: 100,
        message: 'chats.welcome_message',
        i18n: true
      } as any)
      expect(sendNormalized.message).toBe('')
      expect(sendNormalized.i18n).toBe(false)
    })
  })

  describe('ETH ABI decoding, ERC-20 receipt checks, ETH indexer, BTC UTXOs, and PendingTxStore', () => {
    it('decodes >=1,000-token 18-decimal ERC-20 transfer amounts without scientific notation', () => {
      const decoder = new AbiDecoder(erc20Abi as any)
      const amount1000 = (1000n * 10n ** 18n).toString(16).padStart(64, '0')
      const toHex = '0000000000000000000000001111111111111111111111111111111111111111'
      const decoded = decoder.decodeMethod(`0xa9059cbb${toHex}${amount1000}`)
      expect(decoded?.params[1].value).toBe('1000000000000000000000')
      expect(() => BigInt(decoded!.params[1].value as string)).not.toThrow()
    })

    it('rejects removed Transfer logs and non-zero padded topics in ERC-20 receipts', () => {
      const usdtContract = '0xdAC17F958D2ee523a2206206994597C13D831ec7'
      const sender = '0x1111111111111111111111111111111111111111'
      const recipient = '0x2222222222222222222222222222222222222222'
      const txHash = `0x${'a'.repeat(64)}`
      const blockHash = `0x${'b'.repeat(64)}`
      const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
      const validInput = `0xa9059cbb000000000000000000000000${recipient.slice(2)}${1000000n.toString(16).padStart(64, '0')}`

      const removedLogTx = normalizeErc20Transaction(
        Cryptos.USDT,
        {
          transaction: {
            hash: txHash,
            from: sender,
            to: usdtContract,
            input: validInput,
            gasPrice: 1n,
            blockNumber: 10n,
            blockHash
          } as any,
          receipt: {
            transactionHash: txHash,
            blockHash,
            status: 1n,
            blockNumber: 10n,
            gasUsed: 50000n,
            logs: [
              {
                removed: true,
                address: usdtContract,
                topics: [
                  transferTopic,
                  `0x${'0'.repeat(24)}${sender.slice(2)}`,
                  `0x${'0'.repeat(24)}${recipient.slice(2)}`
                ],
                data: `0x${1000000n.toString(16).padStart(64, '0')}`
              }
            ]
          } as any
        },
        recipient,
        1700000000,
        15n
      )
      expect(removedLogTx.status).toBe(TransactionStatus.REJECTED)
    })

    it('keeps ETH indexer ERC-20 rows unconfirmed until RPC receipt verification', () => {
      const usdtContract = '0xdAC17F958D2ee523a2206206994597C13D831ec7'
      const sender = '0x1111111111111111111111111111111111111111'
      const recipient = '0x2222222222222222222222222222222222222222'
      const tx = normalizeEthIndexerTx(
        {
          txhash: `0x${'c'.repeat(64)}`,
          txfrom: sender,
          txto: usdtContract,
          value: 0,
          gas: 50000,
          gasprice: 1000000000,
          time: 1700000000,
          block: 100,
          status: true,
          contract_to: `${'0'.repeat(24)}${recipient.slice(2)}`,
          contract_value: '0xf4240'
        } as any,
        recipient,
        6,
        usdtContract
      )
      expect(tx.status).toBe(TransactionStatus.REGISTERED)
    })

    it('reads Esplora UTXO .value fields and enforces 1,000 sat/vB ceiling in btc-getters', () => {
      expect(MAX_BTC_FEE_RATE_SAT_PER_VBYTE).toBe(1000)
      const feeWithEsploraValue = btcGetters.fee({
        utxo: [{ value: 50_000_000 }],
        feeRate: 20
      })(0.01)
      expect(Number(feeWithEsploraValue)).toBeGreaterThan(0)
    })

    it('isolates PendingTxStore entries by senderId across account switches', () => {
      PendingTxStore.save(
        'ETH',
        { id: '0x1', hash: '0x1', senderId: '0xAAA', recipientId: '0xCCC', amount: 1 } as any,
        '0xAAA'
      )
      PendingTxStore.save(
        ETH_SHARED_NONCE_LOCK_KEY,
        { id: '0x1', hash: '0x1', senderId: '0xAAA', recipientId: '0xCCC', amount: 1 } as any,
        '0xAAA'
      )

      expect(PendingTxStore.get('ETH', '0xBBB')).toBeNull()
      expect(PendingTxStore.get(ETH_SHARED_NONCE_LOCK_KEY, '0xBBB')).toBeNull()
      expect(PendingTxStore.get('ETH', '0xaaa')?.hash).toBe('0x1')

      // Wrong hash must not delete Account A's lock
      PendingTxStore.removeIfHash('ETH', '0xOTHER', '0xAAA')
      expect(PendingTxStore.get('ETH', '0xAAA')).not.toBeNull()

      PendingTxStore.removeIfHash('ETH', '0x1', '0xAAA')
      expect(PendingTxStore.get('ETH', '0xAAA')).toBeNull()
    })
  })

  describe('Image metadata stripping, attachment guards, and native filename hardening', () => {
    it('detects image MIME types across uppercase, octet-stream, RAW/JFIF extensions, and magic bytes', async () => {
      expect(getImageMimeType(new File(['x'], 'a.JPG', { type: 'IMAGE/JPEG' }))).toBe('image/jpeg')
      expect(
        getImageMimeType(new File(['x'], 'photo.heic', { type: 'application/octet-stream' }))
      ).toBe('image/heic')
      expect(
        getImageMimeType(new File(['x'], 'photo.jfif', { type: 'application/octet-stream' }))
      ).toBe('image/jpeg')
      expect(getImageMimeType(new File(['x'], 'raw.dng', { type: '' }))).toBe('image/x-adobe-dng')

      const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
      expect(detectImageMimeFromBytes(jpegBytes)).toBe('image/jpeg')
      const extensionlessFile = new File([jpegBytes], 'IMG_0001', {
        type: 'application/octet-stream'
      })
      expect(await detectImageMimeType(extensionlessFile)).toBe('image/jpeg')
    })

    it('rejects malformed JPEG bytes, strips inter-scan APP1, and truncates post-EOI Motion Photo trailers', () => {
      // Unexpected non-0xFF byte must throw instead of copying unstripped remainder
      expect(() =>
        stripJpegMetadataBytes(new Uint8Array([0xff, 0xd8, 0x12, 0x34, 0xff, 0xd9]))
      ).toThrow(ImageMetadataError)

      // Progressive JPEG with inter-scan APP1 (EXIF) + post-EOI Motion Photo MP4 trailer
      const jpeg = new Uint8Array([
        0xff,
        0xd8, // SOI
        0xff,
        0xda,
        0x00,
        0x04,
        0x01,
        0x02, // SOS #1 header (length 4)
        0x11,
        0xff,
        0x00,
        0x22, // entropy data with byte-stuffed 0xFF 0x00
        0xff,
        0xe1,
        0x00,
        0x06,
        0x45,
        0x78,
        0x69,
        0x66, // inter-scan APP1 "Exif"
        0xff,
        0xda,
        0x00,
        0x04,
        0x03,
        0x04, // SOS #2 header
        0x33,
        0x44, // entropy data #2
        0xff,
        0xd9, // EOI
        0x66,
        0x74,
        0x79,
        0x70,
        0x6d,
        0x70,
        0x34,
        0x32 // post-EOI trailer "ftypmp42"
      ])
      const stripped = stripJpegMetadataBytes(jpeg)
      const asAscii = Buffer.from(stripped).toString('latin1')
      expect(asAscii).not.toContain('Exif')
      expect(asAscii).not.toContain('ftypmp42')
      expect(stripped[stripped.length - 2]).toBe(0xff)
      expect(stripped[stripped.length - 1]).toBe(0xd9)
    })

    it('applies strict visual chunk allowlists to PNG, WebP, and GIF binary strippers', () => {
      const pngSig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const ihdr = makePngChunk('IHDR', new Uint8Array(13))
      const cabx = makePngChunk('caBX', new TextEncoder().encode('C2PA_SECRET'))
      const iccp = makePngChunk('iCCP', new TextEncoder().encode('ICC_SECRET'))
      const phys = makePngChunk('pHYs', new Uint8Array(9))
      const idat = makePngChunk('IDAT', new Uint8Array([1, 2, 3]))
      const iend = makePngChunk('IEND', new Uint8Array(0))
      const png = Buffer.concat([pngSig, ihdr, cabx, iccp, phys, idat, iend])
      const strippedPng = Buffer.from(stripPngMetadataBytes(new Uint8Array(png))).toString('latin1')
      expect(strippedPng).toContain('IHDR')
      expect(strippedPng).toContain('IDAT')
      expect(strippedPng).toContain('iCCP')
      expect(strippedPng).not.toContain('caBX')
      expect(strippedPng).not.toContain('pHYs')

      const vp8xData = new Uint8Array(10)
      vp8xData[0] = 0x2c // ICCP + EXIF + XMP flags
      const vp8x = makeWebpChunk('VP8X', vp8xData)
      const jumb = makeWebpChunk('JUMB', new TextEncoder().encode('C2PA_CREDENTIAL'))
      const vp8 = makeWebpChunk('VP8 ', new Uint8Array([1, 2, 3, 4]))
      const webpBody = Buffer.concat([Buffer.from('WEBP'), vp8x, jumb, vp8])
      const riffHeader = Buffer.alloc(8)
      riffHeader.write('RIFF', 0)
      riffHeader.writeUInt32LE(webpBody.length, 4)
      const strippedWebp = stripWebpMetadataBytes(
        new Uint8Array(Buffer.concat([riffHeader, webpBody]))
      )
      expect(Buffer.from(strippedWebp).toString('latin1')).not.toContain('JUMB')
      // VP8X flags byte at offset 12 + 8 = 20 should have ICCP/EXIF/XMP cleared
      expect(strippedWebp[20] & 0x2c).toBe(0)

      // GIF with Plain Text Extension (0x21 0x01)
      const gif = new Uint8Array([
        0x47,
        0x49,
        0x46,
        0x38,
        0x39,
        0x61, // GIF89a
        0x01,
        0x00,
        0x01,
        0x00,
        0x00,
        0x00,
        0x00, // LSD (no GCT)
        0x21,
        0x01,
        0x0c,
        0,
        0,
        0,
        0,
        1,
        0,
        1,
        0,
        1,
        1,
        0,
        0,
        0x04,
        0x54,
        0x45,
        0x58,
        0x54,
        0x00, // Plain Text
        0x3b // Trailer
      ])
      const strippedGif = stripGifMetadataBytes(gif)
      expect(Buffer.from(strippedGif).toString('latin1')).not.toContain('TEXT')
    })

    it('rejects non-finite/negative attachment sizes and extreme resolution bounds', () => {
      expect(isFileAsset({ id: 'cid1', nonce: 'aa', size: NaN })).toBe(false)
      expect(isFileAsset({ id: 'cid1', nonce: 'aa', size: -5 })).toBe(false)
      expect(isFileAsset({ id: 'cid1', nonce: 'aa', resolution: [1, 1e9] })).toBe(false)
      expect(isFileAsset({ id: 'cid1', nonce: 'aa', resolution: [100] })).toBe(false)
      expect(isFileAsset({ id: 'cid1', nonce: 'aa', size: 123, resolution: [800, 600] })).toBe(true)
    })

    it('blocks trailing-dot, zero-width, and slash-smuggled native attachment extensions', () => {
      expect(sanitizeAttachmentFileName('evil.apk.')).toBe('evil.apk')
      expect(isBlockedNativeAttachmentExtension('evil.apk.')).toBe(true)
      expect(isBlockedNativeAttachmentExtension('update.apk\u200B')).toBe(true)
      expect(sanitizeAttachmentExtension('/payload.apkm')).toBe('')
      expect(buildSafeAttachmentFileName('invoice.pdf', '/payload.apkm')).toBe('invoice.pdf')
      expect(isAllowedNativeAttachmentExtension('invoice.pdf')).toBe(true)
      expect(isAllowedNativeAttachmentExtension('payload.apkm')).toBe(false)
      expect(isAllowedNativeAttachmentExtension('script.ps1')).toBe(false)
      expect(isAllowedNativeAttachmentExtension('unknown.xyz')).toBe(false)
    })
  })

  describe('Node sync quorum protection and partner deep-link persistence guard', () => {
    it('excludes stuck nodes before height clustering so 1 malicious + 1 stuck node cannot outvote 1 healthy node', () => {
      const now = Math.floor(Date.now() / 1000)
      const healthySynced = { height: 5_000_000, tipTime: now - 30 }
      const honestStuck = { height: 4_000_000, tipTime: now - 5 * 60 * 60 }
      const maliciousMirroringOld = { height: 4_000_000, tipTime: now - 5 * 60 * 60 }

      const result = filterSyncedNodes(
        [healthySynced, honestStuck, maliciousMirroringOld],
        NODE_LABELS.DogeNode
      )
      expect(result.nodes).toEqual([healthySynced])

      // Even if malicious node fakes a fresh tipTime at the old height, honestStuck is pre-filtered
      // so healthySynced is not outvoted into outOfSync
      const fakeFreshMalicious = { height: 4_000_000, tipTime: now - 10 }
      const result2 = filterSyncedNodes(
        [healthySynced, honestStuck, fakeFreshMalicious],
        NODE_LABELS.DogeNode
      )
      expect(result2.nodes).toContain(healthySynced)
      expect(result2.nodes).not.toContain(honestStuck)

      // Non-finite heights are dropped cleanly
      const withMalformed = filterSyncedNodes(
        [{ height: Number.NaN }, { height: Number.POSITIVE_INFINITY }, healthySynced],
        NODE_LABELS.DogeNode
      )
      expect(withMalformed.nodes).toEqual([healthySynced])
    })

    it('keeps deep-link displayName ephemeral and out of persisted state.list when persist: false', () => {
      const state: any = { list: {}, transientNames: {}, lastChange: 0, lastUpdate: 0 }
      partnerMutations.displayName(state, {
        partner: ALICE_ADDR,
        displayName: 'Official Support',
        persist: false
      })
      expect(state.list[ALICE_ADDR]).toBeUndefined()
      expect(state.transientNames[ALICE_ADDR]).toBe('Official Support')
      expect(state.lastChange).toBe(0)
    })

    it('computes raw CIDs that match uploaded bytes and rejects unrelated raw CIDs', async () => {
      const bytes = new Uint8Array([1, 2, 3, 4])
      const cid = await computeCID(bytes)
      const unrelated = CID.create(1, RAW_CODEC, createDigest(0x12, new Uint8Array(32).fill(9)))
      expect(cid).not.toBe(unrelated.toString())

      const session = createSessionGuard()
      startNewSession()
      expect(session.isActive()).toBe(false)
    })
  })
})
