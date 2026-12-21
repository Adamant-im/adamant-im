import { extractFileExtension, extractFileName } from './format'

/** Formats re-encoded to themselves, which also bakes the EXIF orientation into the pixels */
const REENCODED_MIME_TYPES = new Set(['image/jpeg', 'image/png'])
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
 * Drops eXIf, tEXt, iTXt, zTXt, tIME, caBX, dSIG, iCCP, pHYs, and any unknown private/ancillary chunks.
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
 * Drops EXIF, XMP, ICCP, JUMB/C2PA Content Credentials, and any unknown metadata chunks.
 */
const WEBP_ALLOWED_CHUNKS = new Set(['VP8 ', 'VP8L', 'VP8X', 'ANIM', 'ANMF', 'ALPH'])
const HEIC_ISOBMFF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'mif1', 'msf1'])
const AVIF_ISOBMFF_BRANDS = new Set(['avif', 'avis'])

/**
 * Strips EXIF/GPS/XMP/IPTC/comment segments from JPEG bytes without recompressing pixels.
 * Scans across all progressive SOS scans and truncates cleanly at EOI (dropping post-EOI trailers).
 */
export function stripJpegMetadataBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new ImageMetadataError('Not a JPEG file')
  }

  const parts: Uint8Array[] = [bytes.subarray(0, 2)]
  let offset = 2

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

    // Drop APP1..APP15 (EXIF/GPS/XMP/IPTC/ICC/Adobe metadata) and COM (comments)
    const isMetadataSegment = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe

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
 * Strips non-visual metadata chunks (EXIF, XMP, ICCP, JUMB/C2PA, etc.) from WebP bytes.
 * Keeps animations intact, unlike canvas re-encoding.
 */
export function stripWebpMetadataBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 12 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') {
    throw new ImageMetadataError('Not a WebP file')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = Math.min(bytes.length, view.getUint32(4, true) + 8)
  const parts: Uint8Array[] = [bytes.slice(0, 12)]
  let offset = 12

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
      if (type === 'VP8X' && chunk.length > 8) {
        chunk[8] &= ~0x2c // clear ICCP (0x20), EXIF (0x08), and XMP (0x04) flags
      }
      parts.push(chunk)
    }

    offset = chunkEnd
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
      if (offset + 10 >= bytes.length) break
      offset = skipSubBlocks(offset + 10 + colorTableSize(bytes[offset + 9]) + 1)
    } else if (blockType === 0x21) {
      if (offset + 2 >= bytes.length) break
      const label = bytes[offset + 1]
      const isGraphicControl = label === 0xf9
      const isAllowedAnimationExtension =
        label === 0xff &&
        bytes[offset + 2] === 11 &&
        offset + 14 <= bytes.length &&
        GIF_ANIMATION_EXTENSIONS.has(readAscii(bytes, offset + 3, 11))

      keepBlock = isGraphicControl || isAllowedAnimationExtension
      offset = skipSubBlocks(offset + 2)
    } else {
      break
    }

    if (offset > bytes.length) break
    if (keepBlock) parts.push(bytes.subarray(start, offset))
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
 * Decodes an image in the browser and encodes its pixels only.
 */
function reencodeImage(imageFile: File, type: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const objectUrl = URL.createObjectURL(imageFile)

    img.onload = () => {
      URL.revokeObjectURL(objectUrl)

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
 * Removes location, camera data, comments and the modification time from an image.
 *
 * JPEG and PNG are re-encoded, with binary stripping as a fallback. WebP and GIF are stripped in
 * place, because re-encoding would drop their animation. Formats such as HEIC are converted to
 * JPEG, provided that the browser can read them.
 * @throws {ImageMetadataError} if the metadata could not be removed
 */
export async function stripImageMetadata(imageFile: File): Promise<File> {
  const type = await detectImageMimeType(imageFile)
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

  if (REENCODED_MIME_TYPES.has(type)) {
    try {
      return createFile(await reencodeImage(imageFile, type))
    } catch {
      // Fall through to deterministic binary metadata stripping when canvas is unavailable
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

  return createFile(strip(new Uint8Array(await imageFile.arrayBuffer())).slice())
}

/**
 * Crops an image to a specific maximum width or height while maintaining its aspect ratio.
 *
 * @param imageFile - The original image file to be cropped.
 * @param maxSize - The maximum width or height of the cropped image.
 * @returns A new File object with the cropped image.
 */
export async function cropImage(imageFile: File, maxSize = 500): Promise<File> {
  return new Promise((resolve, reject) => {
    if (!imageFile.type.startsWith('image/')) {
      reject(new Error('Provided file is not an image'))
      return
    }

    const img = new Image()
    const objectUrl = URL.createObjectURL(imageFile)

    img.onload = () => {
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')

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
      ctx!.drawImage(img, 0, 0, width, height)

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

      URL.revokeObjectURL(objectUrl) // clean up the Object URL once done
    }

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('Failed to load the image'))
    }
    img.src = objectUrl
  })
}
