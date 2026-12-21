import { createPartnersListState } from './utils/createPartnersListState'

export default () => {
  return {
    lastChange: 0,
    lastUpdate: 0,
    list: createPartnersListState(),
    // Ephemeral display-name suggestions (e.g. from deep-link `label` parameters).
    // Never persisted to IndexedDB or KVS until the user explicitly saves a contact name.
    transientNames: {},
    // Tells the list saved by this version from one with addresses cached before their KVS records
    // were verified. See `migratePersistedPartners()`
    areAddressesVerified: true
  }
}
