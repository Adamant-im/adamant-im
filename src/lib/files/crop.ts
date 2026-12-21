import { extractFileExtension, extractFileName } from './format'

/** Formats with metadata and no binary stripper here: converted to JPEG if the browser reads them */
const CONVERTED_MIME_TYPES = new Set([
  'image/heic',
  'image/heif',
  'image/avif',
  'image/tiff',
  'image/bmp'
])
/** Browsers leave `File.type` empty or generic for formats they do not know, most often HEIC/RAW */
const MIME_TYPE_BY_EXTENSION: Record<string, string> = {
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  bmp: 'image/bmp',
  gif: 'image/gif',
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  pjpeg: 'image/jpeg',
  png: 'image/png',
  jxl: 'image/jxl',
  dng: 'image/x-adobe-dng',
  cr2: 'image/x-canon-cr2',
  nef: 'image/x-nikon-nef',
  arw: 'image/x-sony-arw'
}
const JPEG_QUALITY = 0.92
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** GIF application extensions that control the animation. Any other may carry metadata. */
const GIF_ANIMATION_EXTENSIONS = new Set(['NETSCAPE2.0', 'ANIMEXTS1.0'])
/**
 * Strict allowlist of visual/structural PNG chunks.
 * Preserves color profiles (`iCCP`, `sRGB`, `gAMA`, `cHRM`) so wide-gamut images keep accurate
 * colors, while dropping `eXIf`, `tEXt`, `iTXt`, `zTXt`, `tIME`, `caBX`, `dSIG`, `pHYs`, and any
 * unknown private/ancillary chunks.
 */
const PNG_ALLOWED_CHUNKS = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'sBIT',
  'bKGD',
  'hIST',
  'sPLT',
  'acTL',
  'fcTL',
  'fdAT'
])
/**
 * Strict allowlist of visual/structural WebP chunks.
 * Preserves `ICCP` color profiles while dropping `EXIF`, `XMP `, `JUMB`/C2PA, and unknown metadata.
 */
const WEBP_ALLOWED_CHUNKS = new Set(['VP8 ', 'VP8L', 'VP8X', 'ICCP', 'ANIM', 'ANMF', 'ALPH'])
const HEIC_ISOBMFF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'mif1', 'msf1'])
const AVIF_ISOBMFF_BRANDS = new Set(['avif', 'avis'])

const EXIF_HEADER = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]) // "Exif\0\0"
const JFIF_HEADER = new Uint8Array([0x4a, 0x46, 0x49, 0x46, 0x00]) // "JFIF\0"
const ICC_PROFILE_HEADER = new Uint8Array([
  0x49,
  0x43,
  0x43,
  0x5f,
  0x50,
  0x52,
  0x4f,
  0x46,
  0x49,
  0x4c,
  0x45,
  0x00 // "ICC_PROFILE\0"
])
const ADOBE_APP14_HEADER = new Uint8Array([0x41, 0x64, 0x6f, 0x62, 0x65]) // "Adobe"

function startsWithBytes(bytes: Uint8Array, prefix: Uint8Array): boolean {
  if (bytes.length < prefix.length) return false
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) return false
  }
  return true
}

/**
 * Keeps only the 14 basic JFIF header bytes of an APP0 segment with thumbnail dimensions zeroed
 * out (dropping embedded JFIF thumbnails and all JFXX / non-JFIF APP0 segments).
 */
function sanitizeJpegApp0Segment(payload: Uint8Array): Uint8Array | null {
  if (payload.length < 14 || !startsWithBytes(payload, JFIF_HEADER)) {
    return null
  }

  const sanitized = new Uint8Array(18)
  sanitized[0] = 0xff
  sanitized[1] = 0xe0
  sanitized[2] = 0x00
  sanitized[3] = 0x10 // segment length = 16 (2 length bytes + 14 basic JFIF bytes)
  sanitized.set(payload.subarray(0, 12), 4)
  sanitized[16] = 0x00 // Xthumbnail = 0
  sanitized[17] = 0x00 // Ythumbnail = 0
  return sanitized
}

