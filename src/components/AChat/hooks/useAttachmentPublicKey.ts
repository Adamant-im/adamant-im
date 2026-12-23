import { computed, ComputedRef, MaybeRefOrGetter, toValue } from 'vue'
import { useStore } from 'vuex'

import { getCachedPublicKey, isPublicKeyBoundToAddress } from '@/lib/adamant-api'
import { NormalizedChatMessageTransaction } from '@/lib/chat/helpers'
import { isStringEqualCI } from '@/lib/textHelpers'

/**
 * Public key needed to decrypt the files of a message: the key of the other participant.
 *
 * The message itself may not carry it. `/api/chats/get` returns `recipientPublicKey: null`, so
 * messages sent by the user, including the ones already saved on the device, have no key. It is
 * then taken from the key cache by the address. Either key is used only if it derives the address
 * of the participant.
 */
export function useAttachmentPublicKey(
  transaction: MaybeRefOrGetter<NormalizedChatMessageTransaction>
): ComputedRef<string | undefined> {
  const store = useStore()

  return computed(() => {
    const { senderId, recipientId, senderPublicKey, recipientPublicKey } = toValue(transaction)
    const isOutgoing = isStringEqualCI(senderId, store.state.address)
    const partnerId = isOutgoing ? recipientId : senderId
    const publicKey = isOutgoing ? recipientPublicKey : senderPublicKey

    return publicKey && isPublicKeyBoundToAddress(partnerId, publicKey)
      ? publicKey
      : getCachedPublicKey(partnerId)
  })
}
