import { computed, onBeforeUnmount, watch } from 'vue'
import { useStore } from 'vuex'
import { MessageType } from '@/lib/constants'
import { NodeStatusResult } from '@/lib/nodes/abstract.node'
import { FileData } from '@/lib/files'
import { logger } from '@/utils/devTools/logger'

type PendingMessage = {
  recipientId: string
  timeout: ReturnType<typeof setTimeout>
  type: number
  files?: FileData[]
  cids?: [string, string | undefined][]
  uploadedCids?: ([string, string | undefined] | null)[]
}

/** The store keeps the message pending or rejects it, so there is nothing else to do */
const logFailedRetry = (error: unknown) => {
  logger.log('useResendPendingMessages', 'info', 'A pending message was not sent', error)
}

export function useResendPendingMessages() {
  const store = useStore()

  const admNodes = computed<NodeStatusResult[]>(() => store.getters['nodes/adm'])
  const ipfsNodes = computed<NodeStatusResult[]>(() => store.getters['nodes/ipfs'])
  const areAdmNodesOnline = computed(() => admNodes.value.some((node) => node.status === 'online'))
  const areIpfsNodesOnline = computed(() =>
    ipfsNodes.value.some((node) => node.status === 'online')
  )
  const pendingMessages = computed<Record<string, PendingMessage>>(
    () => store.state.chat.pendingMessages
  )

  // resend basic messages
  function resendBasic() {
    Object.entries(pendingMessages.value).forEach(([id, msg]) => {
      if (msg.type === MessageType.BASIC_ENCRYPTED_MESSAGE) {
        store
          .dispatch('chat/resendMessage', {
            recipientId: msg.recipientId,
            messageId: id
          })
          .then((res) => {
            if (res.success) store.commit('chat/deletePendingMessage', id)
          })
          .catch(logFailedRetry)
      }
    })
  }

  // resend messages with attachments (requires ipfs node)
  function resendAttachments() {
    Object.entries(pendingMessages.value).forEach(([id, msg]) => {
      if (msg.type !== MessageType.BASIC_ENCRYPTED_MESSAGE && msg.files?.length) {
        store
          .dispatch('chat/resendAttachment', {
            recipientId: msg.recipientId,
            files: msg.files,
            cids: msg.cids,
            uploadedCids: msg.uploadedCids,
            messageId: id
          })
          .then((res) => {
            if (res.success) store.commit('chat/deletePendingMessage', id)
          })
          .catch(logFailedRetry)
      }
    })
  }

  watch(
    areAdmNodesOnline,
    (isUp, wasUp) => {
      if (!isUp || isUp === wasUp) return

      resendBasic()
      if (areIpfsNodesOnline.value) {
        resendAttachments()
      }
    },
    { immediate: true }
  )

  watch(
    areIpfsNodesOnline,
    (isUp, wasUp) => {
      if (!isUp || isUp === wasUp) return
      if (!areAdmNodesOnline.value) return

      resendAttachments()
    },
    { immediate: true }
  )

  onBeforeUnmount(() => {
    Object.values(pendingMessages.value).forEach((message) => {
      clearTimeout(message.timeout)
    })
  })
}
