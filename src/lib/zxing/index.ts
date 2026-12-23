import type { BrowserQRCodeReader, IScannerControls } from '@zxing/browser'
import type { Exception, Result } from '@zxing/library'

type DecodeContinuouslyCallback = (
  result?: Result,
  error?: Exception,
  controls?: IScannerControls
) => void

type ModalErrorCallback = (error: Error) => void

export class Scanner {
  cameraStream: MediaStream | null = null
  codeReader!: BrowserQRCodeReader
  videoElement: HTMLVideoElement
  private controls: IScannerControls | null = null
  private isStopped = false

  constructor({ videoElement }: { videoElement: HTMLVideoElement }) {
    this.videoElement = videoElement
  }

  async init() {
    const { BrowserQRCodeReader } = await import('@zxing/browser')
    this.codeReader = new BrowserQRCodeReader()
  }

  /**
   * @param useFrontCamera The back camera is preferred otherwise. A device that has only one camera
   *   uses it in any case.
   */
  async start(
    useFrontCamera: boolean,
    decodeCallback: DecodeContinuouslyCallback,
    modalCallback: ModalErrorCallback
  ) {
    // Stop all tracks from media stream before camera changing
    this.stopStream()

    try {
      // Request new media stream and attach to video element as source object
      const facingMode = useFrontCamera ? 'user' : 'environment'
      this.cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode },
        audio: false
      })
      // The dialog may be closed while the browser asks for the permission
      if (this.isStopped) return this.stopStream()

      this.videoElement.srcObject = this.cameraStream
      this.controls = await this.codeReader.decodeFromVideoElement(
        this.videoElement,
        decodeCallback
      )
      if (this.isStopped) this.stopStream()
    } catch (error) {
      if (this.isStopped) return this.stopStream()
      // If something went wrong, show the reason in the modal window
      modalCallback(error as Error)
    }
  }

  async getCameras() {
    const deviceCameras = (await navigator.mediaDevices.enumerateDevices()).filter(
      (device) => device.kind === 'videoinput'
    )

    // Change only two video devices. First - front camera, second (is available) - back camera
    const cameras: MediaDeviceInfo[] = []
    if (deviceCameras.length > 0) {
      cameras.push(deviceCameras[0])

      if (deviceCameras.length > 1) {
        let backCamera: MediaDeviceInfo | undefined
        if (navigator.userAgent.includes('iPhone')) {
          // On iOS devices the device name can be localized
          // But the second camera is back
          backCamera = deviceCameras[1]
        } else {
          // Devices with other mobile os may have two front cameras
          // So let's take first back camera
          backCamera = deviceCameras.slice(1).find((device) => device.label.includes('back'))
        }

        if (backCamera) cameras.push(backCamera)
      }
    }

    return cameras
  }

  /** Turns the camera off for good, also if it is still being turned on */
  stop() {
    this.isStopped = true
    this.stopStream()
  }

  private stopStream() {
    this.cameraStream?.getVideoTracks().forEach((track) => track.stop())
    this.cameraStream = null
    this.controls?.stop()
    this.controls = null
  }
}
