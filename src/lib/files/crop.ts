const STRIPPABLE_RASTER_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_METADATA_CHUNKS = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME'])

/**
 * Strips EXIF/GPS/XMP/IPTC/comment segments from JPEG bytes without recompressing pixels.
 */
export function stripJpegMetadataBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return bytes
  }

  const parts: Uint8Array[] = [bytes.subarray(0, 2)]
  let offset = 2

  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      parts.push(bytes.subarray(offset))
      break
    }

    // Skip fill bytes (0xFF padding)
    while (offset + 1 < bytes.length && bytes[offset + 1] === 0xff) {
      offset += 1
    }

    if (offset + 1 >= bytes.length) break

    const marker = bytes[offset + 1]

    // Start of Scan (SOS) or End of Image (EOI): copy remainder verbatim
    if (marker === 0xda || marker === 0xd9) {
      parts.push(bytes.subarray(offset))
      break
    }

    // Standalone markers without length field (RST0..RST7, TEM)
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(bytes.subarray(offset, offset + 2))
      offset += 2
      continue
    }

    if (offset + 3 >= bytes.length) {
      parts.push(bytes.subarray(offset))
      break
    }

    const segmentLength = (bytes[offset + 2] << 8) | bytes[offset + 3]
    if (segmentLength < 2 || offset + 2 + segmentLength > bytes.length) {
      // Malformed length: stop modifying and return original bytes safely
      return bytes
    }

    const segmentEnd = offset + 2 + segmentLength
    // Drop APP1..APP15 (EXIF/GPS/XMP/IPTC/ICC/Adobe metadata) and COM (comments)
    const isMetadataSegment = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe

    if (!isMetadataSegment) {
      parts.push(bytes.subarray(offset, segmentEnd))
    }

    offset = segmentEnd
  }

  const totalLength = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const output = new Uint8Array(totalLength)
  let writeOffset = 0
  for (const part of parts) {
    output.set(part, writeOffset)
    writeOffset += part.byteLength
  }

  return output
}

/**
 * Strips EXIF, text, and timestamp chunks from PNG bytes.
 */
export function stripPngMetadataBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 8) return bytes
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return bytes
  }

  const parts: Uint8Array[] = [bytes.subarray(0, 8)]
  let offset = 8

  while (offset + 12 <= bytes.length) {
    const length =
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0
    const chunkEnd = offset + 12 + length
    if (chunkEnd > bytes.length) {
      return bytes
    }

    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    )

    if (!PNG_METADATA_CHUNKS.has(type)) {
      parts.push(bytes.subarray(offset, chunkEnd))
    }

    offset = chunkEnd
    if (type === 'IEND') break
  }

  const totalLength = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const output = new Uint8Array(totalLength)
  let writeOffset = 0
  for (const part of parts) {
    output.set(part, writeOffset)
    writeOffset += part.byteLength
  }

  return output
}

/**
 * Strips EXIF/GPS/XMP and filesystem timestamp metadata from uploaded raster images.
 * Uses canvas re-encoding when available (which also bakes EXIF orientation into pixels)
 * and falls back to binary JPEG/PNG metadata segment removal when canvas is unavailable.
 */
export async function stripImageMetadata(imageFile: File): Promise<File> {
  if (!STRIPPABLE_RASTER_MIME_TYPES.has(imageFile.type)) {
    return imageFile
  }

  if (typeof document !== 'undefined' && typeof Image !== 'undefined') {
    try {
      const reencoded = await new Promise<File>((resolve, reject) => {
        const img = new Image()
        const objectUrl = URL.createObjectURL(imageFile)

        img.onload = () => {
          try {
            const canvas = document.createElement('canvas')
            const ctx = canvas.getContext('2d')
            if (!ctx || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
              URL.revokeObjectURL(objectUrl)
              reject(new Error('Canvas 2D context unavailable'))
              return
            }

            canvas.width = img.naturalWidth
            canvas.height = img.naturalHeight
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

            canvas.toBlob(
              (blob) => {
                URL.revokeObjectURL(objectUrl)
                if (blob) {
                  resolve(
                    new File([blob], imageFile.name, {
                      type: imageFile.type,
                      lastModified: 0
                    })
                  )
                } else {
                  reject(new Error('Canvas conversion to blob failed'))
                }
              },
              imageFile.type,
              imageFile.type === 'image/jpeg' ? 0.92 : undefined
            )
          } catch (error) {
            URL.revokeObjectURL(objectUrl)
            reject(error)
          }
        }

        img.onerror = () => {
          URL.revokeObjectURL(objectUrl)
          reject(new Error('Failed to load the image'))
        }

        img.src = objectUrl
      })

      return reencoded
    } catch {
      // Fall through to deterministic binary metadata stripping when canvas is unavailable
    }
  }

  const rawBytes = new Uint8Array(await imageFile.arrayBuffer())
  let strippedBytes: Uint8Array = rawBytes

  if (imageFile.type === 'image/jpeg') {
    strippedBytes = stripJpegMetadataBytes(rawBytes)
  } else if (imageFile.type === 'image/png') {
    strippedBytes = stripPngMetadataBytes(rawBytes)
  }

  return new File([strippedBytes.slice()], imageFile.name, {
    type: imageFile.type,
    lastModified: 0
  })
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
