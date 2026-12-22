import { encodeFile } from '@/lib/adamant-api'
import { parseAndValidateCid } from '@/lib/files/ipfs'
import { watch } from 'vue'
import ipfs from '@/lib/nodes/ipfs'
import { useMutation } from '@tanstack/vue-query'
import { logger } from '@/utils/devTools/logger'

type ParsedFile = { binary: Uint8Array<ArrayBuffer> }

export async function readFile(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      resolve(reader.result as ArrayBuffer)
    }
    reader.onerror = (e) => {
      reject(e)
    }
    reader.readAsArrayBuffer(file)
  })
}

async function uploadFile(files: File[], to: string) {
  const parsedFiles: ParsedFile[] = []

  for (const file of files) {
    const binary = await readFile(file)
    const encoded = await encodeFile(new Uint8Array(binary), { to })

    parsedFiles.push({
      binary: encoded.binary
    })
  }

  const formData = new FormData()

  for (const file of parsedFiles) {
    const blob = new Blob([file.binary], { type: 'application/octet-stream' })
    formData.append('files', blob, 'file')
  }

  const response = await ipfs.upload(formData, (progress) => {
    const percentCompleted = Math.round((progress.loaded * 100) / (progress.total || 1))

    logger.log('useUploadFile', 'info', `Progress ${percentCompleted}%`)
  })

  if (!response || !Array.isArray(response.cids) || response.cids.length === 0) {
    throw new Error('IPFS node returned an invalid CID list')
  }

  return {
    ...response,
    cids: response.cids.map((cid: unknown) => parseAndValidateCid(cid).toString())
  }
}

export function useUploadFile() {
  const { status, mutateAsync, mutate } = useMutation({
    mutationFn: (params: { files: File[]; to: string }) => {
      return uploadFile(params.files, params.to)
    }
  })

  watch(status, (status) => {
    logger.log('useUploadFile', 'info', 'Status changed', status)
  })

  return {
    mutate,
    mutateAsync,
    status
  }
}
