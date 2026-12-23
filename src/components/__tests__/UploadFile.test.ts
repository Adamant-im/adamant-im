import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const { commit, dispatch, encodeFile, getPublicKey } = vi.hoisted(() => ({
  commit: vi.fn(),
  dispatch: vi.fn(),
  encodeFile: vi.fn(),
  getPublicKey: vi.fn()
}))

vi.mock('vuex', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useStore: () => ({ commit, dispatch })
}))
vi.mock('vue-i18n', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useI18n: () => ({ t: (key: string) => key })
}))
vi.mock('@/lib/adamant-api', () => ({ encodeFile, getPublicKey }))
vi.mock('@/stores/attachments', () => ({ useAttachments: () => () => ({ list: [] }) }))
vi.mock('@/lib/files', () => ({
  computeCID: async (binary: Uint8Array) => `cid ${binary[0]}`,
  cropImage: async (file: File) => file,
  detectImageMimeType: async () => 'image/png',
  getImageMimeType: () => 'image/png',
  readFileAsBuffer: async (file: File) => {
    if (file.name === 'broken.png') throw new DOMException('Not readable', 'NotReadableError')
    return new Uint8Array([1])
  },
  stripImageMetadata: async (file: File) => file
}))

import UploadFile from '../UploadFile.vue'
import { startNewSession } from '@/lib/accountSession'

async function selectImage(names = ['photo.png']) {
  const wrapper = mount(UploadFile, { props: { partnerId: 'U1' } as any })
  const input = wrapper.find('input')
  Object.defineProperty(input.element, 'files', {
    value: names.map((name) => new File(['x'], name, { type: 'image/png' }))
  })
  await input.trigger('change')
  await flushPromises()

  return wrapper
}

describe('UploadFile', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:local')
    URL.revokeObjectURL = vi.fn()
    // jsdom does not load images
    vi.stubGlobal(
      'Image',
      class {
        width = 10
        height = 20
        onload?: () => void
        set src(_url: string) {
          queueMicrotask(() => this.onload?.())
        }
      }
    )
    commit.mockReset()
    getPublicKey.mockReset().mockResolvedValue('partner key')
    encodeFile
      .mockReset()
      .mockResolvedValueOnce({ binary: new Uint8Array([1]), nonce: 'nonce 1' })
      .mockResolvedValueOnce({ binary: new Uint8Array([2]), nonce: 'nonce 2' })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('caches the image and its preview under what they are encrypted with', async () => {
    const wrapper = await selectImage()

    expect(commit.mock.calls).toEqual([
      [
        'attachment/setAttachment',
        { cid: 'cid 1', publicKey: 'partner key', nonce: 'nonce 1', url: 'blob:local' }
      ],
      [
        'attachment/setAttachment',
        { cid: 'cid 2', publicKey: 'partner key', nonce: 'nonce 2', url: 'blob:local' }
      ]
    ])
    expect(wrapper.emitted('file')).toHaveLength(1)
  })

  it('does not put the image into the cache of the next account', async () => {
    getPublicKey.mockImplementationOnce(async () => {
      startNewSession()
      return 'partner key'
    })
    const wrapper = await selectImage()

    expect(commit).not.toHaveBeenCalled()
    expect(wrapper.emitted('file')).toBeUndefined()
  })

  it('attaches the other files if one of them cannot be read', async () => {
    const wrapper = await selectImage(['broken.png', 'photo.png'])

    expect(wrapper.emitted('file')?.map(([file]: any) => file.name)).toEqual(['photo.png'])
    expect(dispatch).toHaveBeenCalledWith('snackbar/show', {
      message: 'chats.file_loading_error: broken.png'
    })
  })
})