/**
 * Extracts the EXIF Orientation tag (0x0112, values 1..8) from a JPEG APP1 segment payload
 * (the bytes following the 2-byte marker and 2-byte length field).
 */
export function extractExifOrientationFromApp1(payload: Uint8Array): number | null {
  if (payload.length < 14) return null
  for (let i = 0; i < EXIF_HEADER.length; i++) {
    if (payload[i] !== EXIF_HEADER[i]) return null
  }

  const tiffStart = 6
  const view = new DataView(
    payload.buffer,
    payload.byteOffset + tiffStart,
    payload.length - tiffStart
  )
  if (view.byteLength < 8) return null

  const byteOrder0 = view.getUint8(0)
  const byteOrder1 = view.getUint8(1)
  let littleEndian: boolean
  if (byteOrder0 === 0x49 && byteOrder1 === 0x49) {
    littleEndian = true
  } else if (byteOrder0 === 0x4d && byteOrder1 === 0x4d) {
    littleEndian = false
  } else {
    return null
  }

  if (view.getUint16(2, littleEndian) !== 42) return null

  const ifd0Offset = view.getUint32(4, littleEndian)
  if (ifd0Offset < 8 || ifd0Offset + 2 > view.byteLength) return null

  const entryCount = view.getUint16(ifd0Offset, littleEndian)
  const maxEntries = Math.floor((view.byteLength - (ifd0Offset + 2)) / 12)
  const safeCount = Math.min(entryCount, maxEntries)

  for (let i = 0; i < safeCount; i++) {
    const entryOffset = ifd0Offset + 2 + i * 12
    const tag = view.getUint16(entryOffset, littleEndian)
    if (tag !== 0x0112) continue

    const type = view.getUint16(entryOffset + 2, littleEndian)
    const count = view.getUint32(entryOffset + 4, littleEndian)
    if (type !== 3 || count !== 1) return null

    const orientation = view.getUint16(entryOffset + 8, littleEndian)
    return orientation >= 1 && orientation <= 8 ? orientation : null
  }

  return null
}

/**
 * Builds a minimal 36-byte JPEG APP1 EXIF segment containing only the Orientation tag (0x0112).
 * Contains no camera, timestamp, GPS, software, or thumbnail data.
 */
export function buildMinimalOrientationExifSegment(orientation: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xe1, // APP1 marker
    0x00,
    0x22, // Length = 34 bytes (includes these 2 bytes)
    0x45,
    0x78,
    0x69,
    0x66,
    0x00,
    0x00, // "Exif\0\0"
    0x4d,
    0x4d, // "MM" big-endian TIFF
    0x00,
    0x2a, // TIFF magic (42)
    0x00,
    0x00,
    0x00,
    0x08, // IFD0 offset = 8
    0x00,
    0x01, // 1 IFD0 entry
    0x01,
    0x12, // Tag 0x0112 (Orientation)
    0x00,
    0x03, // Type 3 (SHORT)
    0x00,
    0x00,
    0x00,
    0x01, // Count = 1
    0x00,
    orientation & 0xff,
    0x00,
    0x00, // Value (big-endian SHORT)
    0x00,
    0x00,
    0x00,
    0x00 // Next IFD offset = 0
  ])
}

/**
 * Strips EXIF/GPS/XMP/IPTC/comment segments from JPEG bytes without recompressing pixels.
 * Preserves only the non-identifying EXIF orientation tag (2..8) in a minimal APP1 segment so
 * rotated photos stay upright. Scans across all progressive SOS scans and truncates at EOI.
 */
