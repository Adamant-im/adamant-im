import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { createI18n } from 'vue-i18n'
import { reactive } from 'vue'
import { createStore } from 'vuex'

// The key cache of the root store, read by the lib code
vi.mock('@/store', async () => {
  const { reactive } = await import('vue')
  const state = reactive({ options: {}, publicKeys: {} as Record<string, string> })

  return {
    default: { state, getters: { publicKey: (address: string) => state.publicKeys[address] } }
  }
})

import AChatAttachment from '../AChatAttachment/AChatAttachment.vue'
import { AChatFileLoader } from '../AChatAttachment/AChatFileLoader'
import AChatImageModal from '../AChatAttachment/AChatImageModal.vue'
import AChatImageModalItem from '../AChatAttachment/AChatImageModalItem.vue'
import { startNewSession } from '@/lib/accountSession'
import adamant from '@/lib/adamant'
import { normalizeMessage } from '@/lib/chat/helpers/normalizeMessage'
import rootStore from '@/store'

/** Real key pairs: an ADM address is derived from the public key */
const createAccount = (seed: number) => {
  const keypair = adamant.makeKeypair(new Uint8Array(32).fill(seed)) as {
    publicKey: Buffer
    privateKey: Buffer
  }
  const publicKey = keypair.publicKey.toString('hex')

  return {
    publicKey,
    privateKey: keypair.privateKey,
    address: adamant.getAddressFromPublicKey(publicKey) as string
  }
}

const me = createAccount(1)
const partner = createAccount(2)
const stranger = createAccount(3)
const ME = me.address
const PARTNER = partner.address
const cachedKeys = (rootStore as any).state.publicKeys as Record<string, string>
const file = { id: 'bafkreia', nonce: 'ab', size: 10, name: 'report', extension: 'pdf' }
const image = { id: 'bafkreib', nonce: 'cd', size: 20, name: 'photo', extension: 'png' }

const getAttachmentUrl = vi.fn()
const getImageUrl = vi.fn()
const ipfsNodes = reactive([{ status: 'online' }])
let queryClient: QueryClient

const createPlugins = () => [
  createStore({
    state: { address: ME },
    modules: {
      attachment: {
        namespaced: true,
        getters: { getUploadProgress: () => () => 100, getImageUrl: () => getImageUrl },
        actions: { getAttachmentUrl: (_context, payload) => getAttachmentUrl(payload) }
      },
      options: { namespaced: true, state: { formatMessages: false } },
      nodes: { namespaced: true, getters: { ipfs: () => ipfsNodes } }
    }
  }),
  createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false }),
  [VueQueryPlugin, { queryClient }] as any
]

const receive = (message: unknown, changes = {}) =>
  normalizeMessage({
    id: '1',
    type: 8,
    senderId: PARTNER,
    recipientId: ME,
    senderPublicKey: partner.publicKey,
    recipientPublicKey: me.publicKey,
    timestamp: 1,
    confirmations: 1,
    height: 1,
    amount: 0,
    message,
    ...changes
  } as any) as any

const mountAttachment = (transaction: any) =>
  mount(AChatAttachment, {
    props: { transaction, partnerId: PARTNER, dataId: '1' },
    global: {
      plugins: createPlugins(),
      directives: { touch: {}, longpress: {} },
      stubs: {
        QuotedMessage: true,
        AChatImageModal: true,
        VRow: { template: '<div><slot /></div>' },
        VImg: { props: ['src'], template: '<img class="v-img-stub" :src="src" />' },
        VIcon: true,
        VTooltip: true,
        VFadeTransition: true
      }
    }
  })

const mountLoader = (transaction: any, loaderFile: any) =>
  mount(AChatFileLoader as any, {
    props: { transaction, file: loaderFile, partnerId: PARTNER },
    slots: { default: ({ fileUrl }: any) => fileUrl ?? 'none' },
    global: { plugins: createPlugins() }
  })

// A component left from another test would react to the changes of the key cache
enableAutoUnmount(afterEach)

