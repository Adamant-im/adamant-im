import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'vuex'

const { ipfsUploadMock } = vi.hoisted(() => ({
  ipfsUploadMock: vi.fn()
}))

vi.mock('@/store', () => ({
  default: {
    state: {},
    getters: {},
    commit: vi.fn(),
    dispatch: vi.fn()
  }
}))

vi.mock('@/lib/nodes/ipfs', () => ({
  default: {
    upload: ipfsUploadMock
  }
}))

import { computeCID, parseAndValidateCid, verifyCidBytes } from '@/lib/files/ipfs'
import {
  ImageMetadataError,
  getImageMimeType,
  stripGifMetadataBytes,
  stripImageMetadata,
  stripJpegMetadataBytes,
  stripPngMetadataBytes,
  stripWebpMetadataBytes
} from '@/lib/files/crop'
import { uploadFile } from '@/lib/files/upload'
import {
  getNativeAttachmentPath,
  getSafeNativeMimeType,
  isBlockedNativeAttachmentExtension,
  sanitizeAttachmentFileName
} from '@/lib/files/nativeAttachmentPath'
import attachmentModule from '@/store/modules/attachment'
import optionsModule from '@/store/modules/options'
import botCommandsModule from '@/store/modules/bot-commands'
import botCommandsPlugin, {
  LEGACY_BOT_COMMANDS_STORAGE_KEY
} from '@/store/modules/bot-commands/bot-commands-plugin'
const { toPersistedModule } =
  await vi.importActual<typeof import('@/lib/idb/state')>('@/lib/idb/state')
const { deriveStorageKey } =
  await vi.importActual<typeof import('@/lib/idb/crypto')>('@/lib/idb/crypto')

function buildJpegWithExif(): Uint8Array {
  // Minimal JPEG: SOI + APP1(EXIF "Exif\0\0GPS") + SOS + scan + EOI
  const app1Payload = new TextEncoder().encode('Exif\0\0GPS_SECRET_COORDS')
  const app1Len = app1Payload.length + 2
  return new Uint8Array([
    0xff,
    0xd8, // SOI
    0xff,
    0xe1,
    (app1Len >> 8) & 0xff,
    app1Len & 0xff,
    ...app1Payload,
    0xff,
    0xda,
    0x00,
    0x02, // SOS
    0x01,
    0x02,
    0xff,
    0xd9 // EOI
  ])
}

function buildPngWithTextChunk(): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  const textPayload = Array.from(new TextEncoder().encode('Author\0SecretName'))
  const textChunk = [
    0,
    0,
    0,
    textPayload.length,
    0x74,
    0x45,
    0x58,
    0x74, // tEXt
    ...textPayload,
    0,
    0,
    0,
    0 // CRC placeholder
  ]
  const iendChunk = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]
  return new Uint8Array([...sig, ...textChunk, ...iendChunk])
}

const ascii = (text: string) => Array.from(new TextEncoder().encode(text))

