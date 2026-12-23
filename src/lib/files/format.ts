import { MAX_FILE_EXTENSION_DISPLAY_LENGTH } from '@/lib/constants'

/**
 * Format size in a human-readable format.
 * @param size - Size of the file in bytes
 * @returns An empty string if the size is unknown
 */
export function formatBytes(size?: number | null) {
  // The sender of a file may leave its size out
  if (typeof size !== 'number' || !Number.isFinite(size)) return ''

  if (size < 1024) {
    return size + ' B'
  } else if (size < 1024 ** 2) {
    return Math.floor(size / 1024) + ' KB'
  } else if (size < 1024 ** 3) {
    return Math.floor(size / 1024 ** 2) + ' MB'
  } else {
    return parseFloat((size / 1024 ** 3).toFixed(2)) + ' GB'
  }
}

/**
 * Extract extension from filename.
 * @param fileName
 * @returns Returns `undefined` if the file has no extension
 */
export function extractFileExtension(fileName: string) {
  if (!fileName.includes('.')) {
    return
  }

  return fileName.split('.').at(-1)
}

/** Images that every supported browser can show */
const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp']

/**
 * Whether a received file can be shown as an image. SVG is left out on purpose: it is a document
 * that may contain scripts and links.
 */
export function isImageExtension(extension?: string | null) {
  return IMAGE_EXTENSIONS.includes(extension?.toLowerCase() ?? '')
}

export function formatFileExtension(extension?: string) {
  if (extension && extension.length <= MAX_FILE_EXTENSION_DISPLAY_LENGTH) {
    return extension.toUpperCase()
  }

  return 'File'
}

/**
 * Extract filename omitting extension
 * @param fileName
 */
export function extractFileName(fileName: string) {
  if (!fileName.includes('.')) {
    return fileName
  }

  return fileName.split('.').slice(0, -1).join('.')
}
