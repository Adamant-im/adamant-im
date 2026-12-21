import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'

vi.mock('@/store', () => ({ default: { state: { options: {} }, getters: {}, commit: vi.fn() } }))

import { EthClient } from '@/lib/nodes/eth/EthClient'
import { DashClient } from '@/lib/nodes/dash/DashClient'
import { DashNode } from '@/lib/nodes/dash/DashNode'
import { TransactionNotFound } from '@/lib/nodes/utils/errors'
import { formatSendTxError } from '@/lib/txVerify'
import { PendingTxStore } from '@/lib/pending-transactions'
import {
  cropImage,
  extractExifOrientationFromApp1,
  ImageMetadataError,
  isCanvasPixelExportTrusted,
  resetCanvasTrustCache,
  stripImageMetadata,
  stripJpegMetadataBytes,
  stripPngMetadataBytes,
  stripWebpMetadataBytes
} from '@/lib/files/crop'
import { normalizeMessage } from '@/lib/chat/helpers/normalizeMessage'
import adamant from '@/lib/adamant'
import { Transactions } from '@/lib/constants'

function buildJpegWithExifOrientation(orientation: number, littleEndian = false): Uint8Array {
  // Construct an APP1 EXIF segment containing orientation + identifying Make/GPS/Comment strings
  const makeStr = 'iPhone 16 Pro\0'
  const gpsStr = 'GPS_SECRET_37.7749N\0'
  const tiffLen = 8 + 2 + 24 + 4 + makeStr.length + gpsStr.length
  const app1Payload = new Uint8Array(6 + tiffLen)
  app1Payload.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 0) // Exif\0\0
  const view = new DataView(app1Payload.buffer, 6, tiffLen)
  if (littleEndian) {
    app1Payload.set([0x49, 0x49], 6) // "II"
  } else {
    app1Payload.set([0x4d, 0x4d], 6) // "MM"
  }
  view.setUint16(2, 42, littleEndian)
  view.setUint32(4, 8, littleEndian) // IFD0 offset = 8
  view.setUint16(8, 2, littleEndian) // 2 entries

  // Entry 0: Make (0x010f) pointing to camera string
  const makeOffset = 8 + 2 + 24 + 4
  view.setUint16(10, 0x010f, littleEndian)
  view.setUint16(12, 2, littleEndian) // ASCII
  view.setUint32(14, makeStr.length, littleEndian)
  view.setUint32(18, makeOffset, littleEndian)

  // Entry 1: Orientation (0x0112) = orientation
  view.setUint16(22, 0x0112, littleEndian)
  view.setUint16(24, 3, littleEndian) // SHORT
  view.setUint32(26, 1, littleEndian)
  view.setUint16(30, orientation, littleEndian)

  view.setUint32(34, 0, littleEndian) // next IFD = 0
  app1Payload.set(
    Array.from(makeStr).map((c) => c.charCodeAt(0)),
    6 + makeOffset
  )
  app1Payload.set(
    Array.from(gpsStr).map((c) => c.charCodeAt(0)),
    6 + makeOffset + makeStr.length
  )

  const app1Len = app1Payload.length + 2
  const comment = new TextEncoder().encode('SECRET_COMMENT')
  const comLen = comment.length + 2
  const trailer = new TextEncoder().encode('MOTION_PHOTO_TRAILER')

  const parts = [
    new Uint8Array([0xff, 0xd8]), // SOI
    new Uint8Array([0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]), // minimal APP0
    new Uint8Array([0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff]),
    app1Payload,
    new Uint8Array([0xff, 0xfe, (comLen >> 8) & 0xff, comLen & 0xff]),
    comment,
    new Uint8Array([0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0xaa, 0xbb]), // SOS + scan data
    new Uint8Array([0xff, 0xd9]), // EOI
    trailer
  ]

  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(total)
  let pos = 0
  for (const part of parts) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

