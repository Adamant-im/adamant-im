export const NATIVE_ATTACHMENT_DIRECTORY = 'attachments'

// Strip ASCII control chars, DEL, and Unicode directional override/isolate controls
// (prevents RLO filename extension spoofing such as "report\u202Egpj.apk").
/* eslint-disable no-control-regex */
const UNSAFE_FILENAME_CHARS_RE =
  /[\u0000-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g
/* eslint-enable no-control-regex */

export const BLOCKED_NATIVE_ATTACHMENT_EXTENSIONS = new Set([
  'apk',
  'apks',
  'xapk',
  'aab',
  'html',
  'htm',
  'xhtml',
  'mhtml',
  'svg',
  'xml',
  'js',
  'mjs',
  'cjs',
  'dex',
  'jar',
  'sh',
  'bat',
  'cmd',
  'exe',
  'msi',
  'scr',
  'pif'
])

const SAFE_NATIVE_MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  webm: 'video/webm',
  zip: 'application/zip'
}

const getBaseName = (filename: string) => filename.replaceAll('\\', '/').split('/').at(-1) ?? ''

export function sanitizeAttachmentFileName(filename: string, fallback = 'unnamed'): string {
  const cleaned = getBaseName(String(filename ?? ''))
    .replace(UNSAFE_FILENAME_CHARS_RE, '')
    .trim()

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback
  }

  return cleaned
}

export function getAttachmentExtension(filename: string): string {
  const safeName = sanitizeAttachmentFileName(filename, '')
  const lastDot = safeName.lastIndexOf('.')
  if (lastDot <= 0 || lastDot === safeName.length - 1) {
    return ''
  }

  return safeName.slice(lastDot + 1).toLowerCase()
}

export function isBlockedNativeAttachmentExtension(filenameOrExt: string): boolean {
  const raw = String(filenameOrExt ?? '')
    .replace(UNSAFE_FILENAME_CHARS_RE, '')
    .trim()
  if (!raw) return false

  const ext = raw.includes('.')
    ? getAttachmentExtension(raw)
    : raw.replace(/^\.+/, '').toLowerCase()

  return BLOCKED_NATIVE_ATTACHMENT_EXTENSIONS.has(ext)
}

export function getSafeNativeMimeType(filename: string): string {
  const ext = getAttachmentExtension(filename)
  if (!ext || BLOCKED_NATIVE_ATTACHMENT_EXTENSIONS.has(ext)) {
    return 'application/octet-stream'
  }

  return Object.prototype.hasOwnProperty.call(SAFE_NATIVE_MIME_TYPES, ext)
    ? SAFE_NATIVE_MIME_TYPES[ext]
    : 'application/octet-stream'
}

export function getNativeAttachmentPath(filename: string) {
  const safeName = sanitizeAttachmentFileName(filename, 'unnamed')

  return `${NATIVE_ATTACHMENT_DIRECTORY}/${safeName}`
}
