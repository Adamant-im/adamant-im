import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'vuex'

const { getFile } = vi.hoisted(() => ({ getFile: vi.fn() }))

vi.mock('@/lib/attachment-api', () => ({
  AttachmentApi: class {
    getFile = getFile
    destroy() {}
  }
}))

import { startNewSession } from '@/lib/accountSession'
import attachment from './index'

const reference = { cid: 'cid', publicKey: 'alice', nonce: 'nonce' }

describe('attachment store', () => {
  let store: ReturnType<typeof createStore<any>>

  const getUrl = (changes = {}) =>
    store.dispatch('attachment/getAttachmentUrl', { ...reference, ...changes })

  beforeEach(async () => {
    let count = 0
    URL.createObjectURL = vi.fn(() => `blob:${(count += 1)}`)
    URL.revokeObjectURL = vi.fn()
    getFile.mockReset().mockResolvedValue(new Uint8Array([1]))
    store = createStore<any>({ modules: { attachment } })
    await store.dispatch('afterLogin', 'passphrase')
  })

  it('decrypts a file once', async () => {
    const url = await getUrl({ size: 5 })

    await expect(getUrl()).resolves.toBe(url)
    expect(store.getters['attachment/getImageUrl'](reference)).toBe(url)
    expect(getFile).toHaveBeenCalledTimes(1)
    expect(getFile).toHaveBeenCalledWith('cid', 'nonce', 'alice', 5)
  })

  it.each([
    ['another sender', { publicKey: 'mallory' }],
    ['another nonce', { nonce: 'forged' }]
  ])('does not show an opened file in a message with %s', async (_name, changes) => {
    await getUrl()
    getFile.mockRejectedValueOnce(new Error('Failed to decrypt'))

    await expect(getUrl(changes)).rejects.toThrow('Failed to decrypt')
    expect(store.getters['attachment/getImageUrl']({ ...reference, ...changes })).toBeUndefined()
  })

  it('uses the file chosen on this device until it is downloaded', async () => {
    store.commit('attachment/setAttachment', { ...reference, url: 'blob:local' })

    await expect(getUrl()).resolves.toBe('blob:local')
    expect(getFile).not.toHaveBeenCalled()
  })

  it('creates one URL for simultaneous requests, so that logout can revoke it', async () => {
    const urls = await Promise.all([getUrl(), getUrl()])

    expect(new Set(urls).size).toBe(1)
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)

    await store.dispatch('reset')
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(urls[0])
    expect(store.getters['attachment/getImageUrl'](reference)).toBeUndefined()
  })

  it('drops a file that arrives after the account has changed', async () => {
    let finish!: (data: Uint8Array) => void
    getFile.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))

    const pending = getUrl()
    startNewSession()
    await store.dispatch('reset')
    await store.dispatch('afterLogin', 'another passphrase')
    finish(new Uint8Array([1]))

    await expect(pending).rejects.toMatchObject({ name: 'SessionChangedError' })
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(store.getters['attachment/getImageUrl'](reference)).toBeUndefined()
  })
})
