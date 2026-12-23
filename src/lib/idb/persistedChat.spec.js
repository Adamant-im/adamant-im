import { describe, expect, it } from 'vitest'

import { TransactionStatus as TS } from '@/lib/constants'
import {
  rejectInterruptedMessages,
  toPersistedChat,
  toPersistedPendingMessages
} from './persistedChat'

const ADDRESS = 'U123456'

describe('toPersistedChat', () => {
  it('leaves out the files of sent attachments', () => {
    const chat = {
      offset: 25,
      messages: [
        { id: '1', type: 'message' },
        { id: '2', type: 'attachment', asset: { files: [{ id: 'cid' }] }, localFiles: [{}] }
      ]
    }

    expect(toPersistedChat(chat)).toEqual({
      offset: 25,
      messages: [
        { id: '1', type: 'message' },
        { id: '2', type: 'attachment', asset: { files: [{ id: 'cid' }] } }
      ]
    })
    // The open chat still needs them
    expect(chat.messages[1].localFiles).toHaveLength(1)
  })

  it('does not copy a chat without such files', () => {
    const chat = { messages: [{ id: '1' }] }

    expect(toPersistedChat(chat)).toBe(chat)
    expect(toPersistedChat(undefined)).toBe(undefined)
  })
})

describe('toPersistedPendingMessages', () => {
  it('keeps only the messages that can be sent after a restart', () => {
    const text = { recipientId: 'U1', type: 1 }

    expect(toPersistedPendingMessages({ 1: text, 2: { type: 2, files: [{}] } })).toEqual({
      1: text
    })
    expect(toPersistedPendingMessages(undefined)).toEqual({})
  })
})

describe('rejectInterruptedMessages', () => {
  const statuses = (messages, pendingMessages = {}) =>
    rejectInterruptedMessages({ messages }, { address: ADDRESS, pendingMessages }).messages.map(
      ({ status }) => status
    )
  const message = { id: '1', type: 'message', senderId: ADDRESS, status: TS.PENDING }

  it('rejects own messages that nothing will send', () => {
    expect(
      statuses([message, { ...message, type: 'reaction' }, { ...message, type: 'attachment' }])
    ).toEqual([TS.REJECTED, TS.REJECTED, TS.REJECTED])
  })

  it('keeps the messages that are sent when the connection is back', () => {
    expect(statuses([message], { 1: { recipientId: 'U1' } })).toEqual([TS.PENDING])
  })

  it('does not touch transfers, messages of the partner and sent messages', () => {
    expect(
      statuses([
        { ...message, type: 'ETH' },
        { ...message, senderId: 'U654321' },
        { ...message, status: TS.REGISTERED }
      ])
    ).toEqual([TS.PENDING, TS.PENDING, TS.REGISTERED])
  })
})
