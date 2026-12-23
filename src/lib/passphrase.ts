/**
 * Brings a passphrase to the only form that is valid: lowercase words divided by single spaces.
 *
 * A pasted or scanned passphrase often has a line break at the end, and mobile keyboards start it
 * with a capital letter. Neither changes the passphrase, so neither should be an error.
 */
export const normalizePassphrase = (passphrase: string): string =>
  passphrase.trim().toLowerCase().split(/\s+/).join(' ')
