import type { NormalizedChatMessageTransaction } from './normalizeMessage'

type Translate = (key: string, plural: number) => string

/**
 * Describes an attachment message in one line, for the chat list and push notifications.
 */
export function getAttachmentPreviewText(
  { asset, message }: Pick<NormalizedChatMessageTransaction, 'asset' | 'message'>,
  t: Translate
) {
  const files: unknown = asset?.files
  const filesCount = Array.isArray(files) ? files.length : 0
  const filesLabel = t('chats.file', filesCount)

  return message ? `[${filesLabel}]: ${message}` : `${t('chats.attached', 1)}: ${filesLabel}`
}