function buildMinimalPngWithTextChunk(): Uint8Array {
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    new DataView(out.buffer).setUint32(0, data.length, false)
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
    out.set(data, 8)
    return out
  }
  const ihdr = chunk('IHDR', new Uint8Array(13))
  const text = chunk('tEXt', new TextEncoder().encode('Author\0SECRET_USER'))
  const idat = chunk('IDAT', new Uint8Array([1, 2, 3, 4]))
  const iend = chunk('IEND', new Uint8Array(0))
  const out = new Uint8Array(
    signature.length + ihdr.length + text.length + idat.length + iend.length
  )
  let pos = 0
  for (const part of [signature, ihdr, text, idat, iend]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

describe('PR #1064 Round 3 regressions', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    resetCanvasTrustCache()
  })

  describe('Real EthClient PromiEvent transport rejections and non-JSON-RPC responses (#1)', () => {
    it('settles EthClient.sendSignedTransaction when PromiEvent rejects without emitting error', async () => {
      const client = new EthClient([])
      const fakePromiEvent: any = new EventEmitter()
      let rejectPromi!: (err: Error) => void
      const backingPromise = new Promise((_resolve, reject) => {
        rejectPromi = reject
      })
      fakePromiEvent.then = backingPromise.then.bind(backingPromise)
      fakePromiEvent.catch = backingPromise.catch.bind(backingPromise)

      vi.spyOn(client, 'getNodeClient').mockReturnValue({
        sendSignedTransaction: () => fakePromiEvent
      } as any)

      const sendPromise = client.sendSignedTransaction('0xraw')
      // Simulate web3 transport failure: rejects PromiEvent WITHOUT emitting `'error'`
      rejectPromi(new TypeError('fetch failed'))

      await expect(sendPromise).rejects.toThrow('fetch failed')
    })

    it('unblocks the shared ETH send queue after a transport drop and retains nonce on HTML 504 JSON parse errors', async () => {
      vi.resetModules()
      const ethClient = new EthClient([])
      let callIndex = 0

      vi.spyOn(ethClient, 'assertAnyNodeOnline').mockResolvedValue(undefined)
      vi.spyOn(ethClient, 'getNonce').mockResolvedValue(12n)
      vi.spyOn(ethClient, 'isTransactionFinalized').mockResolvedValue(false)
      vi.spyOn(ethClient, 'isTransactionKnown').mockResolvedValue(false)
      vi.spyOn(ethClient, 'getNodeClient').mockReturnValue({
        sendSignedTransaction: () => {
          callIndex += 1
          const promi: any = new EventEmitter()
          const p =
            callIndex === 1
              ? Promise.reject(
                  new SyntaxError('Unexpected token < in JSON at position 0') // 504 HTML gateway body
                )
              : Promise.resolve('0x2222')
          promi.then = p.then.bind(p)
          promi.catch = p.catch.bind(p)
          return promi
        }
      } as any)

      vi.doMock('@/lib/nodes/eth', () => ({ default: ethClient }))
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
          nonce: 12,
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

      // 1st send: 504 HTML page arrives as SyntaxError on PromiEvent without `'error'` event ->
      // must settle (not hang queue!) AND retain the ETH_SHARED_NONCE reservation
      await expect(
        actions.sendTokens(context, {
          address: '0x1111111111111111111111111111111111111111',
          amount: 1
        })
      ).rejects.toThrow(/Unexpected token/i)

      expect(PendingTxStore.get(ETH_SHARED_NONCE_LOCK_KEY, senderAddress)).not.toBeNull()

      // 2nd send on the same queue must settle immediately with PendingTransactionError instead of hanging
      await expect(
        actions.sendTokens(context, {
          address: '0x1111111111111111111111111111111111111111',
          amount: 1
        })
      ).rejects.toThrow(/pending/i)

      vi.doUnmock('@/lib/nodes/eth')
      vi.doUnmock('@/lib/nodes/adm')
      vi.doUnmock('@/lib/nodes/eth-indexer')
      vi.doUnmock('web3-eth-accounts')
      vi.doUnmock('@/store/modules/eth-base/eth-key-vault')
    })
  })

  describe('DASH HTTP 500 JSON-RPC errors through real DashClient, DashNode, and DashApi (#2)', () => {
    const makeHttp500RpcError = (code: number, message: string) =>
      Object.assign(new Error('Request failed with status code 500'), {
        isAxiosError: true,
        response: {
          status: 500,
          data: { result: null, error: { code, message }, id: null }
        }
      })

    it('keeps DASH nodes online on HTTP 500 JSON-RPC -5 in DashClient.getTransaction and throws TransactionNotFound', async () => {
      vi.spyOn(DashNode.prototype, 'startHealthcheck').mockImplementation(async function (
        this: DashNode
      ) {
        return this
      })
      const client = new DashClient([
        { url: 'https://dash1.example' },
        { url: 'https://dash2.example' }
      ])
      for (const node of client.nodes) {
        node.online = true
        node.active = true
        node.outOfSync = false
        node.startHealthcheck = vi.fn().mockResolvedValue(undefined)
        ;(node as any).client = {
          request: vi
            .fn()
            .mockRejectedValue(
              makeHttp500RpcError(-5, 'No such mempool or blockchain transaction.')
            )
        }
      }
      ;(client as any).ready = Promise.resolve()

      await expect(client.getTransaction('missing-txid', 'Xwallet')).rejects.toBeInstanceOf(
        TransactionNotFound
      )
      expect(client.nodes.every((n) => n.online)).toBe(true)
    })

    it('keeps DASH nodes online on HTTP 500 -26 dust + -5 lookup through DashApi and lets the next send succeed', async () => {
      vi.resetModules()
      vi.spyOn(DashNode.prototype, 'startHealthcheck').mockImplementation(async function (
        this: DashNode
      ) {
        return this
      })
      const realDashClient = new DashClient([
        { url: 'https://dash1.example' },
        { url: 'https://dash2.example' }
      ])
      ;(realDashClient as any).ready = Promise.resolve()

      let sendAttempts = 0
      const rpcPost = vi.fn((_url: string, body: { method: string; params: any[] }) => {
        if (body.method === 'sendrawtransaction') {
          sendAttempts += 1
          if (sendAttempts === 1) {
            return Promise.reject(makeHttp500RpcError(-26, 'dust'))
          }
          return Promise.resolve({ data: { result: 'dash-tx-second', error: null } })
        }
        if (body.method === 'getrawtransaction') {
          return Promise.reject(
            makeHttp500RpcError(-5, 'No such mempool or blockchain transaction.')
          )
        }
        return Promise.resolve({ data: { result: { balance: 100_000_000 }, error: null } })
      })

      for (const node of realDashClient.nodes) {
        node.online = true
        node.active = true
        node.outOfSync = false
        node.startHealthcheck = vi.fn().mockResolvedValue(undefined)
        ;(node as any).client = { post: rpcPost }
      }

      vi.doMock('@/lib/nodes/dash', () => ({
        dash: realDashClient,
        default: realDashClient,
        MAX_DASH_HISTORY_TX_IDS: 500,
        MAX_DASH_RPC_BATCH_SIZE: 50
      }))
      vi.doMock('@/lib/nodes', () => ({
        nodes: {
          adm: { assertAnyNodeOnline: vi.fn().mockResolvedValue(undefined) },
          dash: realDashClient
        }
      }))
      vi.doMock('@/lib/store-crypto-address', () => ({
        storeCryptoAddress: vi.fn(),
        validateStoredCryptoAddresses: vi.fn()
      }))

      const { default: DashApi } = await import('@/lib/bitcoin/dash-api')
      const { default: createBtcActions } =
        await import('@/store/modules/btc-base/btc-base-actions')

      class TestDashApi extends DashApi {
        createTransaction(_addr: string, amount: number) {
          return Promise.resolve({
            txid: amount < 0.001 ? 'dash-tx-dust' : 'dash-tx-second',
            hex: '00'
          })
        }
      }

      const actions: any = createBtcActions({ apiCtor: TestDashApi } as any)
      const context: any = {
        state: { crypto: 'DASH', address: '', transactions: {} },
        commit: vi.fn((mutation: string, payload: any) => {
          if (mutation === 'address') context.state.address = payload
        }),
        dispatch: vi.fn().mockResolvedValue(true)
      }
      actions.afterLogin.handler(context, 'dash real client test passphrase')

      let dustErr: any
      try {
        await actions.sendTokens(context, { address: 'Xdest', amount: 0.0001, fee: 0.0001 })
      } catch (err) {
        dustErr = err
      }

      expect(dustErr).toBeDefined()
      expect(dustErr.code).toBe('DASH_API')
      expect(dustErr.details).toEqual({ code: -26, message: 'dust' })
      expect(formatSendTxError(dustErr).errorMessage).toContain('[-26] dust')
      // Both nodes stay online and PendingTxStore reservation is cleared!
      expect(realDashClient.nodes.every((n) => n.online)).toBe(true)
      expect(PendingTxStore.get('DASH', context.state.address)).toBeNull()

      // Corrected second send succeeds immediately
      await expect(
        actions.sendTokens(context, { address: 'Xdest', amount: 0.05, fee: 0.0001 })
      ).resolves.toBe('dash-tx-second')
      expect(realDashClient.nodes.every((n) => n.online)).toBe(true)

      vi.doUnmock('@/lib/nodes/dash')
      vi.doUnmock('@/lib/nodes')
      vi.doUnmock('@/lib/store-crypto-address')
    })
  })

  describe('Undecryptable messages and payments in getChats and getChatRooms (#6)', () => {
    it('keeps undecryptable messages as unsupported placeholders and preserves ADM transfers without node-injected text', async () => {
      vi.resetModules()
      const alicePassphrase =
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
      const bobPassphrase =
        'legal winner thank year wave sausage worth useful legal winner thank yellow'
      const aliceKeypair: any = adamant.makeKeypair(adamant.createPassphraseHash(alicePassphrase))
      const bobKeypair: any = adamant.makeKeypair(adamant.createPassphraseHash(bobPassphrase))
      const alicePub = Buffer.from(aliceKeypair.publicKey).toString('hex')
      const bobPub = Buffer.from(bobKeypair.publicKey).toString('hex')
      const aliceAddr = adamant.getAddressFromPublicKey(alicePub)
      const bobAddr = adamant.getAddressFromPublicKey(bobPub)

      const signBrokenChatTx = (amount: number, timestamp: number) => {
        const tx: Record<string, any> = {
          type: Transactions.CHAT_MESSAGE,
          amount,
          fee: 50_000_000,
          timestamp,
          senderId: aliceAddr,
          senderPublicKey: alicePub,
          recipientId: bobAddr,
          recipientPublicKey: bobPub,
          height: 500,
          confirmations: 10,
          message: 'NODE-INJECTED SPOOFED TEXT',
          asset: {
            chat: {
              message: 'deadbeef'.repeat(8),
              own_message: 'cafebabe'.repeat(6),
              type: 1
            }
          }
        }
        tx.signature = adamant.transactionSign(tx, aliceKeypair)
        tx.id = adamant.getTransactionId(tx)
        return tx
      }

      const brokenMsgTx = signBrokenChatTx(0, 260_000_001)
      const brokenPayTx = signBrokenChatTx(500_000_000, 260_000_002)

      const admClientGet = vi.fn((url: string) => {
        if (url === '/api/chats/get') {
          return Promise.resolve({
            success: true,
            count: 2,
            nodeTimestamp: 260_000_010,
            transactions: [brokenMsgTx, brokenPayTx]
          })
        }
        if (url.startsWith('/api/chatrooms/')) {
          return Promise.resolve({
            success: true,
            count: 2,
            chats: [
              { lastTransaction: brokenMsgTx, participants: [] },
              { lastTransaction: brokenPayTx, participants: [] }
            ]
          })
        }
        return Promise.resolve({ success: true })
      })

      vi.doMock('@/lib/nodes/adm', () => ({
        default: {
          get: admClientGet,
          getSyncedHeight: () => 1000
        }
      }))

      const admApi = await import('@/lib/adamant-api')
      admApi.unlock(bobPassphrase)

      // 1. getChats()
      const chatsResult = await admApi.getChats(0)
      expect(chatsResult.transactions).toHaveLength(2)

      const normMsg = normalizeMessage(chatsResult.transactions[0])
      expect(normMsg.type).toBe('message')
      expect(normMsg.message).toBe('chats.unsupported_transaction_type')
      expect(normMsg.i18n).toBe(true)

      const normPay = normalizeMessage(chatsResult.transactions[1])
      expect(normPay.type).toBe('ADM')
      expect(normPay.amount).toBe(500_000_000)
      expect(normPay.message).toBe('')

      // 2. getChatRooms()
      const roomsResult: any = await admApi.getChatRooms(bobAddr, {})
      expect(roomsResult.messages).toHaveLength(2)
      expect(normalizeMessage(roomsResult.messages[0])).toMatchObject({
        type: 'message',
        message: 'chats.unsupported_transaction_type',
        i18n: true
      })
      expect(normalizeMessage(roomsResult.messages[1])).toMatchObject({
        type: 'ADM',
        amount: 500_000_000,
        message: ''
      })

      admApi.lock()
      vi.doUnmock('@/lib/nodes/adm')
    })
  })

  describe('JPEG EXIF orientation preservation & Tor Browser / Firefox RFP canvas protection (#7, #8)', () => {
    it.each([
      ['big-endian MM', false],
      ['little-endian II', true]
    ])(
      'preserves EXIF orientation 6 while stripping private metadata (%s)',
      async (_label, littleEndian) => {
        const original = buildJpegWithExifOrientation(6, littleEndian)
        const strippedFile = await stripImageMetadata(
          new File([original as BlobPart], 'portrait.jpg', { type: 'image/jpeg' })
        )
        const strippedBytes = new Uint8Array(await strippedFile.arrayBuffer())
        const decodedText = new TextDecoder('latin1').decode(strippedBytes)

        // All sensitive metadata and trailers must be stripped
        expect(decodedText).not.toContain('iPhone')
        expect(decodedText).not.toContain('GPS_SECRET')
        expect(decodedText).not.toContain('SECRET_COMMENT')
        expect(decodedText).not.toContain('MOTION_PHOTO_TRAILER')

        // Minimal EXIF APP1 segment with orientation 6 must remain intact
        let foundOrientation: number | null = null
        let pos = 2
        while (pos + 3 < strippedBytes.length && strippedBytes[pos] === 0xff) {
          const marker = strippedBytes[pos + 1]
          if (marker === 0xda || marker === 0xd9) break
          const len = (strippedBytes[pos + 2] << 8) | strippedBytes[pos + 3]
          if (marker === 0xe1) {
            foundOrientation = extractExifOrientationFromApp1(
              strippedBytes.subarray(pos + 4, pos + 2 + len)
            )
          }
          pos += 2 + len
        }
        expect(foundOrientation).toBe(6)

        // Idempotent on second strip
        expect(stripJpegMetadataBytes(strippedBytes)).toEqual(strippedBytes)
      }
    )

    it('drops APP1 completely when EXIF orientation is already normal (1)', () => {
      const normalJpeg = buildJpegWithExifOrientation(1, false)
      const stripped = stripJpegMetadataBytes(normalJpeg)
      // No APP1 marker (0xFF 0xE1) should remain when orientation is 1
      let hasApp1 = false
      for (let i = 0; i < stripped.length - 1; i++) {
        if (stripped[i] === 0xff && stripped[i + 1] === 0xe1) {
          hasApp1 = true
          break
        }
      }
      expect(hasApp1).toBe(false)
    })

    it('detects RFP canvas randomization and keeps JPEG/PNG intact while rejecting canvas-dependent crop/HEIC', async () => {
      // Simulate Firefox / Tor Browser `privacy.resistFingerprinting`: canvas returns noisy pixels
      const fakeCtx = {
        fillStyle: '',
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({
          data: new Uint8ClampedArray(16).fill(255) // placeholder/randomized pixels
        }))
      }
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx as any)
      vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb, type) => {
        cb(new Blob(['FAKE_COLORED_STRIPES'], { type: type || 'image/jpeg' }))
      })

      expect(isCanvasPixelExportTrusted()).toBe(false)

      // JPEG & PNG must be stripped at the byte level and NEVER replaced by canvas stripes
      const jpegBytes = buildJpegWithExifOrientation(6, false)
      const strippedJpeg = await stripImageMetadata(
        new File([jpegBytes as BlobPart], 'photo.jpg', { type: 'image/jpeg' })
      )
      expect(new TextDecoder('latin1').decode(await strippedJpeg.arrayBuffer())).not.toContain(
        'FAKE_COLORED_STRIPES'
      )

      const pngBytes = buildMinimalPngWithTextChunk()
      const strippedPng = await stripImageMetadata(
        new File([pngBytes as BlobPart], 'diagram.png', { type: 'image/png' })
      )
      const strippedPngBytes = new Uint8Array(await strippedPng.arrayBuffer())
      expect(strippedPngBytes).toEqual(stripPngMetadataBytes(pngBytes))
      expect(new TextDecoder('latin1').decode(strippedPngBytes)).not.toContain('SECRET_USER')
      expect(new TextDecoder('latin1').decode(strippedPngBytes)).not.toContain(
        'FAKE_COLORED_STRIPES'
      )

      // cropImage() must reject instead of producing striped preview noise
      await expect(
        cropImage(new File([jpegBytes as BlobPart], 'photo.jpg', { type: 'image/jpeg' }))
      ).rejects.toThrow(/randomized|unavailable/i)

      // Canvas-only conversion (HEIC) must throw ImageMetadataError instead of returning stripes
      await expect(
        stripImageMetadata(
          new File([new Uint8Array([1, 2, 3])], 'photo.heic', { type: 'image/heic' })
        )
      ).rejects.toBeInstanceOf(ImageMetadataError)
    })

    it('accepts Brave Shields +/-1 bit canvas jitter while keeping RFP blank/noisy canvas rejected', () => {
      const jitteredPixels = new Uint8ClampedArray([
        16,
        135,
        210,
        255, // expected [17, 134, 211, 255] (+/-1 per channel)
        241,
        50,
        93,
        255, // expected [240, 51, 92, 255]
        32,
        200,
        76,
        255, // expected [33, 199, 77, 255]
        121,
        63,
        189,
        255 // expected [120, 64, 188, 255]
      ])
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        fillStyle: '',
        fillRect: vi.fn(),
        getImageData: vi.fn(() => ({ data: jitteredPixels }))
      } as any)

      expect(isCanvasPixelExportTrusted()).toBe(true)
    })

    it('preserves Display P3 ICC_PROFILE & Adobe APP14 in JPEG and ICCP in WebP while stripping APP0 JFIF/JFXX thumbnails', () => {
      const jfifThumb = new TextEncoder().encode('JFIF_THUMBNAIL_PIXELS')
      const jfifPayload = new Uint8Array(14 + jfifThumb.length)
      jfifPayload.set(
        [0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02, 0x01, 0x00, 0x48, 0x00, 0x48, 0x02, 0x02],
        0
      )
      jfifPayload.set(jfifThumb, 14)

      const jfxxPayload = new TextEncoder().encode('JFXX\0\x10JFXX_EMBEDDED_THUMBNAIL')
      const iccPayload = new TextEncoder().encode('ICC_PROFILE\0\x01\x01Display P3')
      const mpfPayload = new TextEncoder().encode('MPF\0MPF_EMBEDDED_PREVIEW')
      const adobePayload = new Uint8Array([
        0x41, 0x64, 0x6f, 0x62, 0x65, 0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x02
      ])

      const seg = (marker: number, payload: Uint8Array) => {
        const len = payload.length + 2
        const out = new Uint8Array(4 + payload.length)
        out.set([0xff, marker, (len >> 8) & 0xff, len & 0xff], 0)
        out.set(payload, 4)
        return out
      }

      const parts = [
        new Uint8Array([0xff, 0xd8]),
        seg(0xe0, jfifPayload),
        seg(0xe0, jfxxPayload),
        seg(0xe2, iccPayload),
        seg(0xe2, mpfPayload),
        seg(0xee, adobePayload),
        new Uint8Array([0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0xaa, 0xbb]),
        new Uint8Array([0xff, 0xd9])
      ]
      const jpeg = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
      let p = 0
      for (const part of parts) {
        jpeg.set(part, p)
        p += part.length
      }

      const stripped = stripJpegMetadataBytes(jpeg)
      const text = new TextDecoder('latin1').decode(stripped)

      // Color profiles kept
      expect(text).toContain('ICC_PROFILE\0\x01\x01Display P3')
      expect(text).toContain('Adobe')
      // Embedded thumbnails and MPF dropped
      expect(text).not.toContain('JFIF_THUMBNAIL_PIXELS')
      expect(text).not.toContain('JFXX_EMBEDDED_THUMBNAIL')
      expect(text).not.toContain('MPF_EMBEDDED_PREVIEW')

      // JFIF APP0 header kept with exact 16-byte length and thumbnail dimensions 0x0
      expect(stripped[2]).toBe(0xff)
      expect(stripped[3]).toBe(0xe0)
      expect((stripped[4] << 8) | stripped[5]).toBe(16)
      expect(stripped[18]).toBe(0) // Xthumbnail
      expect(stripped[19]).toBe(0) // Ythumbnail

      // WebP with ICCP + EXIF: ICCP chunk and VP8X ICCP flag (0x20) preserved; EXIF chunk & flag cleared
      const makeWebpChunk = (type: string, data: Uint8Array) => {
        const pad = data.length % 2
        const out = new Uint8Array(8 + data.length + pad)
        for (let i = 0; i < 4; i++) out[i] = type.charCodeAt(i)
        new DataView(out.buffer).setUint32(4, data.length, true)
        out.set(data, 8)
        return out
      }
      const vp8xData = new Uint8Array(10)
      vp8xData[0] = 0x2c // ICCP (0x20) + EXIF (0x08) + XMP (0x04)
      const webpChunks = [
        makeWebpChunk('VP8X', vp8xData),
        makeWebpChunk('ICCP', new TextEncoder().encode('DISPLAY_P3_ICC')),
        makeWebpChunk('EXIF', new TextEncoder().encode('SECRET_GPS')),
        makeWebpChunk('VP8 ', new Uint8Array([1, 2, 3, 4]))
      ]
      const webpBodyLen = 4 + webpChunks.reduce((s, c) => s + c.length, 0)
      const webp = new Uint8Array(8 + webpBodyLen)
      webp.set(new TextEncoder().encode('RIFF'), 0)
      new DataView(webp.buffer).setUint32(4, webpBodyLen, true)
      webp.set(new TextEncoder().encode('WEBP'), 8)
      let wp = 12
      for (const chunk of webpChunks) {
        webp.set(chunk, wp)
        wp += chunk.length
      }

      const strippedWebp = stripWebpMetadataBytes(webp)
      const webpText = new TextDecoder('latin1').decode(strippedWebp)
      expect(webpText).toContain('DISPLAY_P3_ICC')
      expect(webpText).not.toContain('SECRET_GPS')
      expect(strippedWebp[20] & 0x20).toBe(0x20)
      expect(strippedWebp[20] & 0x0c).toBe(0)
    })

    it('detects misnamed PNG and WebP files by magic bytes and falls back to trusted canvas for truncated JPEGs', async () => {
      // 1. PNG file misnamed as `.jpg` with `type: 'image/jpeg'`
      const pngBytes = buildMinimalPngWithTextChunk()
      const misnamedPng = await stripImageMetadata(
        new File([pngBytes as BlobPart], 'saved.jpg', { type: 'image/jpeg' })
      )
      expect(misnamedPng.type).toBe('image/png')
      expect(new TextDecoder('latin1').decode(await misnamedPng.arrayBuffer())).not.toContain(
        'SECRET_USER'
      )

      // 2. WebP file misnamed as `.jpg` and `.png`
      const makeWebp = () => {
        const vp8 = new Uint8Array([0x56, 0x50, 0x38, 0x20, 4, 0, 0, 0, 1, 2, 3, 4])
        const exifData = new TextEncoder().encode('EXIF_SECRET')
        const exifPad = exifData.length % 2
        const exif = new Uint8Array(8 + exifData.length + exifPad)
        exif.set(new TextEncoder().encode('EXIF'), 0)
        new DataView(exif.buffer).setUint32(4, exifData.length, true)
        exif.set(exifData, 8)
        const out = new Uint8Array(12 + vp8.length + exif.length)
        out.set(new TextEncoder().encode('RIFF'), 0)
        new DataView(out.buffer).setUint32(4, 4 + vp8.length + exif.length, true)
        out.set(new TextEncoder().encode('WEBP'), 8)
        out.set(vp8, 12)
        out.set(exif, 12 + vp8.length)
        return out
      }
      for (const [name, declaredType] of [
        ['from-web.jpg', 'image/jpeg'],
        ['from-web.png', 'image/png']
      ]) {
        const cleaned = await stripImageMetadata(
          new File([makeWebp() as BlobPart], name, { type: declaredType })
        )
        expect(cleaned.type).toBe('image/webp')
        expect(new TextDecoder('latin1').decode(await cleaned.arrayBuffer())).not.toContain(
          'EXIF_SECRET'
        )
      }

      // 3. Truncated JPEG (missing EOI) falls back to trusted canvas re-encoding cleanly
      const validJpeg = buildJpegWithExifOrientation(1, false)
      const eoiIndex = validJpeg.lastIndexOf(0xd9)
      const truncatedJpeg = validJpeg.subarray(0, eoiIndex - 1)

      const exactProbePixels = new Uint8ClampedArray([
        17, 134, 211, 255, 240, 51, 92, 255, 33, 199, 77, 255, 120, 64, 188, 255
      ])
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        fillStyle: '',
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: exactProbePixels }))
      } as any)
      vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb, type) => {
        cb(new Blob(['CLEAN_REENCODED_JPEG'], { type: type || 'image/jpeg' }))
      })
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:truncated-jpeg')
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
      vi.spyOn(globalThis, 'Image').mockImplementation(function (this: any) {
        this.naturalWidth = 100
        this.naturalHeight = 80
        queueMicrotask(() => this.onload?.())
        return this
      } as any)

      const cleanedTruncated = await stripImageMetadata(
        new File([truncatedJpeg as BlobPart], 'truncated.jpg', { type: 'image/jpeg' })
      )
      expect(cleanedTruncated.type).toBe('image/jpeg')
      expect(await cleanedTruncated.text()).toBe('CLEAN_REENCODED_JPEG')

      // 4. If img.decode() rejects on a damaged JPEG, fallback must fail with ImageMetadataError
      vi.spyOn(globalThis, 'Image').mockImplementation(function (this: any) {
        this.naturalWidth = 100
        this.naturalHeight = 80
        this.decode = vi.fn().mockRejectedValue(new Error('decode failed'))
        queueMicrotask(() => this.onload?.())
        return this
      } as any)
      await expect(
        stripImageMetadata(
          new File([truncatedJpeg as BlobPart], 'broken.jpg', { type: 'image/jpeg' })
        )
      ).rejects.toBeInstanceOf(ImageMetadataError)
    })

    it('preserves animated GIFs missing the final 0x3b trailer and never falls back to canvas for cut-off GIF/WebP', async () => {
      // Two-frame animated GIF with a comment extension and NO trailing 0x3b byte
      const commentText = new TextEncoder().encode('GIF_COMMENT_SECRET')
      const animatedGifNoTrailer = new Uint8Array([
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
        0x00, // logical screen descriptor (no GCT)
        // NETSCAPE2.0 animation loop extension
        0x21,
        0xff,
        0x0b,
        0x4e,
        0x45,
        0x54,
        0x53,
        0x43,
        0x41,
        0x50,
        0x45,
        0x32,
        0x2e,
        0x30,
        0x03,
        0x01,
        0x00,
        0x00,
        0x00,
        // Comment extension (must be stripped)
        0x21,
        0xfe,
        commentText.length,
        ...commentText,
        0x00,
        // Frame 1: Graphic Control + Image Descriptor + 1-byte LZW sub-block + terminator
        0x21,
        0xf9,
        0x04,
        0x00,
        0x0a,
        0x00,
        0x00,
        0x00,
        0x2c,
        0x00,
        0x00,
        0x00,
        0x00,
        0x01,
        0x00,
        0x01,
        0x00,
        0x00,
        0x02,
        0x01,
        0x44,
        0x00,
        // Frame 2: Graphic Control + Image Descriptor + 1-byte LZW sub-block + terminator (NO 0x3b!)
        0x21,
        0xf9,
        0x04,
        0x00,
        0x0a,
        0x00,
        0x00,
        0x00,
        0x2c,
        0x00,
        0x00,
        0x00,
        0x00,
        0x01,
        0x00,
        0x01,
        0x00,
        0x00,
        0x02,
        0x01,
        0x44,
        0x00
      ])

      const cleanedGif = await stripImageMetadata(
        new File([animatedGifNoTrailer as BlobPart], 'anim.gif', { type: 'image/gif' })
      )
      const cleanedGifBytes = new Uint8Array(await cleanedGif.arrayBuffer())
      const cleanedGifText = new TextDecoder('latin1').decode(cleanedGifBytes)

      expect(cleanedGif.type).toBe('image/gif')
      expect(cleanedGifBytes[cleanedGifBytes.length - 1]).toBe(0x3b)
      expect(cleanedGifText).toContain('NETSCAPE2.0')
      expect(cleanedGifText).not.toContain('GIF_COMMENT_SECRET')
      // Both frame descriptors (0x2c) remain intact
      expect(cleanedGifBytes.filter((b) => b === 0x2c).length).toBeGreaterThanOrEqual(2)

      // Even when canvas is trusted, a cut-off WebP or mid-block truncated GIF must throw
      // ImageMetadataError instead of silently converting to a still/white JPEG
      const exactProbePixels = new Uint8ClampedArray([
        17, 134, 211, 255, 240, 51, 92, 255, 33, 199, 77, 255, 120, 64, 188, 255
      ])
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        fillStyle: '',
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: exactProbePixels }))
      } as any)
      const toBlobSpy = vi
        .spyOn(HTMLCanvasElement.prototype, 'toBlob')
        .mockImplementation((cb, type) => {
          cb(new Blob(['SHOULD_NOT_BE_USED'], { type: type || 'image/jpeg' }))
        })

      // Cut-off WebP: chunk claims 20 bytes but file ends after 4 bytes
      const cutOffWebp = new Uint8Array([
        0x52,
        0x49,
        0x46,
        0x46,
        0x20,
        0x00,
        0x00,
        0x00, // RIFF len=32
        0x57,
        0x45,
        0x50,
        0x50, // WEBP
        0x56,
        0x50,
        0x38,
        0x20,
        0x14,
        0x00,
        0x00,
        0x00, // VP8  size=20
        0x01,
        0x02,
        0x03,
        0x04 // cut off!
      ])
      await expect(
        stripImageMetadata(
          new File([cutOffWebp as BlobPart], 'cutoff.webp', { type: 'image/webp' })
        )
      ).rejects.toBeInstanceOf(ImageMetadataError)

      // Mid-block truncated GIF (cut off inside frame sub-block)
      const cutOffGif = animatedGifNoTrailer.subarray(0, animatedGifNoTrailer.length - 2)
      await expect(
        stripImageMetadata(new File([cutOffGif as BlobPart], 'cutoff.gif', { type: 'image/gif' }))
      ).rejects.toBeInstanceOf(ImageMetadataError)

      expect(toBlobSpy).not.toHaveBeenCalled()
    })
  })
})
