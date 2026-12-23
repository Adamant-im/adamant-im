import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'vuex'

vi.mock('@/lib/nodes/ipfs/index', () => ({ ipfs: {} }))
vi.mock('@/hooks/useConsiderOffline.js', () => ({
  useConsiderOffline: () => ({ subscribeOffline: () => () => {} })
}))
vi.mock('@/lib/adamant-api', () => ({
  getPublicKey: vi.fn(),
  signChatMessageTransaction: vi.fn()
}))

import chatModule from '@/store/modules/chat'
import { createLocalId } from '@/lib/chat/helpers/createLocalId'
import { createReaction } from '@/lib/chat/helpers'
import { TransactionStatus as TS } from '@/lib/constants'

const ACCOUNT = 'U123456'
const PARTNER = 'U654321'

describe('Store: chat messages', () => {
  let store

  const push = (message) =>
    store.commit('chat/pushMessage', {
      userId: ACCOUNT,
      message: {
        senderId: PARTNER,
        recipientId: ACCOUNT,
        message: 'text',
        type: 'message',
        status: TS.CONFIRMED,
        ...message
      }
    })
  const ids = (partnerId = PARTNER) => store.getters['chat/messages'](partnerId).map(({ id }) => id)
  const reaction = (id, emoji, params = {}) => ({
    id,
    type: 'reaction',
    senderId: ACCOUNT,
    recipientId: PARTNER,
    asset: { reactto_id: '1', react_message: emoji },
    ...params
  })

  beforeEach(() => {
    store = createStore({ state: { address: ACCOUNT }, modules: { chat: chatModule } })
    store.commit('chat/reset')
  })

  it('keeps messages in chronological order as they arrive', () => {
    push({ id: '2', timestamp: 20 })
    push({ id: '1', timestamp: 10 })
    expect(ids()).toEqual(['1', '2'])

    push({ id: '3', timestamp: 15 })
    expect(ids()).toEqual(['1', '3', '2'])

    store.commit('chat/reset')
    push({ id: '4', timestamp: 5 })
    expect(ids()).toEqual(['4'])
  })

  it('does not sort the messages of a chat again when another chat changes', () => {
    push({ id: '1', timestamp: 10 })
    const messages = store.getters['chat/messages'](PARTNER)

    push({ id: '2', senderId: 'U777', timestamp: 20 })

    expect(store.getters['chat/messages'](PARTNER)).toBe(messages)
  })

  it('finds the last unread message by time, not by the order of the chats', () => {
    push({ id: '1', timestamp: 30 })
    push({ id: '2', senderId: 'U777', timestamp: 20 })

    expect(store.getters['chat/lastUnreadMessage'].id).toBe('1')
  })

  it('shows the last reaction that was not rejected', () => {
    push({ id: '1', timestamp: 10 })
    push(reaction('2', '👍', { timestamp: 20 }))
    push(reaction('3', '🔥', { timestamp: 30, status: TS.REJECTED }))
    push(reaction('4', '😢', { timestamp: 40, senderId: PARTNER, recipientId: ACCOUNT }))

    expect(store.getters['chat/lastReaction']('1', PARTNER, ACCOUNT).id).toBe('2')
    expect(store.getters['chat/lastReaction']('1', PARTNER, PARTNER).id).toBe('4')
    expect(store.getters['chat/lastReaction']('2', PARTNER, PARTNER)).toBe(null)
  })

  it('keeps two reactions sent within the same second', () => {
    const params = { recipientId: PARTNER, senderId: ACCOUNT, reactMessage: '👍' }
    push(createReaction({ ...params, reactToId: '1' }))
    push(createReaction({ ...params, reactToId: '2' }))

    expect(ids()).toHaveLength(2)
  })

  it('creates unique local IDs', () => {
    expect(new Set(Array.from({ length: 100 }, createLocalId)).size).toBe(100)
  })

  it('finds the message about a transfer of another coin by its hash', () => {
    expect(store.getters['chat/messageByHash']('0xabc')).toBeUndefined()

    push({ id: '1', timestamp: 1 })
    push({ id: '2', timestamp: 2, type: 'ETH', hash: '0xabc', message: 'For coffee' })

    expect(store.getters['chat/messageByHash']('0xabc')).toMatchObject({
      id: '2',
      message: 'For coffee'
    })
  })
})