export function stripJpegMetadataBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new ImageMetadataError('Not a JPEG file')
  }

  const parts: Uint8Array[] = [bytes.subarray(0, 2)]
  let offset = 2
  let preservedOrientation: number | null = null

  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      throw new ImageMetadataError('Malformed JPEG file')
    }

    // Skip fill bytes (0xFF padding)
    while (offset + 1 < bytes.length && bytes[offset + 1] === 0xff) {
      offset += 1
    }

    if (offset + 1 >= bytes.length) {
      throw new ImageMetadataError('Malformed JPEG file')
    }

    const marker = bytes[offset + 1]

    // End of Image (EOI): emit marker and drop any post-EOI trailer (e.g. Motion Photo MP4)
    if (marker === 0xd9) {
      parts.push(bytes.subarray(offset, offset + 2))
      if (preservedOrientation !== null) {
        const insertIndex = parts.length > 1 && parts[1][0] === 0xff && parts[1][1] === 0xe0 ? 2 : 1
        parts.splice(insertIndex, 0, buildMinimalOrientationExifSegment(preservedOrientation))
      }
      return concatBytes(parts)
    }

    // Standalone markers without length field (RST0..RST7, TEM)
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(bytes.subarray(offset, offset + 2))
      offset += 2
      continue
    }

    if (offset + 3 >= bytes.length) {
      throw new ImageMetadataError('Malformed JPEG file')
    }

    const segmentLength = (bytes[offset + 2] << 8) | bytes[offset + 3]
    if (segmentLength < 2 || offset + 2 + segmentLength > bytes.length) {
      throw new ImageMetadataError('Malformed JPEG file')
    }

    const segmentEnd = offset + 2 + segmentLength

    // Start of Scan (SOS): copy SOS header and scan through entropy-coded data until next marker
    if (marker === 0xda) {
      parts.push(bytes.subarray(offset, segmentEnd))
      let scanPos = segmentEnd
      let nextMarkerOffset = -1

      while (scanPos < bytes.length) {
        if (bytes[scanPos] !== 0xff) {
          scanPos += 1
          continue
        }

        if (scanPos + 1 >= bytes.length) {
          throw new ImageMetadataError('Malformed JPEG file')
        }

        const nextByte = bytes[scanPos + 1]
        if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
          // Byte-stuffed 0xFF literal or restart marker inside entropy data
          scanPos += 2
          continue
        }

        if (nextByte === 0xff) {
          scanPos += 1
          continue
        }

        nextMarkerOffset = scanPos
        break
      }

      if (nextMarkerOffset === -1) {
        throw new ImageMetadataError('Malformed JPEG file')
      }

      parts.push(bytes.subarray(segmentEnd, nextMarkerOffset))
      offset = nextMarkerOffset
      continue
    }

    if (marker === 0xe0) {
      const sanitizedApp0 = sanitizeJpegApp0Segment(bytes.subarray(offset + 4, segmentEnd))
      if (sanitizedApp0) {
        parts.push(sanitizedApp0)
      }
      offset = segmentEnd
      continue
    }

    if (marker === 0xe1 && preservedOrientation === null) {
      const orientation = extractExifOrientationFromApp1(bytes.subarray(offset + 4, segmentEnd))
      if (orientation !== null && orientation >= 2 && orientation <= 8) {
        preservedOrientation = orientation
      }
    }

    const payload = bytes.subarray(offset + 4, segmentEnd)
    const isIccProfileApp2 = marker === 0xe2 && startsWithBytes(payload, ICC_PROFILE_HEADER)
    const isAdobeColorApp14 =
      marker === 0xee && payload.length >= 12 && startsWithBytes(payload, ADOBE_APP14_HEADER)

    // Drop APP1..APP15 (EXIF/GPS/XMP/IPTC/MPF/etc.) and COM (comments), keeping only color
    // description markers (`APP2 ICC_PROFILE\0` and `APP14 Adobe`) so Display P3 / CMYK photos
    // render with accurate colors.
    const isMetadataSegment =
      ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) &&
      !isIccProfileApp2 &&
      !isAdobeColorApp14

    if (!isMetadataSegment) {
      parts.push(bytes.subarray(offset, segmentEnd))
    }

    offset = segmentEnd
  }

  throw new ImageMetadataError('Malformed JPEG file')
}

/**
 * Strips non-visual metadata chunks from PNG bytes using a strict chunk allowlist.
 */
