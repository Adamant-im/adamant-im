import { describe, expect, it } from 'vitest'
import { normalizePassphrase } from './passphrase'

describe('normalizePassphrase', () => {
  it('keeps a valid passphrase as is', () => {
    expect(normalizePassphrase('abandon ability able')).toBe('abandon ability able')
  })

  it('ignores letter case, line breaks and extra spaces', () => {
    expect(normalizePassphrase(' Abandon  ability\nable\r\n')).toBe('abandon ability able')
  })

  it('returns an empty string if there are no words', () => {
    expect(normalizePassphrase(' \n')).toBe('')
  })
})
