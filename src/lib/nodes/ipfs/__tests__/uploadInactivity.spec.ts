import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AllNodesOfflineError } from '@/lib/nodes/utils/errors'
import { IpfsClient } from '../IpfsClient'

describe('IpfsClient upload on a slow connection', () => {
  let client: IpfsClient
  let request: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    request = vi.fn()
    client = new IpfsClient([])
    client.nodes = [
      {
        url: 'https://ipfs.example',
        online: true,
        active: true,
        outOfSync: false,
        hasSupportedProtocol: true,
        hasMinNodeVersion: () => true,
        startHealthcheck: vi.fn().mockResolvedValue(undefined),
        request
      } as any
    ]
    client.resolve()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** The browser puts the whole file into the socket buffer at once and then keeps silent */
  const startUpload = (size: number, silenceMs?: number) => {
    let signal: AbortSignal | undefined
    request.mockImplementationOnce((config: any) => {
      signal = config.signal
      return new Promise((resolve) => {
        setTimeout(() => config.onUploadProgress({ loaded: size, total: size }), 1_000)
        if (silenceMs) setTimeout(() => resolve({ cids: ['cid'] }), 1_000 + silenceMs)
      })
    })
    const result = client.upload(new FormData()).catch((error) => error)
    return { result, isAborted: () => signal?.aborted }
  }

  it('waits for the buffered end of the file', async () => {
    // 750 KB at 6 KB/s
    const { result } = startUpload(750 * 1024, 125_000)
    await vi.advanceTimersByTimeAsync(126_000)

    await expect(result).resolves.toEqual({ cids: ['cid'] })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('gives up on a node that does not answer, sooner for a small file', async () => {
    const { result, isAborted } = startUpload(40 * 1024)
    await vi.advanceTimersByTimeAsync(45_000)
    expect(isAborted()).toBe(false)

    await vi.advanceTimersByTimeAsync(15_000)
    await expect(result).resolves.toBeInstanceOf(AllNodesOfflineError)
    expect(isAborted()).toBe(true)
  })

  it('does not wait longer than the common limit of a transfer', async () => {
    const { result } = startUpload(100 * 1024 * 1024)
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)

    await expect(result).resolves.toBeInstanceOf(AllNodesOfflineError)
  })
})
