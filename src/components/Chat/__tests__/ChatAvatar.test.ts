import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createStore } from 'vuex'

const { getPublicKey } = vi.hoisted(() => ({ getPublicKey: vi.fn() }))

vi.mock('@/lib/adamant-api', () => ({ getPublicKey }))
vi.mock('@/lib/identicon', () => ({
  default: class {
    avatar(canvas: HTMLCanvasElement, seed: string) {
      canvas.toDataURL = () => `image of ${seed}`
    }
  }
}))

import ChatAvatar from '../ChatAvatar.vue'
import identicon from '@/store/modules/identicon'

const createTestStore = () =>
  createStore<any>({
    state: { publicKeys: {} },
    getters: { publicKey: (state) => (address: string) => state.publicKeys[address] },
    mutations: {
      setPublicKey(state, publicKey) {
        state.publicKeys.U1 = publicKey
      }
    },
    modules: { identicon }
  })

describe('ChatAvatar', () => {
  let store: ReturnType<typeof createTestStore>
  const mountAvatar = (props = {}) =>
    mount(ChatAvatar, {
      props: { userId: 'U1', usePublicKey: true, ...props },
      global: { plugins: [store] }
    })
  const image = (wrapper: ReturnType<typeof mountAvatar>) => wrapper.find('img').attributes('src')

  beforeEach(() => {
    store = createTestStore()
    getPublicKey.mockReset()
  })

  it('shows the avatar of the public key once the key is known', async () => {
    getPublicKey.mockRejectedValueOnce(new Error('No connection')).mockResolvedValue('key')
    const wrapper = mountAvatar()
    await flushPromises()
    expect(image(wrapper)).toBe('image of U1')

    store.commit('setPublicKey', 'key')
    await flushPromises()

    expect(image(wrapper)).toBe('image of key')
    expect(store.getters['identicon/avatar']('U1')).toBe('image of key')
  })

  it('does not let an avatar without a key replace the one other components show', async () => {
    getPublicKey.mockResolvedValue('key')
    const small = mountAvatar({ usePublicKey: false })
    const main = mountAvatar()
    await flushPromises()

    expect(image(main)).toBe('image of key')
    expect(image(small)).toBe('image of key')
  })
})