beforeEach(() => {
  queryClient = new QueryClient()
  getAttachmentUrl.mockReset().mockResolvedValue('blob:url')
  getImageUrl.mockReset()
  ipfsNodes[0].status = 'online'
  Object.keys(cachedKeys).forEach((address) => delete cachedKeys[address])
})

describe('file list received in a message', () => {
  const wrap = [
    ['message', (files: unknown) => ({ files })],
    ['reply', (files: unknown) => ({ replyto_id: '5', reply_message: { files } })]
  ] as const

  it.each(wrap)('is rendered in a %s', async (_name, create) => {
    const transaction = receive(create([file, image]))
    expect(transaction.type).toBe('attachment')

    const wrapper = mountAttachment(transaction)
    await flushPromises()

    expect(wrapper.text()).toContain('report')
    expect(wrapper.text()).toContain('photo')
  })

  it.each(
    wrap.flatMap(([name, create]) =>
      [null, 'file', {}, { ...file, nonce: undefined }, { ...file, preview: 5 }].map(
        (broken) => [name, broken, create] as const
      )
    )
  )('makes a %s with the file %j unsupported', (_name, broken, create) => {
    expect(receive(create([file, broken]))).toMatchObject({
      type: 'message',
      message: 'chats.unsupported_transaction_type',
      i18n: true
    })
  })

  it.each(wrap)('keeps a %s visible when its file has an empty nonce', async (_name, create) => {
    getAttachmentUrl.mockRejectedValue(new Error('bad nonce size'))
    const transaction = receive(create([{ ...file, nonce: '' }]))
    expect(transaction.type).toBe('attachment')

    const wrapper = mountAttachment(transaction)
    await flushPromises()

    expect(wrapper.text()).toContain('report')
  })

  it('does not break a chat saved before the check existed', async () => {
    const saved = { ...receive({ files: [file] }), asset: { files: [null, file, 'x'] } }
    const wrapper = mountAttachment(saved)
    await flushPromises()

    expect(wrapper.findAll('.a-chat-file')).toHaveLength(1)
    expect(wrapper.text()).toContain('report')
    expect(() => mountAttachment({ ...saved, asset: { files: null } })).not.toThrow()
  })
})

