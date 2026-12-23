<template>
  <v-card class="chat">
    <free-tokens-dialog v-model="isShowFreeTokensDialog" />
    <a-chat
      ref="chatRef"
      :key="dateRefreshKey"
      :messages="groupedMessages"
      :show-new-chat-placeholder="showNewChatPlaceholder"
      :partners="partners"
      :partner-id="partnerId"
      :is-getting-public-key="isGettingPublicKey"
      :user-id="userId"
      :loading="loading && !isGettingPublicKey"
      :locale="currentLocale"
      @scroll:top="onScrollTop"
      @scroll:bottom="onScrollBottom"
      @scroll="onScroll"
    >
      <template #overlay v-if="actionMessage">
        <a-chat-actions-overlay
          :modelValue="actionsMenuMessageId !== -1"
          @update:modelValue="closeActionsMenu"
          :transaction="actionMessage"
        >
          <a-chat-message
            v-if="actionMessage.type === 'message'"
            :transaction="actionMessage"
            :data-id="'action-message'"
            html
            disable-max-width
            elevation
            @click:status="openStatusActions(actionMessage)"
          >
            <template #avatar>
              <ChatAvatar :user-id="partnerId" use-public-key @click="onClickAvatar(partnerId)" />
            </template>
          </a-chat-message>

          <a-chat-attachment
            v-else-if="actionMessage.type === 'attachment'"
            :transaction="actionMessage"
            :data-id="'action-message'"
            :partner-id="partnerId"
            html
            disable-max-width
            elevation
            swipe-disabled
          />

          <a-chat-transaction
            v-else-if="isTransaction(actionMessage.type)"
            :transaction="actionMessage"
            :data-id="'action-message'"
            disable-max-width
            elevation
          >
            <template #crypto>
              <crypto-icon :crypto="actionMessage.type" />
            </template>
          </a-chat-transaction>

          <template #top>
            <transition name="slide-y-reverse-transition" mode="out-in">
              <AChatMessageStatusNote
                v-if="isRejectedOutgoingMessage(actionMessage, userId)"
                key="rejected-status-note"
              />

              <EmojiPicker
                v-else-if="showEmojiPicker"
                key="emoji-picker"
                @emoji:select="(emoji) => onEmojiSelect(actionMessage.id, emoji)"
                elevation
                position="absolute"
              />

              <AChatReactionSelect
                v-else-if="canReferToMessage(actionMessage, userId)"
                key="reaction-select"
                :transaction="actionMessage"
                @reaction:add="sendReaction"
                @reaction:remove="removeReaction"
                @click:emoji-picker="showEmojiPicker = true"
              />
            </transition>
          </template>

          <template #bottom>
            <AChatMessageActionsMenu
              v-if="!showEmojiPicker"
              :transaction="actionMessage"
              @click:reply="openReplyPreview(actionMessage)"
              @click:copy="copyMessageToClipboard(actionMessage)"
              @click:retry="retryRejectedMessage(actionMessage)"
            />
          </template>
        </a-chat-actions-overlay>
      </template>

      <template #header>
        <chat-toolbar :partner-id="partnerId">
          <template #avatar-toolbar>
            <ChatAvatar
              v-if="!showSpinner"
              class="chat-avatar"
              :user-id="partnerId"
              use-public-key
              @click="onClickAvatar(partnerId)"
            />
            <v-progress-circular
              v-else
              class="connection-spinner chat__connection-spinner"
              indeterminate
              :size="CHAT_CONNECTION_SPINNER_SIZE"
            />
          </template>
        </chat-toolbar>
      </template>

      <template #placeholder>
        <chat-placeholder
          :show-placeholder="showNewChatPlaceholder"
          :is-getting-public-key="isGettingPublicKey"
          :is-key-missing="isKeyMissing"
        />
      </template>

      <template #message="{ message, sender }">
        <a-chat-message
          v-if="message.type === 'message'"
          :transaction="message"
          :html="true"
          :flashing="flashingMessageId === message.id"
          :data-id="message.id"
          :swipe-disabled="isWelcomeMessage(message)"
          @click:status="openStatusActions(message)"
          @click:quoted-message="onQuotedMessageClick"
          @swipe:left="onSwipeLeft(message)"
          @longpress="onMessageLongPress(message)"
        >
          <template #actions v-if="isRealMessage(message)">
            <AChatReactions @click="handleClickReactions(message)" :transaction="message" />

            <ChatMessageActions
              :transaction="message"
              :open="actionsDropdownMessageId === message.id"
              :show-emoji-picker="showEmojiPicker"
              @open:change="toggleActionsDropdown"
              @click:reply="openReplyPreview"
              @click:copy="copyMessageToClipboard"
              @click:retry="retryRejectedMessage"
              @reaction:add="sendReaction"
              @reaction:remove="removeReaction"
              @emoji:select="onEmojiSelect"
              @update:show-emoji-picker="showEmojiPicker = $event"
            />
          </template>
        </a-chat-message>

        <a-chat-attachment
          v-if="message.type === 'attachment'"
          :transaction="message"
          :html="true"
          :flashing="flashingMessageId === message.id"
          :data-id="message.id"
          :partner-id="partnerId"
          @click:status="openStatusActions(message)"
          @click:quoted-message="onQuotedMessageClick"
          @swipe:left="onSwipeLeft(message)"
          @longpress="onMessageLongPress(message)"
        >
          <template #avatar v-if="sender">
            <ChatAvatar :user-id="sender.id" use-public-key @click="onClickAvatar(sender.id)" />
          </template>

          <template #actions v-if="isRealMessage(message)">
            <AChatReactions @click="handleClickReactions(message)" :transaction="message" />

            <ChatMessageActions
              v-if="hasActions(message)"
              :transaction="message"
              :open="actionsDropdownMessageId === message.id"
              :show-emoji-picker="showEmojiPicker"
              @open:change="toggleActionsDropdown"
              @click:reply="openReplyPreview"
              @click:copy="copyMessageToClipboard"
              @click:retry="retryRejectedMessage"
              @reaction:add="sendReaction"
              @reaction:remove="removeReaction"
              @emoji:select="onEmojiSelect"
              @update:show-emoji-picker="showEmojiPicker = $event"
            />
          </template>
        </a-chat-attachment>

        <a-chat-transaction
          v-else-if="isTransaction(message.type)"
          :transaction="message"
          :flashing="flashingMessageId === message.id"
          :data-id="message.id"
          :swipe-disabled="isWelcomeMessage(message)"
          @click:transaction="openTransaction(message)"
          @click:quoted-message="onQuotedMessageClick"
          @swipe:left="onSwipeLeft(message)"
          @longpress="onMessageLongPress(message)"
        >
          <template #crypto>
            <crypto-icon :crypto="message.type" />
          </template>

          <template #actions v-if="isRealMessage(message)">
            <AChatReactions @click="handleClickReactions(message)" :transaction="message" />

            <ChatMessageActions
              :transaction="message"
              :open="actionsDropdownMessageId === message.id"
              :show-emoji-picker="showEmojiPicker"
              @open:change="toggleActionsDropdown"
              @click:reply="openReplyPreview"
              @click:copy="copyMessageToClipboard"
              @reaction:add="sendReaction"
              @reaction:remove="removeReaction"
              @emoji:select="onEmojiSelect"
              @update:show-emoji-picker="showEmojiPicker = $event"
            />
          </template>
        </a-chat-transaction>
      </template>

      <template #form>
        <a-chat-form
          ref="chatFormRef"
          :show-send-button="true"
          :send-on-enter="sendMessageOnEnter"
          :show-divider="true"
          :label="t('chats.message')"
          :should-disable-input="isWelcomeChat(partnerId) || publicKeyDisable"
          :message-text="messageText"
          @message="onMessage"
          @error="onMessageError"
          @esc="cancelReplyMessage"
          :validator="validateMessage"
          :partner-id="partnerId"
        >
          <template #append>
            <chat-menu
              v-model="isMenuOpen"
              class="chat-menu"
              :partner-id="partnerId"
              :reply-to-id="replyToId"
              @files="handleAttachments"
            />
          </template>

          <template #preview-file>
            <FilesPreview
              v-if="attachments.list.length > 0"
              :files="attachments.list"
              @remove-item="attachments.remove"
              @cancel="cancelPreviewFile"
            />
          </template>

          <template #reply-preview v-if="replyMessage">
            <a-chat-reply-preview
              :partner-id="partnerId"
              :message="replyMessage"
              @cancel="cancelReplyMessage"
            />
          </template>
        </a-chat-form>
      </template>

      <template #fab>
        <v-badge
          :modelValue="numOfNewMessages > 0"
          floating
          location="top center"
          v-if="!isScrolledToBottom"
          color="primary"
          :content="numOfNewMessages > 0 ? numOfNewMessages : undefined"
        >
          <v-btn icon fab size="small" @click="chatRef.scrollToBottom()">
            <v-icon :icon="mdiChevronDown" size="xx-large" />
          </v-btn>
        </v-badge>
      </template>
    </a-chat>
    <ProgressIndicator v-if="replyLoadingChatHistory" />
  </v-card>
