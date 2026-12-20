import { createPartnersListState } from './utils/createPartnersListState'

export default () => {
  return {
    lastChange: 0,
    lastUpdate: 0,
    list: createPartnersListState(),
    // Tells the list saved by this version from one with addresses cached before their KVS records
    // were verified. See `migratePersistedPartners()`
    areAddressesVerified: true
  }
}
