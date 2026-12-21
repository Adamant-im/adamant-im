export const NATIVE_ATTACHMENT_DIRECTORY = 'attachments'

// Strip ASCII control chars, DEL, and all Unicode Format characters (\p{Cf}, including bidi
// overrides/isolates and zero-width characters such as \u200B-\u200F, \u202E, \u2060, \uFEFF).
/* eslint-disable no-control-regex */
const UNSAFE_FILENAME_CHARS_RE = /[\u0000-\u001F\u007F\p{Cf}]/gu
/* eslint-enable no-control-regex */

export const BLOCKED_NATIVE_ATTACHMENT_EXTENSIONS = new Set([
  'apk',
  'apks',
  'apkm',
  'xapk',
  'aab',
  'html',
  'htm',
  'shtml',
  'xhtml',
  'mht',
  'mhtml',
  'hta',
  'svg',
  'svgz',
  'xml',
  'js',
  'mjs',
  'cjs',
  'ps1',
  'vbs',
  'wsf',
  'dex',
  'jar',
  'sh',
  'bat',
  'cmd',
  'exe',
  'msi',
  'scr',
  'pif',
  'lnk',
  'dmg',
  'mobileconfig'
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
    .replace(/[\s.]+$/, '')

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback
  }

  return cleaned
}

export function sanitizeAttachmentExtension(extension: unknown): string {
  const cleaned = String(extension ?? '')
    .replace(UNSAFE_FILENAME_CHARS_RE, '')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[\s.]+$/, '')

  if (!cleaned || /[/\\.]/.test(cleaned)) {
    return ''
  }

  return cleaned
}

export function buildSafeAttachmentFileName(
  name: unknown,
  extension?: unknown,
  fallback = 'unnamed'
): string {
  const safeName = sanitizeAttachmentFileName(String(name ?? ''), '')
  const safeExt = sanitizeAttachmentExtension(extension)

  if (!safeName) {
    return safeExt ? `${fallback}.${safeExt}` : fallback
  }

  return safeExt ? `${safeName}.${safeExt}` : safeName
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
    .replace(/[\s.]+$/, '')
  if (!raw) return false

  const ext = raw.includes('.')
    ? getAttachmentExtension(raw)
    : raw.replace(/^\.+/, '').toLowerCase()

  return BLOCKED_NATIVE_ATTACHMENT_EXTENSIONS.has(ext)
}

export function isAllowedNativeAttachmentExtension(filenameOrExt: string): boolean {
  const raw = String(filenameOrExt ?? '')
    .replace(UNSAFE_FILENAME_CHARS_RE, '')
    .trim()
    .replace(/[\s.]+$/, '')
  if (!raw) return false

  const ext = raw.includes('.')
    ? getAttachmentExtension(raw)
    : raw.replace(/^\.+/, '').toLowerCase()

  if (!ext || BLOCKED_NATIVE_ATTACHMENT_EXTENSIONS.has(ext)) {
    return false
  }

  return Object.prototype.hasOwnProperty.call(SAFE_NATIVE_MIME_TYPES, ext)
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
