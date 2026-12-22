import { AxiosProgressEvent } from 'axios'
import { NODE_LABELS } from '@/lib/nodes/constants'
import { parseAndValidateCid } from '@/lib/files/ipfs'
import type { NodeInfo } from '@/types/wallets'
import { IpfsNode, Payload, RequestConfig } from './IpfsNode'
import { Client } from '../abstract.client'

/** Hard overall transfer ceiling for large IPFS uploads/downloads, matching IpfsNode's 10-minute client timeout */
const IPFS_TRANSFER_DEADLINE_MS = 10 * 60 * 1000
/** Inactivity timeout reset whenever an upload progress event or downloaded stream chunk arrives */
const IPFS_TRANSFER_INACTIVITY_TIMEOUT_MS = 45_000
/**
 * The browser reports bytes as sent when they get into the socket buffer, so an upload is silent
 * while the buffer is being sent. Chromium was measured to keep about 800 KB there.
 */
const UPLOAD_BUFFER_BYTES = 1024 * 1024
/** The slowest upload that is still considered alive: 4 KB/s */
const MIN_UPLOAD_BYTES_PER_MS = 4

/** Time that the buffered part of an upload may take without any progress event */
function getBufferedUploadTimeMs(loadedBytes = 0): number {
  return Math.min(loadedBytes, UPLOAD_BUFFER_BYTES) / MIN_UPLOAD_BYTES_PER_MS
}

/**
 * Provides methods for calling the ADAMANT API.
 *
 * The `ApiClient` instance automatically selects an ADAMANT node to
 * send the API-requests to and switches to another node if the current one
 * is not available at the moment.
 */
export class IpfsClient extends Client<IpfsNode> {
  constructor(endpoints: NodeInfo[] = [], minNodeVersion = '0.0.0') {
    super('ipfs', 'service', NODE_LABELS.IpfsNode)
    this.nodes = endpoints.map((endpoint) => new IpfsNode(endpoint, minNodeVersion))
    this.minNodeVersion = minNodeVersion

    void this.watchNodeStatusChange()
  }

  /**
   * @param maxBytes stop reading and drop the connection once this many bytes have arrived. A
   *   hostile IPFS node can otherwise exhaust memory long before any size check runs. Counted
   *   per chunk as the body streams in — see `IpfsNode.downloadBounded` for why axios cannot do
   *   this in a browser.
   */
  async downloadFile(cid: string, maxBytes: number, signal?: AbortSignal) {
    const validatedCid = parseAndValidateCid(cid).toString()
    return this.requestWithRetry(
      (node, { signal: attemptSignal, touchProgress }) =>
        node.downloadBounded(
          `api/file/${encodeURIComponent(validatedCid)}`,
          maxBytes,
          attemptSignal,
          () => touchProgress()
        ),
      {
        deadlineMs: IPFS_TRANSFER_DEADLINE_MS,
        inactivityTimeoutMs: IPFS_TRANSFER_INACTIVITY_TIMEOUT_MS,
        signal
      }
    )
  }

  async upload(
    payload: FormData,
    onUploadProgress?: (progressEvent: AxiosProgressEvent) => void,
    signal?: AbortSignal
  ) {
    return this.requestWithRetry(
      (node, { signal: attemptSignal, touchProgress }) =>
        node.request({
          method: 'post',
          url: '/api/file/upload',
          payload,
          headers: {
            'Content-Type': 'multipart/form-data'
          },
          onUploadProgress: (progressEvent) => {
            touchProgress(getBufferedUploadTimeMs(progressEvent.loaded))
            onUploadProgress?.(progressEvent)
          },
          signal: attemptSignal
        }),
      {
        deadlineMs: IPFS_TRANSFER_DEADLINE_MS,
        inactivityTimeoutMs: IPFS_TRANSFER_INACTIVITY_TIMEOUT_MS,
        signal
      }
    )
  }

  /**
   * Performs a GET API request.
   * @param {String} url relative API url
   * @param {any} params request params (an object) or a function that accepts `ApiNode` and returns the request params
   */
  get<P extends Payload = Payload>(url: string, params: P) {
    return this.request({ method: 'get', url, payload: params })
  }

  /**
   * Performs a POST API request.
   * @param {String} url relative API url
   * @param {any} payload request payload (an object) or a function that accepts `ApiNode` and returns the request payload
   * @param {Record<string, string>} headers request headers
   */
  post<P extends Payload = Payload>(url: string, payload: P, headers: Record<string, string>) {
    return this.request({ method: 'post', url, payload, headers })
  }

  /**
   * Performs an API request.
   * @param {RequestConfig} config request config
   */
  async request<P extends Payload = Payload, R = any>(config: RequestConfig<P>): Promise<R> {
    return this.requestWithRetry((node, { signal }) => node.request({ ...config, signal }), {
      signal: config.signal
    })
  }
}
