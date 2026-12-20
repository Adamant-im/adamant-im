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
import { stripJpegMetadataBytes, stripPngMetadataBytes } from '@/lib/files/crop'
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
    expect(
      attachmentModule.getters.getImageUrl(state, {}, {} as any, {})('toString')
    ).toBeUndefined()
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
