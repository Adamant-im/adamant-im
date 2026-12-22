type PersistedPartners = {
  areAddressesVerified?: boolean
  list?: Record<string, { displayName?: unknown } | null | undefined>
  [key: string]: unknown
}

/**
 * Drops the wallet addresses saved by the versions that did not verify KVS records.
 *
 * Such an address, together with its `_verifyTimestamp`, would be taken for a fresh and checked one
 * and could get into the send form. Only contact names are kept: the addresses are fetched again
 * from signed KVS records when they are needed.
 */
export function migratePersistedPartners(
  partners: PersistedPartners | null | undefined
): PersistedPartners | null | undefined {
  if (!partners || typeof partners !== 'object' || partners.areAddressesVerified === true) {
    return partners
  }

  const contacts = Object.entries(partners.list ?? {}).flatMap(([address, contact]) =>
    typeof contact?.displayName === 'string'
      ? [[address, { displayName: contact.displayName }] as const]
      : []
  )

  return { ...partners, list: Object.fromEntries(contacts), areAddressesVerified: true }
}
