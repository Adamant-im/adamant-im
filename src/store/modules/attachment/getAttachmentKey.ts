/** Everything the content of a decrypted file depends on within one account session */
export type AttachmentReference = {
  /** CID of the encrypted file */
  cid: string
  /** Public key of the other participant of the chat */
  publicKey: string
  /** Nonce used for encryption */
  nonce: string
}

/**
 * The CID alone is not enough: it identifies the encrypted bytes, and any sender can refer to the
 * same ones. A message with a wrong key or nonce must fail to decrypt instead of showing the file
 * that has been opened from another message.
 */
export function getAttachmentKey({ cid, publicKey, nonce }: AttachmentReference): string {
  return [publicKey, nonce, cid].join(':')
}
