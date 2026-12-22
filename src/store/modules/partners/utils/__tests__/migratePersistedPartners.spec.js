import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getStored, modulesGetAll } = vi.hoisted(() => ({
  getStored: vi.fn(),
  modulesGetAll: vi.fn()
}))

vi.mock('@/lib/adamant-api', () => ({ getStored }))
vi.mock('@/lib/store-crypto-address', () => ({
  parseCryptoAddressesKVStxs: () => ({
    mainAddress: 'verified address',
    addressesCount: 1,
    storedAddresses: ['verified address']
  })
}))
vi.mock('@/lib/idb/stores/Modules', () => ({ default: { getAll: modulesGetAll } }))
vi.mock('@/lib/idb/stores/Chats', () => ({ default: { getAll: async () => [] } }))
vi.mock('@/lib/idb/stores/Security', () => ({ default: { getAll: async () => [] } }))

import { createStore } from 'vuex'
import partners from '@/store/modules/partners'

// The common test setup replaces it with a stub
const { applyPersistedState, readPersistedState, toPersistedModule } =
  await vi.importActual('@/lib/idb/state')

const PARTNER = 'U2707535059340134112'

/** Opens the app with the given `partners` module saved in IndexedDB */
async function restore(saved) {
  modulesGetAll.mockResolvedValue([{ name: 'partners', value: saved }])
  const store = createStore({ modules: { partners: { namespaced: true, ...partners } } })
  applyPersistedState(store, await readPersistedState())

  return store
}

const fetchAddress = (store, records) =>
  store.dispatch('partners/fetchAddress', { crypto: 'DOGE', partner: PARTNER, records })

describe('wallet addresses of contacts saved in IndexedDB', () => {
  beforeEach(() => {
    getStored.mockReset().mockResolvedValue([{}])
  })

  const legacyList = {
    [PARTNER]: {
      displayName: 'Alice',
      DOGE: 'unverified address',
      DOGE_verifyTimestamp: Date.now(),
      DOGE_inconsistency: ['unverified address', 'one more']
    },
    U1: { ETH: 'unverified address', ETH_verifyTimestamp: Date.now() },
    U2: null
  }

  it('are dropped if an older version has saved them', async () => {
    const store = await restore({ lastChange: 5, lastUpdate: 7, list: legacyList })

    expect(store.state.partners.list[PARTNER]).toEqual({ displayName: 'Alice' })
    expect(store.state.partners.list).not.toHaveProperty('U1')
    expect(store.state.partners).toMatchObject({ lastChange: 5, lastUpdate: 7 })

    await expect(fetchAddress(store)).resolves.toBe('verified address')
    await expect(fetchAddress(store, 2)).resolves.toEqual(['verified address'])
    expect(getStored).toHaveBeenCalledTimes(1)
  })

  it('keeps the built-in contacts', async () => {
    const store = await restore({ list: {} })
    const fresh = createStore({ modules: { partners: { namespaced: true, ...partners } } })

    expect(store.state.partners.list).toEqual(fresh.state.partners.list)
  })

  it('are reused if this version has verified them', async () => {
    const store = await restore({ list: legacyList })
    await fetchAddress(store)

    const reopened = await restore(toPersistedModule('partners', store.state.partners))
    getStored.mockClear()

    await expect(fetchAddress(reopened)).resolves.toBe('verified address')
    expect(getStored).not.toHaveBeenCalled()
  })

  it.each([[undefined], [null], [{ list: null }], [{}]])('tolerates %j', async (saved) => {
    await expect(restore(saved)).resolves.toBeDefined()
  })
})
