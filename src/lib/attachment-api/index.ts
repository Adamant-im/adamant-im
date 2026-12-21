import utils from '@/lib/adamant'
import { hexToBytes } from '@/lib/hex'
import { parseAndValidateCid, verifyCidBytes } from '@/lib/files/ipfs'
import ipfs from '@/lib/nodes/ipfs'
import { Buffer } from 'buffer'
import { NACL_BOX_OVERHEAD, UPLOAD_MAX_FILE_SIZE } from '@/lib/constants'

export class AttachmentApi {
  public readonly myKeypair: { publicKey: Buffer; privateKey: Buffer }
  constructor(passphrase: string) {
    const hash = utils.createPassphraseHash(passphrase)
    this.myKeypair = utils.makeKeypair(hash) as { publicKey: Buffer; privateKey: Buffer }
  }

  destroy() {
    if (this.myKeypair?.privateKey instanceof Uint8Array) {
      this.myKeypair.privateKey.fill(0)
    }
    if (this.myKeypair?.publicKey instanceof Uint8Array) {
      this.myKeypair.publicKey.fill(0)
    }
  }

  /**
   * @param maxSize size declared in the transaction the attachment belongs to.
   *   Bounded by the global upload limit, so a caller that does not know the declared size
   *   still cannot be made to buffer an unbounded response.
   */
  async getFile(cid: string, nonce: string, publicKey: string, maxSize?: number) {
    const validatedCid = parseAndValidateCid(cid).toString()

    // The IPFS node is not trusted to return what the transaction says it will return, and
    // image previews are fetched automatically, so the bound has to be computed before the
    // request and enforced while the bytes arrive — not after a full response is in memory.
    const declaredLimit =
      typeof maxSize === 'number' && maxSize > 0 ? maxSize : UPLOAD_MAX_FILE_SIZE
    const sizeLimit = Math.min(declaredLimit, UPLOAD_MAX_FILE_SIZE) + NACL_BOX_OVERHEAD

    const file = (await ipfs.downloadFile(validatedCid, sizeLimit)) as ArrayBuffer

    // Backstop for a runtime with no ReadableStream, where the bound cannot be applied while
    // the body arrives
    if (file.byteLength > sizeLimit) {
      throw new Error(
        `Downloaded file size ${file.byteLength} exceeds the allowed limit of ${sizeLimit} bytes`
      )
    }

    const encryptedBytes = new Uint8Array(file)
    const isCidValid = await verifyCidBytes(validatedCid, encryptedBytes)
    if (!isCidValid) {
      throw new Error('Downloaded attachment bytes do not match the requested CID')
    }

    return utils.decodeBinary(encryptedBytes, publicKey, this.myKeypair.privateKey, nonce)
  }

  async uploadFile(file: Uint8Array, publicKey: string) {
    const formData = new FormData()
    const { binary, nonce } = utils.encodeBinary(
      file,
      hexToBytes(publicKey),
      this.myKeypair.privateKey
    )
    const encryptedBytes = new Uint8Array(binary)
    formData.append(
      'file',
      new Blob([encryptedBytes], { type: 'application/octet-stream' }),
      'file'
    )

    const { cids } = await ipfs.post(`api/file/upload`, formData, {
      'Content-Type': 'multipart/form-data'
    })

    if (!Array.isArray(cids) || cids.length !== 1) {
      throw new Error('IPFS node returned an invalid CID list')
    }

    const validatedCids = cids.map((cid) => parseAndValidateCid(cid).toString())
    const isMatch = await verifyCidBytes(validatedCids[0], encryptedBytes)
    if (!isMatch) {
      throw new Error('IPFS node returned a CID that does not match the uploaded encrypted bytes')
    }

    // The plaintext file bytes and the recipient public key are deliberately not logged:
    // the log level is persisted to localStorage, so a single setLevel('info') would arm
    // plaintext logging for every future upload.
    return { cids: validatedCids, nonce }
  }
}