export function stripPngMetadataBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 8 || PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) {
    throw new ImageMetadataError('Not a PNG file')
  }

  const parts: Uint8Array[] = [bytes.subarray(0, 8)]
  let offset = 8
  let sawIend = false

  while (offset + 12 <= bytes.length) {
    const length =
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0
    const chunkEnd = offset + 12 + length
    if (chunkEnd > bytes.length) {
      throw new ImageMetadataError('Malformed PNG file')
    }

    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    )

    if (PNG_ALLOWED_CHUNKS.has(type)) {
      parts.push(bytes.subarray(offset, chunkEnd))
    }

    offset = chunkEnd
    if (type === 'IEND') {
      sawIend = true
      break
    }
  }

  if (!sawIend) {
    throw new ImageMetadataError('Malformed PNG file')
  }

  return concatBytes(parts)
}

/**
 * Strips non-visual metadata chunks (EXIF, XMP, JUMB/C2PA, etc.) from WebP bytes while preserving
 * `ICCP` color profiles and keeping animations intact.
 */
export function stripWebpMetadataBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 12 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') {
    throw new ImageMetadataError('Not a WebP file')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = Math.min(bytes.length, view.getUint32(4, true) + 8)
  const parts: Uint8Array[] = [bytes.slice(0, 12)]
  let offset = 12
  let hasIccpChunk = false
  let vp8xPartIndex = -1

  while (offset + 8 <= end) {
    const type = readAscii(bytes, offset, 4)
    const size = view.getUint32(offset + 4, true)
    // Chunks are padded to an even size
    const chunkEnd = offset + 8 + size + (size % 2)
    if (offset + 8 + size > end) {
      throw new ImageMetadataError('Malformed WebP file')
    }

    if (WEBP_ALLOWED_CHUNKS.has(type)) {
      const chunk = bytes.slice(offset, Math.min(chunkEnd, end))
      if (type === 'ICCP') {
        hasIccpChunk = true
      } else if (type === 'VP8X' && chunk.length > 8) {
        chunk[8] &= ~0x0c // clear EXIF (0x08) and XMP (0x04) flags; keep ICCP (0x20) if present
        vp8xPartIndex = parts.length
      }
      parts.push(chunk)
    }

    offset = chunkEnd
  }

  if (vp8xPartIndex !== -1 && !hasIccpChunk) {
    parts[vp8xPartIndex][8] &= ~0x20
  }

  const output = concatBytes(parts)
  new DataView(output.buffer).setUint32(4, output.length - 8, true)

  return output
}

/**
 * Strips comments, plain-text extensions, and non-animation application data from GIF bytes.
 */
export function stripGifMetadataBytes(bytes: Uint8Array): Uint8Array {
  if (!['GIF87a', 'GIF89a'].includes(readAscii(bytes, 0, 6)) || bytes.length < 13) {
    throw new ImageMetadataError('Not a GIF file')
  }

  const colorTableSize = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 0x07) + 1) : 0)
  /** Returns the offset after a sequence of length-prefixed sub-blocks */
  const skipSubBlocks = (start: number) => {
    let position = start
    while (position < bytes.length && bytes[position] !== 0) {
      position += bytes[position] + 1
    }
    return position + 1
  }

  let offset = 13 + colorTableSize(bytes[10])
  if (offset > bytes.length) {
    throw new ImageMetadataError('Malformed GIF file')
  }
  const parts: Uint8Array[] = [bytes.subarray(0, offset)]
  let sawImageDescriptor = false
  let aborted = false

  while (offset < bytes.length) {
    const start = offset
    const blockType = bytes[offset]

    if (blockType === 0x3b) {
      // Trailer: anything after it is not a part of the image
      parts.push(bytes.subarray(offset, offset + 1))
      return concatBytes(parts)
    }

    let keepBlock = true
    if (blockType === 0x2c) {
      if (offset + 10 >= bytes.length) {
        aborted = true
        break
      }
      offset = skipSubBlocks(offset + 10 + colorTableSize(bytes[offset + 9]) + 1)
      if (offset > bytes.length) {
        aborted = true
        break
      }
      sawImageDescriptor = true
    } else if (blockType === 0x21) {
      if (offset + 2 >= bytes.length) {
        aborted = true
        break
      }
      const label = bytes[offset + 1]
      const isGraphicControl = label === 0xf9
      const isAllowedAnimationExtension =
        label === 0xff &&
        bytes[offset + 2] === 11 &&
        offset + 14 <= bytes.length &&
        GIF_ANIMATION_EXTENSIONS.has(readAscii(bytes, offset + 3, 11))

      keepBlock = isGraphicControl || isAllowedAnimationExtension
      offset = skipSubBlocks(offset + 2)
      if (offset > bytes.length) {
        aborted = true
        break
      }
    } else {
      aborted = true
      break
    }

    if (keepBlock) parts.push(bytes.subarray(start, offset))
  }

  // Some valid GIFs omit the trailing 0x3b trailer right after a complete block.
  // Append the missing trailer so animation is preserved and metadata stays stripped.
  if (!aborted && sawImageDescriptor && offset === bytes.length) {
    parts.push(new Uint8Array([0x3b]))
    return concatBytes(parts)
  }

  throw new ImageMetadataError('Malformed GIF file')
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length))
}

