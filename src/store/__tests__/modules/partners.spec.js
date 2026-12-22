import { beforeEach, describe, expect, it, vi } from 'vitest'

const storeValueMock = vi.fn(() => Promise.resolve({ success: true }))

vi.mock('@/lib/adamant-api', () => ({
  storeValue: (...args) => storeValueMock(...args),
  getStored: vi.fn(() => Promise.resolve(null))
}))

vi.mock('@/lib/store-crypto-address', () => ({
  parseCryptoAddressesKVStxs: vi.fn(() => null)
}))

import {
  ADELINA_AI_CHAT_ID,
  BOUNTY_BOT_CHAT_ID,
  BOUNTY_FOUNDATION_WALLET_CHAT_ID,
  EXCHANGE_BOT_CHAT_ID
} from '@/lib/chat/meta/chat-meta'
import actions from '@/store/modules/partners/partner-actions'
import { createPartnersListState } from '@/store/modules/partners/utils/createPartnersListState'

describe('partners actions.saveContactsList', () => {
  beforeEach(() => {
    storeValueMock.mockClear()
  })

  it('omits unchanged built-in metadata while preserving custom edits and addresses', async () => {
    const list = createPartnersListState()

    for (let i = 1; i <= 170; i++) {
      list[`U1${String(i).padStart(18, '0')}`] = { displayName: `Contact ${i}` }
    }

    // Mutate one built-in partner's displayName and add an address to another.
    list[ADELINA_AI_CHAT_ID] = { ...list[ADELINA_AI_CHAT_ID], displayName: 'Custom Adelina' }
    list[EXCHANGE_BOT_CHAT_ID] = {
      ...list[EXCHANGE_BOT_CHAT_ID],
      ETH: '0x000000000000000000000000000000000000dead'
    }

    const state = {
      list,
      lastUpdate: Date.now() - 120_000,
      lastChange: Date.now() - 60_000
    }

    await actions.saveContactsList({ state })

    expect(storeValueMock).toHaveBeenCalledTimes(1)
    const [key, payload, encrypted] = storeValueMock.mock.calls[0]

    expect(key).toBe('contact_list')
    expect(encrypted).toBe(true)
    expect(payload[BOUNTY_BOT_CHAT_ID]).toBeUndefined()
    expect(payload[BOUNTY_FOUNDATION_WALLET_CHAT_ID]).toBeUndefined()
    expect(payload[ADELINA_AI_CHAT_ID]).toMatchObject({ displayName: 'Custom Adelina' })
    expect(payload[EXCHANGE_BOT_CHAT_ID]).toMatchObject({
      ETH: '0x000000000000000000000000000000000000dead'
    })
    expect(payload[`U1${String(1).padStart(18, '0')}`]).toEqual({ displayName: 'Contact 1' })
    expect(payload[`U1${String(170).padStart(18, '0')}`]).toEqual({ displayName: 'Contact 170' })
    expect(Object.keys(payload)).toHaveLength(172)
    expect(JSON.stringify(payload).length).toBeLessThan(JSON.stringify(list).length)
  })

  it('does not broadcast contact list overwrite before initial KVS contacts have loaded', async () => {
    const state = {
      list: createPartnersListState(),
      lastUpdate: 0,
      lastChange: Date.now() - 60_000
    }

    await actions.saveContactsList({ state })
    expect(storeValueMock).not.toHaveBeenCalled()
  })
})
