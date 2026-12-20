import { FileData } from './types'
import { parseAndValidateCid } from './ipfs'
import ipfs from '@/lib/nodes/ipfs'

export async function uploadFile(
  file: FileData,
  onUploadProgress?: (progress: number) => void,
  signal?: AbortSignal
) {
  const formData = new FormData()

  // Use opaque multipart filenames so original local file names are not leaked to IPFS nodes.
  const blob = new Blob([file.encoded.binary], { type: 'application/octet-stream' })
  formData.append('files', blob, 'file')

  if (file.preview) {
    const previewBlob = new Blob([file.preview.encoded.binary], {
      type: 'application/octet-stream'
    })
    formData.append('files', previewBlob, 'preview')
  }

  onUploadProgress?.(0) // set initial progress to 0
  const response = await ipfs.upload(
    formData,
    (progress) => {
      const percentCompleted = Math.round((progress.loaded * 100) / (progress.total || 0))

      onUploadProgress?.(percentCompleted)
    },
    signal
  )

  if (!response || !Array.isArray(response.cids) || response.cids.length === 0) {
    throw new Error('IPFS node returned an invalid CID list')
  }

  const expectedCount = file.preview ? 2 : 1
  if (response.cids.length < expectedCount) {
    throw new Error('IPFS node returned fewer CIDs than uploaded files')
  }

  return {
    ...response,
    cids: response.cids.map((cid: unknown) => parseAndValidateCid(cid).toString())
  }
}

export function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = (e: ProgressEvent<FileReader>) => {
      resolve(e.target?.result as string)
    }
    reader.readAsDataURL(file)
  })
}

export function readFileAsBuffer(file: File): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()

    reader.onload = () => {
      // Convert the ArrayBuffer to a Uint8Array
      const arrayBuffer = reader.result as ArrayBuffer
      const uint8Array = new Uint8Array(arrayBuffer)
      resolve(uint8Array)
    }

    reader.onerror = (error) => {
      reject(error)
    }

    reader.readAsArrayBuffer(file)
  })
}