function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }

  return output
}

/** Metadata could not be removed from an image, so it must not be sent without asking the user. */
export class ImageMetadataError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImageMetadataError'
  }
}

/**
 * Detects an image MIME type from magic-byte file headers.
 */
export function detectImageMimeFromBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 8 && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    return 'image/png'
  }
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(readAscii(bytes, 0, 6))) {
    return 'image/gif'
  }
  if (
    bytes.length >= 12 &&
    readAscii(bytes, 0, 4) === 'RIFF' &&
    readAscii(bytes, 8, 4) === 'WEBP'
  ) {
    return 'image/webp'
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp'
  }
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
  ) {
    return 'image/tiff'
  }
  if (
    (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0x0a) ||
    (bytes.length >= 12 &&
      bytes[0] === 0x00 &&
      bytes[1] === 0x00 &&
      bytes[2] === 0x00 &&
      bytes[3] === 0x0c &&
      readAscii(bytes, 4, 4) === 'JXL ' &&
      bytes[8] === 0x0d &&
      bytes[9] === 0x0a &&
      bytes[10] === 0x87 &&
      bytes[11] === 0x0a)
  ) {
    return 'image/jxl'
  }
  if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp') {
    const majorBrand = readAscii(bytes, 8, 4).toLowerCase()
    if (HEIC_ISOBMFF_BRANDS.has(majorBrand)) return 'image/heic'
    if (majorBrand === 'heif') return 'image/heif'
    if (AVIF_ISOBMFF_BRANDS.has(majorBrand)) return 'image/avif'
  }

  return ''
}

/**
 * Returns the MIME type of an image, including the formats the browser does not recognize
 * or reports as generic `application/octet-stream`.
 * @returns an empty string if the file is not recognized as an image by type or extension
 */
export function getImageMimeType(file: File): string {
  const normalizedType = file.type ? file.type.split(';')[0].trim().toLowerCase() : ''

  if (normalizedType.startsWith('image/')) {
    if (normalizedType === 'image/jpg' || normalizedType === 'image/pjpeg') {
      return 'image/jpeg'
    }
    return normalizedType
  }

  if (!normalizedType || normalizedType === 'application/octet-stream') {
    const extension = extractFileExtension(file.name)?.toLowerCase() ?? ''
    return Object.hasOwn(MIME_TYPE_BY_EXTENSION, extension) ? MIME_TYPE_BY_EXTENSION[extension] : ''
  }

  return ''
}

/**
 * Detects an image MIME type using `File.type`, extension, and magic-byte header fallback
 * (covers extensionless images or pickers sending `application/octet-stream`).
 */
export async function detectImageMimeType(file: File): Promise<string> {
  const byTypeOrExt = getImageMimeType(file)
  if (byTypeOrExt) return byTypeOrExt

  const normalizedType = file.type ? file.type.split(';')[0].trim().toLowerCase() : ''
  if (normalizedType && normalizedType !== 'application/octet-stream') {
    return ''
  }

  try {
    const header = new Uint8Array(await file.slice(0, 32).arrayBuffer())
    return detectImageMimeFromBytes(header)
  } catch {
    return ''
  }
}

