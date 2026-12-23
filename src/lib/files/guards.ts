import { FileAsset } from '@/lib/adamant-api/asset'
import { LocalFile } from './types'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFilledString = (value: unknown) => typeof value === 'string' && value.length > 0

/** Other ADAMANT clients may send `null` for a field they leave out */
const isMissing = (value: unknown) => value === undefined || value === null

const MAX_IMAGE_RESOLUTION = 100_000

const isOptional = (value: unknown, type: 'string' | 'number') =>
  isMissing(value) || typeof value === type

const isOptionalNonNegativeNumber = (value: unknown) =>
  isMissing(value) || (typeof value === 'number' && Number.isFinite(value) && value >= 0)

const isValidResolution = (value: unknown) =>
  isMissing(value) ||
  (Array.isArray(value) &&
    value.length === 2 &&
    value.every(
      (dim) =>
        typeof dim === 'number' && Number.isFinite(dim) && dim >= 1 && dim <= MAX_IMAGE_RESOLUTION
    ))

export function isLocalFile(file: unknown): file is LocalFile {
  return isRecord(file) && isRecord(file.file) && file.file.file instanceof File
}

/**
 * Checks a file description received in a message. The sender controls every field of it, so it
 * must be checked before the interface reads them.
 *
 * An empty nonce is accepted: there are such messages on the blockchain. Their files cannot be
 * decrypted, but the message itself and its comment must stay visible.
 */
export function isFileAsset(file: unknown): file is FileAsset {
  if (!isRecord(file)) return false

  const { id, nonce, preview } = file
  const isPreviewValid =
    isMissing(preview) ||
    (isRecord(preview) &&
      typeof preview.id === 'string' &&
      typeof preview.nonce === 'string' &&
      isOptional(preview.extension, 'string'))

  return (
    isFilledString(id) &&
    typeof nonce === 'string' &&
    isOptional(file.name, 'string') &&
    isOptional(file.extension, 'string') &&
    isOptional(file.mimeType, 'string') &&
    isOptionalNonNegativeNumber(file.size) &&
    isOptionalNonNegativeNumber(file.duration) &&
    isValidResolution(file.resolution) &&
    isPreviewValid
  )
}
