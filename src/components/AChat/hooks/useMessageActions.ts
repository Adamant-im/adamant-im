import { computed, MaybeRefOrGetter, toValue } from 'vue'
import { useI18n } from 'vue-i18n'
import { useStore } from 'vuex'
import { mdiRefresh, mdiReply } from '@mdi/js'

import type { NormalizedChatMessageTransaction } from '@/lib/chat/helpers'
import {
  canReferToMessage,
  canRetryMessage,
  isRejectedOutgoingMessage
} from '@/lib/chat/helpers/messageActions'

/** What can be done with a message in its menu */
export function useMessageActions(transaction: MaybeRefOrGetter<NormalizedChatMessageTransaction>) {
  const { t } = useI18n()
  const store = useStore()

  const message = computed(() => toValue(transaction))
  const address = computed<string>(() => store.state.address)

  const isRejected = computed(() => isRejectedOutgoingMessage(message.value, address.value))
  const canRefer = computed(() => canReferToMessage(message.value, address.value))
  const canCopy = computed(() => Boolean(message.value.message))

  const primaryAction = computed(() => {
    if (canRetryMessage(message.value, address.value)) {
      return {
        event: 'click:retry',
        label: t('chats.chat_actions.retry'),
        icon: mdiRefresh
      } as const
    }

    return canRefer.value
      ? ({ event: 'click:reply', label: t('chats.chat_actions.reply'), icon: mdiReply } as const)
      : null
  })

  return { isRejected, canRefer, canCopy, primaryAction }
}