</template>

<script lang="ts" setup>
import AChatReactions from '@/components/AChat/AChatReactions/AChatReactions.vue'
import { FileData } from '@/lib/files'
import { emojiWeight } from '@/lib/chat/emoji-weight/emojiWeight'
import { NormalizedChatMessageTransaction } from '@/lib/chat/helpers'
import { canReferToMessage, isRejectedOutgoingMessage } from '@/lib/chat/helpers/messageActions'
import { isMessageTooLong } from '@/lib/chat/messageLength'
import { vibrate } from '@/lib/vibrate'
import { useAttachments } from '@/stores/attachments'
import { computed, nextTick, onBeforeMount, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Visibility from 'visibilityjs'
import copyToClipboard from 'copy-to-clipboard'
import { logger } from '@/utils/devTools/logger'

import {
  Cryptos,
  Fees,
  UPLOAD_MAX_FILE_COUNT,
  UPLOAD_MAX_FILE_SIZE,
  CHAT_MESSAGE_BUBBLE_TIME_OFFSET
} from '@/lib/constants'
import EmojiPicker from '@/components/EmojiPicker.vue'

import { mdiChevronDown } from '@mdi/js'

import {
  AChat,
  AChatMessage,
  AChatTransaction,
  AChatForm,
  AChatReplyPreview,
  AChatMessageActionsMenu,
  AChatActionsOverlay,
  AChatReactionSelect,
  AChatMessageStatusNote,
  FilesPreview
} from '@/components/AChat'
import ChatMessageActions from './ChatMessageActions.vue'
import ChatToolbar from '@/components/Chat/ChatToolbar.vue'
import ChatAvatar from '@/components/Chat/ChatAvatar.vue'
import ChatMenu from '@/components/Chat/ChatMenu.vue'
import CryptoIcon from '@/components/icons/CryptoIcon.vue'
import FreeTokensDialog from '@/components/FreeTokensDialog.vue'
import { isMobile } from '@/lib/display-mobile'
import { isAdamantChat, isWelcomeChat, isWelcomeMessage } from '@/lib/chat/meta/utils'
import AChatAttachment from '@/components/AChat/AChatAttachment/AChatAttachment.vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useStore } from 'vuex'
import { useChatsSpinner } from '@/hooks/useChatsSpinner'
import ProgressIndicator from '@/components/ProgressIndicator.vue'
import { useChatStateStore } from '@/stores/modal-state'
import ChatPlaceholder from '@/components/Chat/ChatPlaceholder.vue'
import { CHAT_CONNECTION_SPINNER_SIZE } from '@/components/Chat/helpers/uiMetrics'
import { watchImmediate } from '@vueuse/core'
import { NodeStatusResult } from '@/lib/nodes/abstract.node'
import { usePublicKeyFetch } from '@/components/Chat/composables/usePublicKeyFetch'

const validationErrors = {
  emptyMessage: 'EMPTY_MESSAGE',
  notEnoughFunds: 'NON_ENOUGH_FUNDS',
  notEnoughFundsNewAccount: 'NON_ENOUGH_FUNDS_NEW_ACCOUNT',
  messageTooLong: 'MESSAGE_LENGTH_EXCEED'
}

const props = defineProps({
  partnerId: {
    type: String,
    required: true
  }
})
const emit = defineEmits(['click:chat-avatar'])

const route = useRoute()
const router = useRouter()
const store = useStore()
const { t, te, locale } = useI18n()
const showSpinner = useChatsSpinner()
const currentLocale = computed(() => String(locale.value))

const messageText = computed(() => {
  const queryMessageText = route.query.messageText
  const routeMessageText = Array.isArray(queryMessageText) ? queryMessageText[0] : queryMessageText
  const draftMessage = store.getters['draftMessage/draftMessage'](props.partnerId)

  return routeMessageText ?? draftMessage ?? ''
})

const isMenuOpen = ref(false)

const dateRefreshKey = ref(0)
const lastVisibleDate = ref(new Date().toDateString())

const attachments = useAttachments(props.partnerId)()
const handleAttachments = (files: FileData[]) => {
  const maxFileSizeExceeded = files.some(({ file }) => file.size >= UPLOAD_MAX_FILE_SIZE)
  const maxFileCountExceeded = attachments.list.length + files.length > UPLOAD_MAX_FILE_COUNT

  attachments.add(files)

  if (maxFileCountExceeded) {
    store.dispatch('snackbar/show', {
      message: t('chats.max_files', { count: UPLOAD_MAX_FILE_COUNT })
    })
  } else if (maxFileSizeExceeded) {
    store.dispatch('snackbar/show', {
      message: t('chats.max_file_size', { count: UPLOAD_MAX_FILE_SIZE })
    })
  }

  chatFormRef.value.focus()
}
const replyToId = computed(() => (replyMessageId.value === -1 ? undefined : replyMessageId.value))
const hasAttachment = computed(() => attachments.list.length > 0)

const loading = ref(false)
const replyLoadingChatHistory = ref(false)
const noMoreMessages = ref(false)
const isScrolledToBottom = ref(true)
const visibilityId = ref<number | boolean | null>(null)
const flashingMessageId = ref<string | -1>(-1)
const actionsMenuMessageId = ref<string | -1>(-1)
const replyMessageId = ref<string | -1>(-1)
const showEmojiPicker = ref(false)
const {
  isGettingPublicKey,
  isKeyMissing,
  shouldDisableInput: publicKeyDisable,
  createChat
} = usePublicKeyFetch(props.partnerId)

// to handle loading spinner and allow fetching messages while the spinner is shown
// in case of connection troubles while first fetching
const allowFetchingMessages = ref(true)

const chatStateStore = useChatStateStore()

const { setShowFreeTokensDialog, setActionsDropdownMessageId } = chatStateStore

const isShowFreeTokensDialog = computed({
  get: () => chatStateStore.isShowFreeTokensDialog,
  set: setShowFreeTokensDialog
})

const actionsDropdownMessageId = computed({
  get: () => chatStateStore.actionsDropdownMessageId,
  set: setActionsDropdownMessageId
})

const messages = computed(() => store.getters['chat/messages'](props.partnerId))
const userMessages = computed(() =>
  messages.value.filter(
    (message: NormalizedChatMessageTransaction) => message.senderId === userId.value
  )
)
const userId = computed(() => store.state.address)
const isNewChat = computed(() => store.getters['chat/isNewChat'](props.partnerId))
const isNotReaction = (message: NormalizedChatMessageTransaction) => message.type !== 'reaction'
const groupedMessages = computed(() => {
  // Reactions are shown next to the messages they refer to
  const visibleMessages: NormalizedChatMessageTransaction[] = messages.value.filter(isNotReaction)

  visibleMessages.forEach((msg, index) => {
    const prevMsg = visibleMessages[index - 1]
    const nextMsg = visibleMessages[index + 1]

    const isSameGroupAsPrev =
      prevMsg &&
      msg.senderId === prevMsg.senderId &&
      msg.timestamp - prevMsg.timestamp < CHAT_MESSAGE_BUBBLE_TIME_OFFSET
    const isSameGroupAsNext =
      nextMsg &&
      msg.senderId === nextMsg.senderId &&
      nextMsg.timestamp - msg.timestamp < CHAT_MESSAGE_BUBBLE_TIME_OFFSET

    msg.showTime = !isSameGroupAsPrev
    msg.showBubble = !isSameGroupAsNext
  })

  return visibleMessages
})

const getPartnerName = (address: string) => {
  const name: string = store.getters['partners/displayName'](address) || ''

  return isAdamantChat(address) ? (te(name) ? t(name) : name || address) : name
}
const getUserMeta = (address: string) => ({
  id: address,
  name: address === userId.value ? t('chats.you') : getPartnerName(address)
})
const partners = computed(() => [getUserMeta(userId.value), getUserMeta(props.partnerId)])
const sendMessageOnEnter = computed<boolean>(() => store.state.options.sendMessageOnEnter)
const isFulfilled = computed<boolean>(() => store.state.chat.isFulfilled)
const lastMessage = computed<NormalizedChatMessageTransaction>(() =>
  store.getters['chat/lastMessage'](props.partnerId)
)
const chatPage = computed<number>(() => store.getters['chat/chatPage'](props.partnerId))
const scrollPosition = computed<number | false>(() =>
  store.getters['chat/scrollPosition'](props.partnerId)
)

const numOfNewMessages = computed<number>(() =>
  store.getters['chat/numOfNewMessages'](props.partnerId)
)
const replyMessage = computed<NormalizedChatMessageTransaction>(() =>
  store.getters['chat/messageById'](replyMessageId.value)
)
const actionMessage = computed<NormalizedChatMessageTransaction>(() =>
  store.getters['chat/messageById'](actionsMenuMessageId.value)
)
const admNodes = computed<NodeStatusResult[]>(() => store.getters['nodes/adm'])
const areAdmNodesOnline = computed(() => admNodes.value.some((node) => node.status === 'online'))

const allowPlaceholder = computed(
  () =>
    !isWelcomeChat(props.partnerId) &&
    (isNewChat.value || chatPage.value >= 1 || isAdamantChat(props.partnerId))
)

const showNewChatPlaceholder = ref(false)

const chatFormRef = ref<any>(null) // @todo type
const chatRef = ref<any>(null) // @todo type
const fetchMessagesTimeoutId = ref<ReturnType<typeof setTimeout> | null>(null)
let isUnmounted = false

// Scroll to the bottom every time window focused by desktop notification
watch(
  () => store.state.notification.desktopActivateClickCount,
  () => {
    nextTick(() => {
      chatRef.value?.scrollToBottom()
    })
  }
)

watch(numOfNewMessages, (count, previousCount) => {
  if (count > previousCount) vibrate.veryShort()
})

watch(lastMessage, () => {
  nextTick(() => {
    if (isScrolledToBottom.value) {
      chatRef.value?.scrollToBottom()
    }

    if (!Visibility.hidden() && isScrolledToBottom.value) markAsRead()
  })
})

watch(isFulfilled, (value) => {
  if (value && (!chatPage.value || chatPage.value <= 0)) fetchChatMessages()
})

watch(replyMessageId, (messageId) => {
  router.replace({
    name: 'Chat',
    query: {
      replyToId: messageId === -1 ? undefined : messageId
    }
  })
})

watch(areAdmNodesOnline, async (nodesOnline) => {
  if (!nodesOnline) return

  if (loading.value && allowFetchingMessages.value) {
    await fetchChatMessages()
  }
})

watchImmediate(messages, (updatedMessages) => {
  if (isFulfilled.value && !updatedMessages.length) {
    store.commit('chat/addNewChat', { partnerId: props.partnerId })
  }
})

onBeforeMount(() => {
  const cachedMessages: NormalizedChatMessageTransaction[] = store.getters['chat/messages'](
    props.partnerId
  )

  const chatExists = !!store.state.chat.chats[props.partnerId]
  const noMessagesAtAll = cachedMessages.length === 0

  // chatOffset check - for adamant chats (e.g. donation, Adelina) because they might have chatPage = 0
  const loadedOnce = chatPage.value >= 1 || store.getters['chat/chatOffset'](props.partnerId) === -1
  const hasUserMessages = cachedMessages.some((message) => message.senderId === userId.value)

  if (isNewChat.value || (chatExists && (noMessagesAtAll || (loadedOnce && !hasUserMessages)))) {
    showNewChatPlaceholder.value = true
  }

  window.addEventListener('keydown', onKeyPress)
})

const onVisibilityChange = (_event: Event, state: string) => {
  if (state !== 'visible') return

  const wasScrolledToBottom = isScrolledToBottom.value
  const previousScrollPosition = scrollPosition.value
  const currentDate = new Date().toDateString()
  const isNewDay = currentDate !== lastVisibleDate.value

  if (isNewDay) {
    dateRefreshKey.value = Date.now()
    lastVisibleDate.value = currentDate
  }

  nextTick(() => {
    // Messages that arrived in the meantime must not move the ones the user was reading
    if (wasScrolledToBottom) {
      chatRef.value?.scrollToBottom()
    } else if (isNewDay && previousScrollPosition !== false) {
      chatRef.value?.scrollTo(previousScrollPosition)
    }
  })

  if (wasScrolledToBottom) markAsRead()
}

onMounted(async () => {
  // Must be registered before the first request: the chat may be closed before it ends
  visibilityId.value = Visibility.change(onVisibilityChange)

  if (isFulfilled.value && chatPage.value <= 0) {
    await fetchChatMessages()
    if (isUnmounted) return
  }

  await handleEmptyChat()
  if (isUnmounted) return

  scrollBehavior()
  nextTick(() => {
    if (!chatRef.value) return
    isScrolledToBottom.value = chatRef.value.isScrolledToBottom()
  })

  const draftMessage = store.getters['draftMessage/draftReplyTold'](props.partnerId)
  if (draftMessage) {
    replyMessageId.value = draftMessage
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyPress)
  Visibility.unbind(Number(visibilityId.value))
  isUnmounted = true
  cancelFetchRetry()
  clearTimeout(highlightTimeoutId)
})

const handleEmptyChat = async () => {
  if (!messages.value.length && !store.state.chat.chats[props.partnerId]) {
    store.commit('chat/addNewChat', { partnerId: props.partnerId })
  }

  if (
    isNewChat.value ||
    (!store.state.publicKeys[props.partnerId] && !isWelcomeChat(props.partnerId))
  ) {
    const partnerName = store.getters['chat/getPartnerName'](props.partnerId)
    createChat(partnerName)
  }
}

/**
 * Validate message before sending.
 * @param message
 * @returns If `false` then validation passed without errors.
 */
const validateMessage = (message: string): string | false => {
  // Ensure that message contains at least one non-whitespace character. When attaching files, the
  // message is not mandatory
  if (!hasAttachment.value && !message.trim().length) {
    return validationErrors.emptyMessage
  }

  const isNewAccount = store.getters.isAccountNew()
  const balance = isNewAccount ? store.state.unconfirmedBalance : store.state.balance

  if (balance < Fees.NOT_ADM_TRANSFER) {
    if (isNewAccount) {
      return validationErrors.notEnoughFundsNewAccount
    } else {
      return validationErrors.notEnoughFunds
    }
  }

  if (isMessageTooLong({ message, replyToId: replyToId.value, files: attachments.list })) {
    return validationErrors.messageTooLong
  }

  return false
}

const onMessage = (message: string) => {
  sendMessage(message)
  replyMessageId.value = -1
  attachments.$reset()
  setTimeout(() => chatRef.value?.scrollToBottom())
}
const cancelPreviewFile = () => {
  attachments.$reset()
}
const onMessageError = (error: string) => {
  switch (error) {
    case validationErrors.notEnoughFundsNewAccount:
      setShowFreeTokensDialog(true)
      return
    case validationErrors.notEnoughFunds:
      store.dispatch('snackbar/show', { message: t('chats.no_money') })
      return
    case validationErrors.messageTooLong:
      store.dispatch('snackbar/show', {
        message: t('chats.too_long')
      })
      return
  }
}

const cancelReplyMessage = () => {
  replyMessageId.value = -1
  store.commit('draftMessage/deleteReplyTold', { partnerId: props.partnerId })
}

const sendMessage = (message: string) => {
  store.dispatch('draftMessage/deleteDraft', { partnerId: props.partnerId })
  const payload = { message, recipientId: props.partnerId, replyToId: replyToId.value }
  const sending =
    attachments.list.length > 0
      ? store.dispatch('chat/sendAttachment', { ...payload, files: attachments.list })
      : store.dispatch('chat/sendMessage', payload)

  // The status of the message tells the user that it was not sent
  return sending.catch((err) => {
    logger.log('chat', 'warn', err.message)
  })
}

const resendMessage = ({ id, type }: NormalizedChatMessageTransaction) => {
  const action = type === 'attachment' ? 'chat/resendRejectedAttachment' : 'chat/resendMessage'

  return store.dispatch(action, { recipientId: props.partnerId, messageId: id }).catch((err) => {
    store.dispatch('snackbar/show', {
      message: err.message
    })
    logger.log('chat', 'warn', err.message)
  })
}

const retryRejectedMessage = (message: NormalizedChatMessageTransaction) => {
  closeActionsMenu()
  closeActionsDropdown()

  return resendMessage(message)
}

const dispatchReaction = (reactToId: string, reactMessage: string) =>
  store
    .dispatch('chat/sendReaction', { recipientId: props.partnerId, reactToId, reactMessage })
    .catch((err) => {
      // The previous reaction is shown again, so tell the user why
      store.dispatch('snackbar/show', { message: t('chats.message_not_sent_status') })
      logger.log('chat', 'warn', err.message)
    })

const sendReaction = (reactToId: string, emoji: string) => {
  closeActionsMenu()
  closeActionsDropdown()
  emojiWeight.addReaction(emoji)
  return dispatchReaction(reactToId, emoji)
}

const removeReaction = (reactToId: string, emoji: string) => {
  closeActionsMenu()
  closeActionsDropdown()
  emojiWeight.removeReaction(emoji)
  return dispatchReaction(reactToId, '')
}

const onEmojiSelect = (transactionId: string, emoji: string) => {
  sendReaction(transactionId, emoji)
}

const markAsRead = () => {
  store.commit('chat/markAsRead', props.partnerId)
}

const onScrollTop = async () => {
  fetchChatMessages()
}

const onScrollBottom = () => {
  markAsRead()
}

const onScroll = (scrollPosition: number, isBottom: boolean) => {
  isScrolledToBottom.value = isBottom
  store.commit('chat/updateScrollPosition', {
    contactId: props.partnerId,
    scrollPosition
  })
}

const onClickAvatar = (address: string) => {
  emit('click:chat-avatar', address)
}

const onQuotedMessageClick = async (transactionId: string) => {
  let transactionIndex = store.getters['chat/indexOfMessage'](props.partnerId, transactionId)

  // if the message is not present in the store
  // fetch chat history until reach that message
  if (transactionIndex === -1) {
    await fetchUntilFindTransaction(transactionId)

    transactionIndex = store.getters['chat/indexOfMessage'](props.partnerId, transactionId)
  }

  // if after fetching chat history the message still cannot be found
  // then do nothing
  if (transactionIndex === -1) {
    logger.log(
      'Chat',
      'warn',
      'onQuotedMessageClick: Transaction not found in the chat history',
      `tx.id="${transactionId}"`
    )
    return
  }

  if (chatRef.value) {
    await chatRef.value.scrollToMessageEasy(transactionIndex)
  }
  highlightMessage(transactionId)
}

const onMessageLongPress = (transaction: NormalizedChatMessageTransaction) => {
  if (isWelcomeMessage(transaction) || !hasActions(transaction)) return

  openActionsMenu(transaction)
  vibrate.veryShort()
}

const onSwipeLeft = (message: NormalizedChatMessageTransaction) => {
  if (isWelcomeMessage(message) || !canReferToMessage(message, userId.value)) return

  openReplyPreview(message)
  vibrate.veryShort()
}

const openActionsMenu = (transaction: NormalizedChatMessageTransaction) => {
  showEmojiPicker.value = false
  actionsMenuMessageId.value = transaction.id
}

const closeActionsMenu = () => {
  actionsMenuMessageId.value = -1
  showEmojiPicker.value = false
}

const openActionsDropdown = (transaction: NormalizedChatMessageTransaction) => {
  showEmojiPicker.value = false
  actionsDropdownMessageId.value = transaction.id
}

const closeActionsDropdown = () => {
  actionsDropdownMessageId.value = -1
  showEmojiPicker.value = false
}

const toggleActionsDropdown = (open: boolean, transaction: NormalizedChatMessageTransaction) => {
  if (open) {
    openActionsDropdown(transaction)
  } else {
    closeActionsDropdown()
  }
}

const handleClickReactions = (transaction: NormalizedChatMessageTransaction) => {
  if (isMobile()) {
    openActionsMenu(transaction)
  } else {
    toggleActionsDropdown(true, transaction)
  }
}

const openStatusActions = (transaction: NormalizedChatMessageTransaction) => {
  if (isMobile()) {
    openActionsMenu(transaction)
  } else {
    toggleActionsDropdown(true, transaction)
  }
}

const openReplyPreview = (message: NormalizedChatMessageTransaction) => {
  closeActionsMenu()
  closeActionsDropdown()

  replyMessageId.value = message.id
  chatFormRef.value.focus()
  store.commit('draftMessage/saveReplyToId', {
    replyToId: message.id,
    partnerId: props.partnerId
  })
}

const copyMessageToClipboard = ({ message }: NormalizedChatMessageTransaction) => {
  closeActionsMenu()
  closeActionsDropdown()

  copyToClipboard(message)
  store.dispatch('snackbar/show', { message: t('home.copied'), timeout: 1000 })
}

const isRealMessage = (transaction: NormalizedChatMessageTransaction) => {
  return !isWelcomeMessage(transaction)
}

/** An attachment without a text has no actions while its files are being uploaded */
const hasActions = (transaction: NormalizedChatMessageTransaction) =>
  isRejectedOutgoingMessage(transaction, userId.value) ||
  canReferToMessage(transaction, userId.value) ||
  Boolean(transaction.message)

let highlightTimeoutId: ReturnType<typeof setTimeout> | undefined
const highlightMessage = (transactionId: string) => {
  clearTimeout(highlightTimeoutId)
  flashingMessageId.value = transactionId

  highlightTimeoutId = setTimeout(() => {
    flashingMessageId.value = -1
  }, 1000)
}

const openTransaction = (transaction: NormalizedChatMessageTransaction) => {
  if (transaction.type in Cryptos) {
    router.push({
      name: 'Transaction',
      params: {
        crypto: transaction.type,
        txId: transaction.hash
      },
      query: {
        fromChat: 'true',
        from: `/chats/${props.partnerId}`
      }
    })
  }
}

const isTransaction = (type: string) => {
  return type in Cryptos || type === 'UNKNOWN_CRYPTO'
}

const cancelFetchRetry = () => {
  if (fetchMessagesTimeoutId.value) {
    clearTimeout(fetchMessagesTimeoutId.value)
    fetchMessagesTimeoutId.value = null
  }
}

const fetchChatMessages = async () => {
  if (noMoreMessages.value) return
  if (loading.value && !allowFetchingMessages.value) return

  cancelFetchRetry()
  loading.value = true

  try {
    await store.dispatch('chat/getChatRoomMessages', { contactId: props.partnerId })
    showNewChatPlaceholder.value = allowPlaceholder.value && !userMessages.value.length
    loading.value = false
    allowFetchingMessages.value = false

    if (store.getters['chat/chatOffset'](props.partnerId) === -1) {
      noMoreMessages.value = true
    }
  } catch {
    if (isUnmounted) return
    if (store.getters['chat/chatOffset'](props.partnerId) !== -1) {
      if (areAdmNodesOnline.value) {
        // give health check time to be finished and then retry in case of miscoordination of nodes statuses
        // (when areAdmNodesOnline says there are some nodes online, but the request fails with allNodesOffline error)
        fetchMessagesTimeoutId.value = setTimeout(() => {
          // The spinner is shown while waiting, but no request is in progress
          loading.value = false
          fetchChatMessages()
        }, 5000)
        return
      }

      return (allowFetchingMessages.value = true)
    }
    loading.value = false
  } finally {
    if (isWelcomeChat(props.partnerId)) {
      loading.value = false
    }
    chatRef.value?.maintainScrollPosition()
  }
}
const fetchUntilFindTransaction = (transactionId: string) => {
  const fetchMessages = async () => {
    await store.dispatch('chat/getChatRoomMessages', { contactId: props.partnerId })

    chatRef.value?.maintainScrollPosition()

    const transactionFound = store.getters['chat/partnerMessageById'](
      props.partnerId,
      transactionId
    )
    if (transactionFound || isUnmounted) return

    if (store.getters['chat/chatOffset'](props.partnerId) > -1) {
      await new Promise((resolve) => setTimeout(resolve, 200))
      return fetchMessages()
    }
  }

  replyLoadingChatHistory.value = true

  return fetchMessages()
    .catch(() => {
      // A failed request does not mean that the whole history is loaded
      noMoreMessages.value = store.getters['chat/chatOffset'](props.partnerId) === -1
    })
    .finally(() => {
      replyLoadingChatHistory.value = false
    })
}

const scrollBehavior = () => {
  nextTick(() => {
    if (!chatRef.value) {
      return
    }
    const numOfVisibleNewMessages =
      numOfNewMessages.value > 0
        ? messages.value.slice(-numOfNewMessages.value).filter(isNotReaction).length
        : 0

    if (numOfVisibleNewMessages > 0) {
      chatRef.value.scrollToMessage(numOfVisibleNewMessages - 1)
    } else if (scrollPosition.value !== false) {
      chatRef.value.scrollTo(scrollPosition.value)
    } else {
      chatRef.value.scrollToBottom()
    }

    markAsRead()
  })
}

const hasFocusedEditableElement = () => {
  const activeElement = document.activeElement

  if (!(activeElement instanceof HTMLElement)) {
    return false
  }

  if (activeElement instanceof HTMLTextAreaElement) {
    return !activeElement.readOnly && !activeElement.disabled
  }

  if (activeElement instanceof HTMLInputElement) {
    return !activeElement.readOnly && !activeElement.disabled
  }

  return activeElement.isContentEditable
}

const onKeyPress = (e: KeyboardEvent) => {
  if (e.code === 'Enter' && !isShowFreeTokensDialog.value && !hasFocusedEditableElement()) {
    e.preventDefault()
    e.stopPropagation()
    chatFormRef.value.focus()
  }
}
</script>

<style scoped lang="scss">
@use 'sass:map';
@use 'sass:color';
@use '@/assets/styles/settings/_colors.scss';

.chat-menu {
  margin-inline-end: var(--a-space-3);
}
.chat {
  height: var(--a-layout-height);
  box-shadow: none;
  background-color: transparent !important;
}

.chat-avatar {
  margin-inline-end: var(--a-space-1);
}

.chat__connection-spinner {
  margin-inline: var(--a-space-1) var(--a-space-4);
}

/** Themes **/
.v-theme--light {
  .connection-spinner {
    color: map.get(colors.$adm-colors, 'grey');
  }
}

.v-theme--dark {
  .connection-spinner {
    color: map.get(colors.$adm-colors, 'regular');
  }
}

:deep(.v-badge .v-btn) {
  z-index: 1;
  color: map.get(colors.$adm-colors, 'primary');
  border-radius: 50%;
  background-color: color.adjust(map.get(colors.$adm-colors, 'primary2'), $alpha: -0.7);
  box-shadow: none;
}
</style>
