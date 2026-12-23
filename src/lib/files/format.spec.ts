import { describe, expect, it } from 'vitest'

import { formatBytes, isImageExtension } from './format'

describe('formatBytes', () => {
  it('formats a size', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(5 * 1024 ** 2)).toBe('5 MB')
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.5 GB')
  })

  it.each([undefined, null, NaN])('shows nothing if the size is %s', (size) => {
    expect(formatBytes(size)).toBe('')
  })
})

describe('isImageExtension', () => {
  it('ignores the case', () => {
    expect(isImageExtension('JPG')).toBe(true)
    expect(isImageExtension('jpeg')).toBe(true)
  })

  it.each(['svg', 'heic', 'pdf', '', null, undefined])('rejects %s', (extension) => {
    expect(isImageExtension(extension)).toBe(false)
  })
})
