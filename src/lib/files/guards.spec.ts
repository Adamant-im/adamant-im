import { describe, expect, it } from 'vitest'
import { isFileAsset, isLocalFile } from './guards'

const file = {
  id: 'bafkreia',
  nonce: 'ab'.repeat(24),
  size: 10,
  name: 'photo',
  extension: 'png',
  mimeType: 'image/png',
  resolution: [10, 20],
  duration: undefined,
  preview: { id: 'bafkreib', nonce: 'cd'.repeat(24), extension: 'png' }
}

describe('isFileAsset', () => {
  it.each([
    ['a complete description', file],
    ['only the required fields', { id: file.id, nonce: file.nonce }],
    [
      'null instead of the fields left out',
      {
        ...file,
        name: null,
        extension: null,
        mimeType: null,
        size: null,
        duration: null,
        resolution: null,
        preview: null
      }
    ],
    ['unknown fields', { ...file, caption: { text: 'new field' } }],
    // Sent by the app in April and May 2025
    ['empty nonces', { ...file, nonce: '', preview: { ...file.preview, nonce: '', extension: '' } }]
  ])('accepts %s', (_name, value) => {
    expect(isFileAsset(value)).toBe(true)
  })

  it.each([[null], [undefined], ['bafkreia'], [5], [[]], [{}]])('refuses %j', (value) => {
    expect(isFileAsset(value)).toBe(false)
  })

  it.each([
    ['id', undefined],
    ['id', ''],
    ['id', { toString: 'x' }],
    ['nonce', undefined],
    ['nonce', 5],
    ['name', { a: 1 }],
    ['extension', 5],
    ['mimeType', []],
    ['size', '10'],
    ['duration', 'long'],
    ['resolution', 'wide'],
    ['preview', 'bafkreib'],
    ['preview', {}],
    ['preview', { id: 'bafkreib', nonce: null }],
    ['preview', { id: 'bafkreib', nonce: 'cd', extension: 5 }]
  ])('refuses a file with %s: %j', (field, value) => {
    expect(isFileAsset({ ...file, [field]: value })).toBe(false)
  })
})

describe('isLocalFile', () => {
  it('recognizes a file chosen on this device', () => {
    expect(isLocalFile({ file: { file: new File([], 'a.txt') }, loading: true, error: null })).toBe(
      true
    )
  })

  it.each([[null], [undefined], ['file'], [{ file: null }], [{ file: { file: {} } }], [file]])(
    'refuses %j',
    (value) => {
      expect(isLocalFile(value)).toBe(false)
    }
  )
})
