import { describe, expect, it } from 'vitest'

import { TransactionStatus as TS } from '@/lib/constants'
import { canReferToMessage, canRetryMessage, isRejectedOutgoingMessage } from './messageActions'

const ME = 'U123456'
const localFiles = [{ file: { file: new File([], 'a.png') }, loading: false, error: null }]
const message = (changes: object) =>
  ({ id: '1', type: 'message', senderId: ME, status: TS.CONFIRMED, ...changes }) as any

describe('message actions', () => {
  it('allows sending a rejected message again', () => {
    expect(canRetryMessage(message({ status: TS.REJECTED }), ME)).toBe(true)
    expect(canRetryMessage(message({}), ME)).toBe(false)
    expect(canRetryMessage(message({ status: TS.REJECTED, senderId: 'U2' }), ME)).toBe(false)
  })

  it('allows sending a rejected attachment again only while its files are available', () => {
    const attachment = message({ type: 'attachment', status: TS.REJECTED })

    expect(isRejectedOutgoingMessage(attachment, ME)).toBe(true)
    expect(canRetryMessage(attachment, ME)).toBe(false)
    expect(canRetryMessage({ ...attachment, localFiles }, ME)).toBe(true)
    // What an older version could restore from IndexedDB
    expect(canRetryMessage({ ...attachment, localFiles: [{ file: { file: {} } }] }, ME)).toBe(false)
  })

  it('does not allow replying to a message that has no transaction ID', () => {
    const attachment = message({ type: 'attachment', status: TS.PENDING })

    expect(canReferToMessage(attachment, ME)).toBe(false)
    expect(canReferToMessage(message({ status: TS.REJECTED }), ME)).toBe(false)
    expect(canReferToMessage({ ...attachment, senderId: 'U2' }, ME)).toBe(true)
    expect(canReferToMessage({ ...attachment, status: TS.REGISTERED }, ME)).toBe(true)
    // The ID of a text message is known before it is sent
    expect(canReferToMessage(message({ status: TS.PENDING }), ME)).toBe(true)
  })
})
