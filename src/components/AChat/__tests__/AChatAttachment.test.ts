import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { createI18n } from 'vue-i18n'
import { createStore } from 'vuex'

// Imported by the crypto helpers of the chat, and not needed here
vi.mock('@/store', () => ({ default: { state: { options: {} }, getters: {} } }))

import AChatAttachment from '../AChatAttachment/AChatAttachment.vue'
import { AChatFileLoader } from '../AChatAttachment/AChatFileLoader'
import { startNewSession } from '@/lib/accountSession'
import { normalizeMessage } from '@/lib/chat/helpers/normalizeMessage'

const ME = 'U1111111111111111111'
const PARTNER = 'U2222222222222222222'
const file = { id: 'bafkreia', nonce: 'ab', size: 10, name: 'report', extension: 'pdf' }
const image = { id: 'bafkreib', nonce: 'cd', size: 20, name: 'photo', extension: 'png' }

const getAttachmentUrl = vi.fn()
const getImageUrl = vi.fn()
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
      options: { namespaced: true, state: { formatMessages: false } }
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
    senderPublicKey: 'partner key',
    recipientPublicKey: 'my key',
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

beforeEach(() => {
  queryClient = new QueryClient()
  getAttachmentUrl.mockReset().mockResolvedValue('blob:url')
  getImageUrl.mockReset()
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
      receive({ files: [image] }, { senderPublicKey: 'other key' }),
      image
    )
    await flushPromises()

    expect(forgedNonce.text()).toBe('none')
    expect(otherSender.text()).toBe('none')
    expect(getAttachmentUrl.mock.calls.map(([payload]) => payload)).toEqual([
      { cid: 'bafkreib', publicKey: 'partner key', nonce: 'cd', size: 20 },
      { cid: 'bafkreib', publicKey: 'partner key', nonce: 'ef', size: 20 },
      { cid: 'bafkreib', publicKey: 'other key', nonce: 'cd', size: 20 }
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

    const wrapper = mountLoader({ ...transaction, recipientPublicKey: 'partner key' }, local)
    await flushPromises()

    expect(wrapper.text()).toBe('blob:local')
    expect(getImageUrl).toHaveBeenCalledWith({
      cid: 'local cid',
      publicKey: 'partner key',
      nonce: 'n'
    })
    expect(getAttachmentUrl).not.toHaveBeenCalled()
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
      publicKey: 'partner key',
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