function buildWebpWithExif(): Uint8Array {
  const chunk = (type: string, data: number[]) => [
    ...ascii(type),
    data.length,
    0,
    0,
    0,
    ...data,
    ...(data.length % 2 ? [0] : [])
  ]
  const body = [
    ...ascii('WEBP'),
    // Flags: animation, EXIF and XMP
    ...chunk('VP8X', [0x0e, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ...chunk('ANMF', [1, 2, 3]),
    ...chunk('EXIF', ascii('GPS_SECRET')),
    ...chunk('XMP ', ascii('XMP_SECRET!'))
  ]
  return new Uint8Array([...ascii('RIFF'), body.length, 0, 0, 0, ...body])
}

function buildGifWithComment(): Uint8Array {
  const extension = (label: number, blocks: string[]) => [
    0x21,
    label,
    ...blocks.flatMap((block) => [block.length, ...ascii(block)]),
    0
  ]
  return new Uint8Array([
    ...ascii('GIF89a'),
    ...[1, 0, 1, 0, 0x80, 0, 0],
    ...[0, 0, 0, 255, 255, 255], // color table
    ...extension(0xff, ['NETSCAPE2.0', 'abc']),
    ...extension(0xfe, ['GPS_SECRET']),
    ...extension(0xff, ['XMP DataXMP', 'XMP_SECRET']),
    ...[0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0], // frame
    0x3b,
    ...ascii('TRAILING_SECRET')
  ])
}

describe('Security hardening: IPFS, attachments, Android file safety, IDB & same-tab account switch', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.sessionStorage.clear()
  })

  it('strictly validates IPFS CIDs, verifies raw CID bytes, and avoids attachment store prototype collisions', async () => {
    const bytes = new Uint8Array([10, 20, 30, 40])
    const cid = await computeCID(bytes)

    expect(parseAndValidateCid(cid).toString()).toBe(cid)
    expect(() => parseAndValidateCid('../etc/passwd')).toThrow(/Invalid IPFS CID/i)
    expect(() => parseAndValidateCid(`${cid}?foo=bar`)).toThrow(/Invalid IPFS CID/i)
    expect(() => parseAndValidateCid(`${cid}#frag`)).toThrow(/Invalid IPFS CID/i)
    expect(() => parseAndValidateCid('not-a-cid')).toThrow(/Invalid IPFS CID/i)

    await expect(verifyCidBytes(cid, bytes)).resolves.toBe(true)
    await expect(verifyCidBytes(cid, new Uint8Array([10, 20, 30, 41]))).resolves.toBe(false)

    // Attachment store uses null-prototype dictionaries so `toString`/`constructor` never collide
    const state = attachmentModule.state()
    expect(attachmentModule.getters.getUploadProgress(state, {}, {} as any, {})('toString')).toBe(
      100
    )
    expect(
      attachmentModule.getters.getUploadProgress(state, {}, {} as any, {})('constructor')
    ).toBe(100)
  })

  it('strips EXIF/text metadata from JPEG/PNG bytes and sends opaque filenames to IPFS nodes', async () => {
    const jpegWithExif = buildJpegWithExif()
    const strippedJpeg = stripJpegMetadataBytes(jpegWithExif)
    expect(new TextDecoder().decode(strippedJpeg)).not.toContain('GPS_SECRET_COORDS')
    expect(strippedJpeg[0]).toBe(0xff)
    expect(strippedJpeg[1]).toBe(0xd8)

    const pngWithText = buildPngWithTextChunk()
    const strippedPng = stripPngMetadataBytes(pngWithText)
    expect(new TextDecoder().decode(strippedPng)).not.toContain('SecretName')

    // WebP and GIF lose the metadata and keep the animation
    const strippedWebp = stripWebpMetadataBytes(buildWebpWithExif())
    const webpText = new TextDecoder('latin1').decode(strippedWebp)
    expect(webpText).not.toContain('SECRET')
    expect(webpText).toContain('ANMF')
    expect(strippedWebp[20]).toBe(0x02)
    expect(new DataView(strippedWebp.buffer).getUint32(4, true)).toBe(strippedWebp.length - 8)

    const strippedGif = stripGifMetadataBytes(buildGifWithComment())
    const gifText = new TextDecoder('latin1').decode(strippedGif)
    expect(gifText).not.toContain('SECRET')
    expect(gifText).toContain('NETSCAPE2.0')
    expect(strippedGif.at(-1)).toBe(0x3b)

    const validCid = await computeCID(new Uint8Array([1, 2, 3]))
    const previewCid = await computeCID(new Uint8Array([4, 5, 6]))
    ipfsUploadMock.mockReset().mockResolvedValueOnce({ cids: [validCid, previewCid] })

    await uploadFile({
      cid: validCid,
      name: 'secret-passport-scan.jpg',
      type: 'image/jpeg',
      content: '',
      isImage: true,
      file: new File([new Uint8Array([1, 2, 3])], 'secret-passport-scan.jpg', {
        type: 'image/jpeg'
      }),
      encoded: { binary: new Uint8Array([1, 2, 3]), nonce: '00' },
      preview: {
        cid: previewCid,
        file: new File([new Uint8Array([4, 5, 6])], 'secret-passport-scan.jpg', {
          type: 'image/jpeg'
        }),
        encoded: { binary: new Uint8Array([4, 5, 6]), nonce: '01' },
        content: '',
        width: 10,
        height: 10
      }
    } as any)

    const sentFormData = ipfsUploadMock.mock.calls[0][0] as FormData
    const uploadedEntries = sentFormData.getAll('files') as File[]
    expect(uploadedEntries.map((entry) => entry.name)).toEqual(['file', 'preview'])
    expect(uploadedEntries.map((entry) => entry.name).join(',')).not.toContain('passport')
  })

  it('never returns an image whose metadata could not be removed', async () => {
    // The browser of this spec decodes no images, like Chrome with HEIC
    vi.spyOn(globalThis, 'Image').mockImplementation(function (this: any) {
      queueMicrotask(() => this.onerror())
      return this
    } as any)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stub')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const strip = (name: string, type: string, bytes: Uint8Array = new Uint8Array([1, 2, 3])) =>
      stripImageMetadata(new File([bytes as BlobPart], name, { type }))

    await expect(strip('photo.heic', 'image/heic')).rejects.toBeInstanceOf(ImageMetadataError)
    // Browsers report no type for the formats they do not know
    expect(getImageMimeType(new File([], 'IMG_0001.HEIC'))).toBe('image/heic')
    await expect(strip('IMG_0001.HEIC', '')).rejects.toBeInstanceOf(ImageMetadataError)
    await expect(strip('photo.tiff', 'image/tiff')).rejects.toBeInstanceOf(ImageMetadataError)
    await expect(strip('photo.jpg', 'image/jpeg')).rejects.toBeInstanceOf(ImageMetadataError)
    await expect(strip('photo.webp', 'image/webp')).rejects.toBeInstanceOf(ImageMetadataError)

    const webp = await strip('photo.webp', 'image/webp', buildWebpWithExif())
    expect(new TextDecoder('latin1').decode(await webp.arrayBuffer())).not.toContain('SECRET')
    expect(webp.lastModified).toBe(0)
    expect(getImageMimeType(new File([], 'notes.txt', { type: 'text/plain' }))).toBe('')
  })

  it('strips Unicode BiDi/control characters from attachment names and blocks executable/active native extensions', () => {
    const rloSpoof = 'invoice_\u202Egpj.apk'
    const sanitized = sanitizeAttachmentFileName(rloSpoof)
    expect(sanitized).toBe('invoice_gpj.apk')
    expect(sanitized).not.toContain('\u202E')
    expect(getNativeAttachmentPath(rloSpoof)).toBe('attachments/invoice_gpj.apk')

    for (const dangerous of [
      'payload.apk',
      'page.html',
      'page.htm',
      'vector.svg',
      'doc.xhtml',
      'data.xml',
      'script.js',
      'invoice_\u202Egpj.apk'
    ]) {
      expect(isBlockedNativeAttachmentExtension(dangerous), dangerous).toBe(true)
      expect(getSafeNativeMimeType(dangerous), dangerous).toBe('application/octet-stream')
    }

    expect(isBlockedNativeAttachmentExtension('photo.jpg')).toBe(false)
    expect(getSafeNativeMimeType('photo.jpg')).toBe('image/jpeg')
    expect(getSafeNativeMimeType('document.pdf')).toBe('application/pdf')
  })

  it('strips privateKey/web3Account from persisted IDB modules and derives deterministic HMAC chatList keys', () => {
    const persisted = toPersistedModule('eth', {
      address: '0x123',
      balance: 1,
      transactions: { a: {} },
      privateKey: '0xsecret',
      web3Account: { privateKey: '0xsecret' }
    })
    expect(persisted).not.toHaveProperty('privateKey')
    expect(persisted).not.toHaveProperty('web3Account')

    const passwordHash = 'a'.repeat(64)
    const key1 = deriveStorageKey('chatList', 'U1234567890', passwordHash)
    const key2 = deriveStorageKey('chatList', 'U1234567890', passwordHash)
    const otherKey = deriveStorageKey('chatList', 'U9999999999', passwordHash)

    expect(key1).toBe(key2)
    expect(key1).not.toBe(otherKey)
    expect(key1).not.toContain('U1234567890')
  })

  it('isolates sendFundsData transfer drafts and botCommands history across a same-tab account switch', () => {
    const botPartnerId = 'U5149447931090026688'

    // Seed legacy plaintext sessionStorage entry from an older app version
    window.sessionStorage.setItem(
      LEGACY_BOT_COMMANDS_STORAGE_KEY,
      JSON.stringify({
        botCommands: {
          commands: {
            [botPartnerId]: [{ command: '/swap 100 ADM BTC secret-arg', timestamp: 1 }]
          }
        }
      })
    )

    const testStore = createStore<any>({
      state: () => ({ address: 'U1111111111' }),
      mutations: {
        reset(state) {
          state.address = ''
        }
      },
      actions: {
        reset({ commit }) {
          commit('reset')
        },
        afterLogin() {}
      },
      modules: {
        options: optionsModule,
        botCommands: botCommandsModule
      },
      plugins: [botCommandsPlugin]
    })

    // Legacy sessionStorage['botCommands'] is cleared immediately on startup
    expect(window.sessionStorage.getItem(LEGACY_BOT_COMMANDS_STORAGE_KEY)).toBeNull()

    // Account A populates a SendFunds transfer draft and sends a bot command with arguments
    testStore.commit('options/updateOption', {
      key: 'sendFundsData',
      value: {
        wasSendingFunds: true,
        cryptoCurrency: 'ETH',
        recipientAddress: '0x7e0Bd3F27EC0997A3B17045023097372b4c563B3',
        amountToSend: '1.25',
        amountFromChat: '0.5',
        comment: 'Private transfer note from Account A',
        increaseFee: true,
        increaseFeeChat: true
      }
    })
    testStore.commit('botCommands/addCommand', {
      partnerId: botPartnerId,
      command: '/buy 500 ADM 0xSecretTarget',
      timestamp: 1000
    })

    // Command arguments must never be written to plaintext sessionStorage
    expect(window.sessionStorage.getItem(LEGACY_BOT_COMMANDS_STORAGE_KEY)).toBeNull()
    expect(testStore.getters['botCommands/getCommandsHistory'](botPartnerId)).toHaveLength(1)

    // Account A logs out and Account B logs in inside the same tab
    testStore.dispatch('reset')
    testStore.commit('options/resetAccountViewState')
    testStore.dispatch('afterLogin', 'account-b-passphrase')

    // Account B sees neither Account A's transfer draft nor Account A's bot command history
    expect(testStore.state.options.sendFundsData).toEqual({
      wasSendingFunds: false,
      cryptoCurrency: 'ADM',
      recipientAddress: '',
      amountToSend: '',
      amountFromChat: '',
      comment: '',
      increaseFee: false,
      increaseFeeChat: false
    })
    expect(testStore.getters['botCommands/getCommandsHistory'](botPartnerId)).toEqual([])
    expect(window.sessionStorage.getItem(LEGACY_BOT_COMMANDS_STORAGE_KEY)).toBeNull()
  })
})
