import { beforeEach, describe, expect, it, vi } from 'vitest'

const { decodeFromVideoElement } = vi.hoisted(() => ({ decodeFromVideoElement: vi.fn() }))

vi.mock('@zxing/browser', () => ({
  BrowserQRCodeReader: class {
    decodeFromVideoElement = decodeFromVideoElement
  }
}))

import { Scanner } from './index'

describe('Scanner', () => {
  const createStream = () => {
    const track = { stop: vi.fn() }
    return { track, stream: { getVideoTracks: () => [track] } as unknown as MediaStream }
  }
  const getUserMedia = vi.fn()
  const controls = { stop: vi.fn() }
  let scanner: Scanner

  beforeEach(async () => {
    vi.clearAllMocks()
    decodeFromVideoElement.mockResolvedValue(controls)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    scanner = new Scanner({ videoElement: {} as HTMLVideoElement })
    await scanner.init()
  })

  it('prefers the back camera', async () => {
    getUserMedia.mockResolvedValue(createStream().stream)

    await scanner.start(false, vi.fn(), vi.fn())

    expect(getUserMedia).toHaveBeenCalledWith({
      video: { facingMode: 'environment' },
      audio: false
    })
  })

  it('turns the camera off if it was closed while the browser asked for the permission', async () => {
    const { stream, track } = createStream()
    let allow!: (stream: MediaStream) => void
    getUserMedia.mockReturnValue(new Promise((resolve) => (allow = resolve)))

    const started = scanner.start(false, vi.fn(), vi.fn())
    scanner.stop()
    allow(stream)
    await started

    expect(track.stop).toHaveBeenCalled()
    expect(decodeFromVideoElement).not.toHaveBeenCalled()
  })

  it('stops the previous camera and its decoder when the camera is changed', async () => {
    const first = createStream()
    getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(createStream().stream)

    await scanner.start(false, vi.fn(), vi.fn())
    await scanner.start(true, vi.fn(), vi.fn())

    expect(first.track.stop).toHaveBeenCalled()
    expect(controls.stop).toHaveBeenCalledTimes(1)
  })
})
