import { expect, test } from '@playwright/test'

test.describe('Image metadata stripping in a real browser', () => {
  test('re-encodes a JPEG missing its trailing FFD9 marker without producing a blank white image', async ({
    page
  }) => {
    await page.goto('/')

    const result = await page.evaluate(async () => {
      const { stripImageMetadata, ImageMetadataError } = await import('/src/lib/files/crop.ts')

      // 1. Render a bold colored image (blue left half, red right half) and encode as real JPEG
      const srcCanvas = document.createElement('canvas')
      srcCanvas.width = 160
      srcCanvas.height = 120
      const srcCtx = srcCanvas.getContext('2d')!
      srcCtx.fillStyle = '#1432dc'
      srcCtx.fillRect(0, 0, 80, 120)
      srcCtx.fillStyle = '#dc1e1e'
      srcCtx.fillRect(80, 0, 80, 120)

      const originalBlob = await new Promise<Blob>((resolve, reject) =>
        srcCanvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('failed to create source jpeg'))),
          'image/jpeg',
          0.95
        )
      )
      const fullBytes = new Uint8Array(await originalBlob.arrayBuffer())
      // Strip the trailing FF D9 EOI marker to force the canvas decode fallback path
      if (
        fullBytes.length < 4 ||
        fullBytes[fullBytes.length - 2] !== 0xff ||
        fullBytes[fullBytes.length - 1] !== 0xd9
      ) {
        throw new Error('Source JPEG did not end with FFD9')
      }
      const truncatedBytes = fullBytes.slice(0, fullBytes.length - 2)
      const truncatedFile = new File([truncatedBytes], 'truncated.jpg', { type: 'image/jpeg' })

      const cleanedFile = await stripImageMetadata(truncatedFile)

      // Decode the cleaned JPEG onto a canvas and inspect center pixels of both halves
      const outUrl = URL.createObjectURL(cleanedFile)
      const outImg = new Image()
      await new Promise<void>((resolve, reject) => {
        outImg.onload = () => resolve()
        outImg.onerror = () => reject(new Error('Failed to load cleaned JPEG'))
        outImg.src = outUrl
      })
      await outImg.decode()
      URL.revokeObjectURL(outUrl)

      const checkCanvas = document.createElement('canvas')
      checkCanvas.width = outImg.naturalWidth
      checkCanvas.height = outImg.naturalHeight
      const checkCtx = checkCanvas.getContext('2d')!
      checkCtx.drawImage(outImg, 0, 0)

      const leftPixel = Array.from(checkCtx.getImageData(40, 60, 1, 1).data)
      const rightPixel = Array.from(checkCtx.getImageData(120, 60, 1, 1).data)

      // 2. Cut-off WebP must throw ImageMetadataError (not silently turn into a white JPEG)
      const cutOffWebp = new Uint8Array([
        0x52, 0x49, 0x46, 0x46, 0x20, 0x00, 0x00, 0x00, 0x57, 0x45, 0x50, 0x50, 0x56, 0x50, 0x38,
        0x20, 0x14, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04
      ])
      let webpRejectedAsMetadataError = false
      try {
        await stripImageMetadata(new File([cutOffWebp], 'cutoff.webp', { type: 'image/webp' }))
      } catch (err) {
        webpRejectedAsMetadataError = err instanceof ImageMetadataError
      }

      return {
        type: cleanedFile.type,
        width: outImg.naturalWidth,
        height: outImg.naturalHeight,
        leftPixel,
        rightPixel,
        webpRejectedAsMetadataError
      }
    })

    expect(result.type).toBe('image/jpeg')
    expect(result.width).toBe(160)
    expect(result.height).toBe(120)
    // Left half must remain strongly blue (not white [255, 255, 255])
    expect(result.leftPixel[2]).toBeGreaterThan(180)
    expect(result.leftPixel[0]).toBeLessThan(70)
    // Right half must remain strongly red (not white [255, 255, 255])
    expect(result.rightPixel[0]).toBeGreaterThan(180)
    expect(result.rightPixel[2]).toBeLessThan(70)
    expect(result.webpRejectedAsMetadataError).toBe(true)
  })
})
