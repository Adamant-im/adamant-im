import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'vuex'
import { createApp, nextTick, reactive } from 'vue'

const { uploadFile } = vi.hoisted(() => ({ uploadFile: vi.fn() }))

vi.mock('@/lib/nodes/ipfs/index', () => ({ ipfs: {} }))
vi.mock('@/lib/files', async (importOriginal) => ({ ...(await importOriginal()), uploadFile }))
vi.mock('@/hooks/useConsiderOffline.js', () => ({
  useConsiderOffline: () => ({ subscribeOffline: () => () => {} })
}))
vi.mock('@/lib/adamant-api', () => ({
  getPublicKey: vi.fn(),
  signChatMessageTransaction: vi.fn()
}))

import chatModule from '@/store/modules/chat'
import * as chatHelpers from '@/lib/chat/helpers'
import { useResendPendingMessages } from '@/hooks/useResendPendingMessages'
import { startNewSession } from '@/lib/accountSession'
import { CryptosInfo, MessageType, TransactionStatus as TS } from '@/lib/constants'
import { AllNodesOfflineError } from '@/lib/nodes/utils/errors'

const ACCOUNT = 'U123456'
const PARTNER = 'U654321'
const MESSAGE_ID = 'local-id'
const WAITING_TIME = Number(CryptosInfo.ADM.timeout.attachment)
const files = [{ cid: 'cid-1', encoded: { nonce: 'n' }, file: { name: 'a.bin', size: 1 } }]

describe('Store: chat retries of pending messages', () => {
  let store
  let nodes
  let queueMessage

  const wait = (ms, result) => new Promise((resolve) => setTimeout(() => resolve(result), ms))
  const currentMessage = () => store.state.chat.chats[PARTNER].messages[0]
  const retryAttachment = () =>
    store.dispatch('chat/resendAttachment', {
      recipientId: PARTNER,
      messageId: MESSAGE_ID,
      files,
      cids: [['cid-1']]
    })

  /** Puts a message into the state it has after a failed first attempt */
  function addPendingMessage(type) {
    const timeout = setTimeout(
      () =>
        store.dispatch('chat/rejectPendingMessage', {
          messageId: MESSAGE_ID,
          recipientId: PARTNER
        }),
      WAITING_TIME
    )
    store.commit('chat/pushMessage', {
      userId: ACCOUNT,
      message: {
        id: MESSAGE_ID,
        senderId: ACCOUNT,
        recipientId: PARTNER,
        message: 'text',
        type: 'message',
        status: TS.PENDING,
        timestamp: 1
      }
    })
    store.commit('chat/addPendingMessage', {
      messageId: MESSAGE_ID,
      recipientId: PARTNER,
      type,
      timeout,
      expiresAt: Date.now() + WAITING_TIME,
      ...(type === MessageType.RICH_CONTENT_MESSAGE && { files, cids: [['cid-1']] })
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    startNewSession()
    nodes = reactive({ adm: 'offline', ipfs: 'offline' })
    store = createStore({
      state: { address: ACCOUNT, options: {} },
      modules: {
        chat: chatModule,
        nodes: {
          namespaced: true,
          getters: {
            adm: () => [{ status: nodes.adm }],
            ipfs: () => [{ status: nodes.ipfs }]
          }
        },
        attachment: {
          namespaced: true,
          getters: { getUploadProgress: () => () => 0 },
          mutations: { setUploadProgress() {}, resetUploadProgress() {} }
        }
      }
    })
    uploadFile.mockReset().mockImplementation(() => wait(20_000, { cids: ['cid-1'] }))
    queueMessage = vi
      .spyOn(chatHelpers, 'queueMessage')
      .mockImplementation(() => wait(1_000, { success: true, transactionId: '100' }))
  })

  afterEach(() => {
    store.commit('chat/reset')
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('uploads and sends an attachment once when both ADM and IPFS nodes come back', async () => {
    addPendingMessage(MessageType.RICH_CONTENT_MESSAGE)
    const app = createApp({
      setup() {
        useResendPendingMessages()
        return () => null
      }
    })
    app.use(store).mount(document.createElement('div'))

    nodes.adm = 'online'
    nodes.ipfs = 'online'
    await nextTick()
    await vi.advanceTimersByTimeAsync(5_000)
    nodes.ipfs = 'offline'
    await nextTick()
    nodes.ipfs = 'online'
    await nextTick()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(uploadFile).toHaveBeenCalledTimes(1)
    expect(queueMessage).toHaveBeenCalledTimes(1)
    expect(currentMessage()).toMatchObject({ id: '100', status: TS.REGISTERED })
    expect(store.state.chat.pendingMessages).toEqual({})
    app.unmount()
  })

  it('sends a text message once when a retry is repeated', async () => {
    addPendingMessage(MessageType.BASIC_ENCRYPTED_MESSAGE)
    const payload = { recipientId: PARTNER, messageId: MESSAGE_ID }

    const retries = Promise.all([
      store.dispatch('chat/resendMessage', payload),
      store.dispatch('chat/resendMessage', payload)
    ])
    await vi.advanceTimersByTimeAsync(1_000)
    await retries

    expect(queueMessage).toHaveBeenCalledTimes(1)
    expect(currentMessage()).toMatchObject({ id: '100', status: TS.REGISTERED })
  })

  it('does not reject an attachment while its retry is running', async () => {
    addPendingMessage(MessageType.RICH_CONTENT_MESSAGE)
    await vi.advanceTimersByTimeAsync(WAITING_TIME - 10_000)

    const retry = retryAttachment()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(currentMessage().status).toBe(TS.PENDING)

    await vi.advanceTimersByTimeAsync(10_000)
    await retry
    expect(currentMessage()).toMatchObject({ id: '100', status: TS.REGISTERED })
    expect(queueMessage).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['at the original time', 60_000, 40_000],
    ['right after a retry that took longer', 10_000, 0]
  ])('rejects an attachment %s if the nodes are still offline', async (_name, left, stillLeft) => {
    addPendingMessage(MessageType.RICH_CONTENT_MESSAGE)
    await vi.advanceTimersByTimeAsync(WAITING_TIME - left)
    uploadFile.mockImplementation(() =>
      wait(20_000).then(() => Promise.reject(new AllNodesOfflineError('ipfs')))
    )

    const retry = retryAttachment().catch((error) => error)
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(retry).resolves.toBeInstanceOf(AllNodesOfflineError)

    if (stillLeft > 0) {
      await vi.advanceTimersByTimeAsync(stillLeft - 1)
      expect(currentMessage().status).toBe(TS.PENDING)
      await vi.advanceTimersByTimeAsync(1)
    }
    expect(currentMessage().status).toBe(TS.REJECTED)
    expect(store.state.chat.pendingMessages).toEqual({})
    expect(queueMessage).not.toHaveBeenCalled()
  })

  it('allows another retry after the previous one has ended', async () => {
    addPendingMessage(MessageType.RICH_CONTENT_MESSAGE)
    uploadFile.mockRejectedValueOnce(new AllNodesOfflineError('ipfs'))
    await expect(retryAttachment()).rejects.toBeInstanceOf(AllNodesOfflineError)

    const retry = retryAttachment()
    await vi.advanceTimersByTimeAsync(21_000)
    await retry
    expect(uploadFile).toHaveBeenCalledTimes(2)
    expect(currentMessage().status).toBe(TS.REGISTERED)
  })
})