/**
 * Maximum per-channel tolerance when probing canvas readback.
 * Allows Brave Shields' ±1-bit anti-fingerprinting jitter while still rejecting Tor Browser and
 * Firefox `privacy.resistFingerprinting` (which return blank or fully randomized stripe pixels).
 */
const MAX_CANVAS_PROBE_CHANNEL_DELTA = 2

let cachedCanvasTrusted: boolean | null = null

/** Clears the cached canvas fingerprinting-protection probe result (for tests). */
export function resetCanvasTrustCache(): void {
  cachedCanvasTrusted = null
}

/**
 * Detects browsers that randomize canvas pixel readback/exports (such as Tor Browser and Firefox
 * with `privacy.resistFingerprinting`), which would replace exported photos and thumbnails with
 * colored noise or stripes.
 */
export function isCanvasPixelExportTrusted(): boolean {
  if (cachedCanvasTrusted !== null) {
    return cachedCanvasTrusted
  }

  try {
    const canvas = document.createElement('canvas')
    canvas.width = 4
    canvas.height = 1
    const ctx = canvas.getContext('2d')
    if (!ctx || typeof ctx.getImageData !== 'function') {
      cachedCanvasTrusted = false
      return false
    }

    const expected: Array<[number, number, number, number]> = [
      [17, 134, 211, 255],
      [240, 51, 92, 255],
      [33, 199, 77, 255],
      [120, 64, 188, 255]
    ]
    expected.forEach(([r, g, b], idx) => {
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`
      ctx.fillRect(idx, 0, 1, 1)
    })

    const data = ctx.getImageData(0, 0, 4, 1).data
    for (let idx = 0; idx < expected.length; idx++) {
      const [r, g, b, a] = expected[idx]
      const base = idx * 4
      if (
        Math.abs(data[base] - r) > MAX_CANVAS_PROBE_CHANNEL_DELTA ||
        Math.abs(data[base + 1] - g) > MAX_CANVAS_PROBE_CHANNEL_DELTA ||
        Math.abs(data[base + 2] - b) > MAX_CANVAS_PROBE_CHANNEL_DELTA ||
        Math.abs(data[base + 3] - a) > MAX_CANVAS_PROBE_CHANNEL_DELTA
      ) {
        cachedCanvasTrusted = false
        return false
      }
    }

    cachedCanvasTrusted = true
    return true
  } catch {
    cachedCanvasTrusted = false
    return false
  }
}

/**
 * Decodes an image in the browser and encodes its pixels only.
 */
function reencodeImage(imageFile: File, type: string): Promise<Blob> {
  if (!isCanvasPixelExportTrusted()) {
    return Promise.reject(new Error('Canvas pixel export is unavailable or randomized'))
  }

  return new Promise((resolve, reject) => {
    const img = new Image()
    const objectUrl = URL.createObjectURL(imageFile)

    img.onload = async () => {
      try {
        if (typeof img.decode === 'function') {
          await img.decode()
        }
      } catch {
        reject(new Error('Failed to decode the image'))
        return
      } finally {
        URL.revokeObjectURL(objectUrl)
      }

      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      if (!ctx || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        reject(new Error('Canvas 2D context unavailable'))
        return
      }

      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      if (type === 'image/jpeg') {
        // JPEG has no transparency and would show it as black
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

      canvas.toBlob(
        (blob) => {
          // An unsupported type silently falls back to PNG
          if (blob?.type === type) {
            resolve(blob)
          } else {
            reject(new Error('Canvas conversion to blob failed'))
          }
        },
        type,
        type === 'image/jpeg' ? JPEG_QUALITY : undefined
      )
    }

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('Failed to load the image'))
    }

    img.src = objectUrl
  })
}

/**
 * Removes location, camera data, comments, thumbnails, and the modification time from an image.
 *
 * Detects the actual format from magic bytes first (handling misnamed files such as a PNG or WebP
 * saved as `.jpg`). JPEG, PNG, WebP and GIF are stripped directly at the byte level while
 * preserving color profiles and JPEG EXIF orientation (2..8). If a structurally quirky file fails
 * byte-level stripping and canvas export is trusted, falls back to canvas re-encoding before
 * raising `ImageMetadataError`.
 * @throws {ImageMetadataError} if the metadata could not be removed
 */
export async function stripImageMetadata(imageFile: File): Promise<File> {
  const rawBytes = new Uint8Array(await imageFile.arrayBuffer())
  const detectedFromBytes = detectImageMimeFromBytes(rawBytes)
  const type = detectedFromBytes || (await detectImageMimeType(imageFile))
  const createFile = (content: BlobPart, name = imageFile.name, fileType = type) =>
    new File([content], name, { type: fileType, lastModified: 0 })

  if (CONVERTED_MIME_TYPES.has(type)) {
    try {
      const blob = await reencodeImage(imageFile, 'image/jpeg')
      return createFile(blob, `${extractFileName(imageFile.name)}.jpg`, 'image/jpeg')
    } catch {
      throw new ImageMetadataError(`The browser cannot convert ${type}`)
    }
  }

  const strip = {
    'image/jpeg': stripJpegMetadataBytes,
    'image/png': stripPngMetadataBytes,
    'image/webp': stripWebpMetadataBytes,
    'image/gif': stripGifMetadataBytes
  }[type]
  if (!strip) {
    throw new ImageMetadataError(`Unsupported image type: ${type}`)
  }

  try {
    return createFile(strip(rawBytes).slice())
  } catch (stripError) {
    // Only fall back to canvas re-encoding for non-animated JPEG/PNG when canvas export is trusted.
    // Never flatten GIF or WebP through canvas, which drops animation/transparency or turns a
    // cut-off WebP into a blank JPEG.
    if ((type === 'image/jpeg' || type === 'image/png') && isCanvasPixelExportTrusted()) {
      try {
        const blob = await reencodeImage(imageFile, type)
        return createFile(blob, imageFile.name, type)
      } catch {
        // Fall through to throw the ImageMetadataError
      }
    }

    throw stripError instanceof ImageMetadataError
      ? stripError
      : new ImageMetadataError(`Failed to strip metadata from ${type}`)
  }
}

/**
 * Crops an image to a specific maximum width or height while maintaining its aspect ratio.
 *
 * @param imageFile - The original image file to be cropped.
 * @param maxSize - The maximum width or height of the cropped image.
 * @returns A new File object with the cropped image.
 */
export async function cropImage(imageFile: File, maxSize = 500): Promise<File> {
  if (!isCanvasPixelExportTrusted()) {
    throw new Error('Canvas pixel export is unavailable or randomized')
  }

  return new Promise((resolve, reject) => {
    if (!imageFile.type.startsWith('image/')) {
      reject(new Error('Provided file is not an image'))
      return
    }

    const img = new Image()
    const objectUrl = URL.createObjectURL(imageFile)

    img.onload = async () => {
      try {
        if (typeof img.decode === 'function') {
          await img.decode()
        }
      } catch {
        reject(new Error('Failed to decode the image'))
        return
      } finally {
        URL.revokeObjectURL(objectUrl)
      }

      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('Canvas 2D context unavailable'))
        return
      }

      // Define max size
      let width = img.width
      let height = img.height

      // Calculate new dimensions while keeping aspect ratio
      if (width > height) {
        if (width > maxSize) {
          height *= maxSize / width
          width = maxSize
        }
      } else {
        if (height > maxSize) {
          width *= maxSize / height
          height = maxSize
        }
      }

      // Set canvas to the new calculated dimensions
      canvas.width = width
      canvas.height = height

      // Draw the resized image on the canvas
      ctx.drawImage(img, 0, 0, width, height)

      // Convert canvas to blob and create a new File
      canvas.toBlob((blob) => {
        if (blob) {
          const resizedFile = new File([blob], imageFile.name, {
            type: imageFile.type,
            lastModified: 0
          })
          resolve(resizedFile)
        } else {
          reject(new Error('Canvas conversion to blob failed'))
        }
      }, imageFile.type)
    }

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('Failed to load the image'))
    }
    img.src = objectUrl
  })
}