describe('AChatFileLoader', () => {
  it('asks for the same CID again when the key or the nonce differs', async () => {
    const incoming = receive({ files: [image] })
    const first = mountLoader(incoming, image)
    await flushPromises()
    expect(first.text()).toBe('blob:url')

    getAttachmentUrl.mockRejectedValue(new Error('Failed to decrypt'))
    const forgedNonce = mountLoader(incoming, { ...image, nonce: 'ef' })
    const otherSender = mountLoader(
      receive(
        { files: [image] },
        { senderId: stranger.address, senderPublicKey: stranger.publicKey }
      ),
      image
    )
    await flushPromises()

    expect(forgedNonce.text()).toBe('none')
    expect(otherSender.text()).toBe('none')
    expect(getAttachmentUrl.mock.calls.map(([payload]) => payload)).toEqual([
      { cid: 'bafkreib', publicKey: partner.publicKey, nonce: 'cd', size: 20 },
      { cid: 'bafkreib', publicKey: partner.publicKey, nonce: 'ef', size: 20 },
      { cid: 'bafkreib', publicKey: stranger.publicKey, nonce: 'cd', size: 20 }
    ])
  })

  it('does not show a revoked URL after a new login', async () => {
    const transaction = receive({ files: [image] })
    mountLoader(transaction, image)
    await flushPromises()

    startNewSession()
    getAttachmentUrl.mockResolvedValue('blob:new')
    const wrapper = mountLoader(transaction, image)
    expect(wrapper.text()).toBe('none')
    await flushPromises()
    expect(wrapper.text()).toBe('blob:new')
  })

  it('shows a file being sent from the cache under the key of the recipient', async () => {
    getImageUrl.mockReturnValue('blob:local')
    const transaction = receive({ files: [image] }, { senderId: ME, recipientId: PARTNER })
    const local = { file: { cid: 'local cid', encoded: { nonce: 'n' }, file: new File([], 'a') } }

    const wrapper = mountLoader({ ...transaction, recipientPublicKey: partner.publicKey }, local)
    await flushPromises()

    expect(wrapper.text()).toBe('blob:local')
    expect(getImageUrl).toHaveBeenCalledWith({
      cid: 'local cid',
      publicKey: partner.publicKey,
      nonce: 'n'
    })
    expect(getAttachmentUrl).not.toHaveBeenCalled()
  })

  it('loads a failed preview again when IPFS nodes are back online', async () => {
    ipfsNodes[0].status = 'offline'
    getAttachmentUrl.mockRejectedValueOnce(new Error('No nodes'))
    const wrapper = mountLoader(receive({ files: [image] }), image)
    await flushPromises()
    expect(wrapper.text()).toBe('none')

    ipfsNodes[0].status = 'online'
    await flushPromises()

    expect(wrapper.text()).toBe('blob:url')
  })

  it('allows opening an oversized legacy image preview in the modal via its error tile', async () => {
    const twelveMb = 12 * 1024 * 1024
    const oversizedImage = {
      id: 'bafkreifull12mb',
      nonce: 'full-nonce',
      size: twelveMb,
      name: 'legacy-photo',
      extension: 'jpg',
      resolution: [1200, 800],
      preview: { id: 'bafkreipreview12mb', nonce: 'preview-nonce' }
    }
    getAttachmentUrl.mockRejectedValueOnce(new Error('Attachment exceeds maximum allowed size'))

    const transaction = receive({ files: [oversizedImage] })
    const wrapper = mount(AChatAttachment, {
      props: { transaction, partnerId: PARTNER, dataId: '1' },
      global: {
        plugins: createPlugins(),
        directives: { touch: {}, longpress: {} },
        stubs: {
          QuotedMessage: true,
          AChatImageModal: {
            props: ['files', 'modal', 'index'],
            template:
              '<div class="modal-open-stub">{{ files[index]?.id }}:{{ files[index]?.size }}</div>'
          },
          VRow: { template: '<div><slot /></div>' },
          VImg: { template: '<div class="v-img-stub" @click="$emit(\'click\')"><slot /></div>' },
          VIcon: true,
          VTooltip: true,
          VFadeTransition: true
        }
      }
    })
    await flushPromises()

    // Inline auto-load is capped at 10 MiB
    expect(getAttachmentUrl).toHaveBeenCalledWith({
      cid: 'bafkreipreview12mb',
      publicKey: partner.publicKey,
      nonce: 'preview-nonce',
      size: 10 * 1024 * 1024
    })
    expect(wrapper.find('.a-chat-image__error').exists()).toBe(true)

    // Clicking the error tile opens the modal with the full file metadata (including its 12 MiB size)
    await wrapper.find('.v-img-stub').trigger('click')
    await flushPromises()

    expect(wrapper.find('.modal-open-stub').text()).toBe(`bafkreifull12mb:${twelveMb}`)
  })
})

describe('images in a message', () => {
  const isShownAsImage = (extension?: string) =>
    mountAttachment(receive({ files: [{ ...image, extension }] }))
      .find('.v-img-stub')
      .exists()

  it.each(['JPG', 'Png', 'gif', 'webp'])('shows a %s file as an image', (extension) => {
    expect(isShownAsImage(extension)).toBe(true)
  })

  it.each(['svg', 'heic', 'pdf', undefined])('shows a %s file as a document', (extension) => {
    expect(isShownAsImage(extension)).toBe(false)
  })

  it('offers to load an image again if it could not be loaded in the viewer', async () => {
    getAttachmentUrl.mockRejectedValueOnce(new Error('No nodes'))
    const wrapper = mount(AChatImageModalItem as any, {
      props: { transaction: receive({ files: [image] }), file: image },
      global: {
        plugins: createPlugins(),
        stubs: {
          VCarouselItem: { props: ['src'], template: '<div :data-src="src"><slot /></div>' },
          VBtn: { template: '<button><slot /></button>' },
          VIcon: true,
          VProgressCircular: true
        }
      }
    })
    expect(wrapper.find('v-progress-circular-stub').exists()).toBe(true)
    await flushPromises()
    expect(wrapper.text()).toContain('chats.image_loading_error')

    await wrapper.find('button').trigger('click')
    await flushPromises()

    expect(wrapper.attributes('data-src')).toBe('blob:url')
    expect(wrapper.find('button').exists()).toBe(false)
  })
})

