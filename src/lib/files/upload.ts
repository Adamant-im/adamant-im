import { FileData } from './types'
import { parseAndValidateCid, verifyCidBytes } from './ipfs'
import ipfs from '@/lib/nodes/ipfs'

export async function uploadFile(
  file: FileData,
  onUploadProgress?: (progress: number) => void,
  signal?: AbortSignal
) {
  const formData = new FormData()
  const uploadedPayloads: Uint8Array[] = [file.encoded.binary]

  // Use opaque multipart filenames so original local file names are not leaked to IPFS nodes.
  const blob = new Blob([file.encoded.binary], { type: 'application/octet-stream' })
  formData.append('files', blob, 'file')

  if (file.preview) {
    uploadedPayloads.push(file.preview.encoded.binary)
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

  const expectedCount = uploadedPayloads.length
  if (response.cids.length !== expectedCount) {
    throw new Error(
      `IPFS node returned ${response.cids.length} CIDs for ${expectedCount} uploaded files`
    )
  }

  const validatedCids = response.cids.map((cid: unknown) => parseAndValidateCid(cid).toString())

  // Verify every returned raw CID matches the exact encrypted bytes uploaded;
  // DAG-PB chunked CIDs are validated for SHA-256 multihash inside verifyCidBytes.
  for (let index = 0; index < validatedCids.length; index += 1) {
    const isMatch = await verifyCidBytes(validatedCids[index], uploadedPayloads[index])
    if (!isMatch) {
      throw new Error('IPFS node returned a CID that does not match the uploaded encrypted bytes')
    }
  }

  return {
    ...response,
    cids: validatedCids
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
