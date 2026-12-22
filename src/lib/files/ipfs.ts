import { CID } from 'multiformats/cid'
import { code as RAW_CODEC } from 'multiformats/codecs/raw'
import { create as createDigest } from 'multiformats/hashes/digest'
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js'

const SHA_256_MULTIHASH_CODE = 0x12
const IDENTITY_MULTIHASH_CODE = 0x00
const DAG_PB_CODEC = 0x70
const ALLOWED_CID_CODECS = new Set([RAW_CODEC, DAG_PB_CODEC])
const FORBIDDEN_CID_CHARS = /[\s/?#\\]/

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  let diff = 0
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

/**
 * Strictly parses and validates an IPFS CID string.
 * Rejects path separators, query/fragment characters, whitespace, and non-CID values.
 */
export function parseAndValidateCid(cid: unknown): CID {
  if (typeof cid !== 'string' || cid.length === 0 || FORBIDDEN_CID_CHARS.test(cid)) {
    throw new Error('Invalid IPFS CID')
  }

  let parsed: CID
  try {
    parsed = CID.parse(cid)
  } catch {
    throw new Error('Invalid IPFS CID')
  }

  if (!ALLOWED_CID_CODECS.has(parsed.code)) {
    throw new Error('Unsupported IPFS CID codec')
  }

  return parsed
}

export function isValidCid(cid: unknown): cid is string {
  try {
    parseAndValidateCid(cid)
    return true
  } catch {
    return false
  }
}

async function digestSha256(bytes: Uint8Array) {
  const subtle = globalThis.crypto?.subtle

  if (subtle) {
    const digestInput =
      bytes.buffer instanceof ArrayBuffer
        ? bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes.buffer
          : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        : bytes.slice().buffer

    return new Uint8Array(await subtle.digest('SHA-256', digestInput))
  }

  return nobleSha256(bytes)
}

/**
 * Verifies downloaded bytes against a CID when the CID directly hashes the raw payload
 * (`raw` codec with sha2-256 or identity multihash). For chunked UnixFS DAG-PB CIDs,
 * flat HTTP streams do not include intermediate DAG blocks; end-to-end authenticity is
 * enforced by NaCl authenticated decryption downstream.
 */
export async function verifyCidBytes(cid: string, bytes: Uint8Array): Promise<boolean> {
  const parsed = parseAndValidateCid(cid)

  if (parsed.multihash.code === IDENTITY_MULTIHASH_CODE) {
    return bytesEqual(bytes, parsed.multihash.digest)
  }

  if (parsed.code === RAW_CODEC) {
    if (parsed.multihash.code !== SHA_256_MULTIHASH_CODE) {
      return false
    }
    const digest = await digestSha256(bytes)
    return bytesEqual(digest, parsed.multihash.digest)
  }

  // DAG-PB (chunked UnixFS): validate that the root multihash uses sha2-256
  return parsed.multihash.code === SHA_256_MULTIHASH_CODE
}

/**
 * Compute CID for a file
 */
export async function computeCID(fileOrBytes: File | Uint8Array) {
  const bytes =
    fileOrBytes instanceof File ? new Uint8Array(await fileOrBytes.arrayBuffer()) : fileOrBytes

  const hash = createDigest(SHA_256_MULTIHASH_CODE, await digestSha256(bytes))
  const cid = CID.create(1, RAW_CODEC, hash)

  return cid.toString()
}