describe('key of the files in a message', () => {
  const content = new Uint8Array([1, 2, 3, 4])

  /** `/api/chats/get` returns `recipientPublicKey: null` */
  const sent = (changes = {}) =>
    receive(
      { files: [image] },
      {
        senderId: ME,
        recipientId: PARTNER,
        senderPublicKey: me.publicKey,
        recipientPublicKey: null,
        ...changes
      }
    )

  const mountModalItem = (transaction: any) =>
    mount(AChatImageModalItem as any, {
      props: { transaction, file: image },
      global: { plugins: createPlugins(), stubs: { VCarouselItem: true } }
    })

  const downloadFromModal = async (transaction: any) => {
    const wrapper = mount(AChatImageModal as any, {
      props: { transaction, files: [image], index: 0, modal: true },
      global: { plugins: createPlugins(), stubs: { VDialog: true } }
    })
    // The link of the browser download is not followed in the tests
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await (wrapper.vm as any).downloadFile()
    click.mockRestore()
  }

  const places = [
    ['preview', (transaction: any) => mountLoader(transaction, image)],
    ['image viewer', mountModalItem],
    ['download', downloadFromModal]
  ] as const

  it.each(places)('decrypts a sent file without the key of the recipient: %s', async (_n, open) => {
    cachedKeys[PARTNER] = partner.publicKey
    const encoded = adamant.encodeBinary(content, partner.publicKey, me.privateKey)
    const decrypted: unknown[] = []
    getAttachmentUrl.mockImplementation(async ({ publicKey }) => {
      decrypted.push(
        adamant.decodeBinary(
          new Uint8Array(encoded.binary),
          publicKey,
          me.privateKey,
          encoded.nonce
        )
      )
      return 'blob:url'
    })

    await open(sent())
    await flushPromises()

    expect(decrypted).toEqual([content])
  })

  it.each(places)('uses the key carried by a received message: %s', async (_name, open) => {
    await open(receive({ files: [image] }))
    await flushPromises()

    expect(getAttachmentUrl.mock.calls.map(([payload]) => payload.publicKey)).toEqual([
      partner.publicKey
    ])
  })

  it.each(places)('ignores a key that belongs to another address: %s', async (_name, open) => {
    cachedKeys[PARTNER] = partner.publicKey
    await open(sent({ recipientPublicKey: stranger.publicKey }))
    await open(receive({ files: [image] }, { senderPublicKey: stranger.publicKey }))

    cachedKeys[PARTNER] = stranger.publicKey
    await open(sent())
    await flushPromises()

    const keys = getAttachmentUrl.mock.calls.map(([payload]) => payload.publicKey)
    expect(keys).toContain(partner.publicKey)
    expect(keys).not.toContain(stranger.publicKey)
  })

  it('loads the preview once the key of the recipient becomes known', async () => {
    getAttachmentUrl.mockImplementation(async ({ publicKey }) => {
      if (!publicKey) throw new TypeError('No key')
      return 'blob:url'
    })
    const wrapper = mountLoader(sent(), image)
    await flushPromises()
    expect(wrapper.text()).toBe('none')

    cachedKeys[PARTNER] = partner.publicKey
    await flushPromises()

    expect(wrapper.text()).toBe('blob:url')
  })
})
