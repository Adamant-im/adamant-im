<template>
  <v-list-item v-if="isLoadingSeparator">
    <div :class="`${className}__loading-separator`">
      <v-icon
        ref="loadingDots"
        :class="{ kmove: isLoadingSeparatorActive }"
        :icon="mdiDotsHorizontal"
      />
    </div>
  </v-list-item>
  <v-list-item
    lines="two"
    :class="{
      [className]: true,
      [`${className}--active`]: isActive
    }"
    @click="$emit('click')"
  >
    <template #prepend>
      <icon v-if="isWelcomeChat(contactId)" :class="`${className}__icon`">
        <adm-fill-icon />
      </icon>
      <div v-else :class="`${className}__chat-avatar`">
        <chat-avatar :size="CHAT_PREVIEW_AVATAR_SIZE" :user-id="contactId" use-public-key />
      </div>

      <v-badge
        :class="`${className}__badge`"
        v-if="numOfNewMessages > 0"
        overlap
        color="primary"
        :content="numOfNewMessages > 99 ? '99+' : numOfNewMessages"
      />
    </template>

    <div>
      <div :class="`${className}__heading`">
        <v-list-item-title :class="`${className}__title`">{{ chatName }}</v-list-item-title>
        <div v-if="!isMessageReadonly" :class="`${className}__date`">
          {{ formatDate(createdAt) }}
        </div>
      </div>

      <!-- New chat (no messages yet) -->
      <template v-if="isNewChat">
        <v-list-item-subtitle>&nbsp;</v-list-item-subtitle>
      </template>

      <!-- Transaction -->
      <template v-else-if="isTransferType">
        <TransactionProvider :transaction="transaction">
          <template #default="{ status }">
            <v-list-item-subtitle :class="`${className}__subtitle`">
              <v-icon
                v-if="!isIncomingTransaction"
                :size="CHAT_PREVIEW_STATUS_ICON_SIZE"
                :icon="tsIcon(status)"
                :color="tsColor(status)"
                :class="[`${className}__status-icon`, `${className}__status-icon--leading`]"
              />
              <span>
                {{ transactionDirection }}
                <bdi dir="ltr">{{ transactionPreviewAmount }}</bdi>
              </span>
              <v-icon
                v-if="isIncomingTransaction"
                :size="CHAT_PREVIEW_STATUS_ICON_SIZE"
                :icon="tsIcon(status)"
                :color="tsColor(status)"
                :class="[`${className}__status-icon`, `${className}__status-icon--trailing`]"
              />
            </v-list-item-subtitle>
          </template>
        </TransactionProvider>
      </template>
      <!-- Attachment -->
      <template v-else-if="isAttachment">
        <v-list-item-subtitle :class="`${className}__subtitle`">
          <v-icon
            v-if="isOutgoingTransaction"
            :icon="admStatusIcon"
            :size="CHAT_PREVIEW_STATUS_ICON_SIZE"
            :class="[`${className}__status-icon`, `${className}__status-icon--leading`]"
          />
          {{ attachmentText }}
        </v-list-item-subtitle>
      </template>
      <!-- Reaction -->
      <template v-else-if="isReaction">
        <v-list-item-subtitle :class="`${className}__subtitle`">
          {{ reactedText }}
        </v-list-item-subtitle>
      </template>

      <!-- Message -->
      <template v-else>
        <!-- A user message keeps its own direction, so a long LTR message in an RTL list is
             truncated at its end, not at its beginning -->
        <v-list-item-subtitle
          :class="`${className}__subtitle`"
          :dir="isMessageI18n ? undefined : 'auto'"
        >
          <template v-if="isOutgoingTransaction">
            <v-icon
              v-if="transaction.isReply && isConfirmed"
              :icon="mdiArrowLeftTop"
              :size="CHAT_PREVIEW_STATUS_ICON_SIZE"
              :class="[
                `${className}__status-icon`,
                `${className}__status-icon--leading`,
                `${className}__reply-icon`
              ]"
            />
            <v-icon
              v-else
              :icon="admStatusIcon"
              :size="CHAT_PREVIEW_STATUS_ICON_SIZE"
              :class="[`${className}__status-icon`, `${className}__status-icon--leading`]"
            />
          </template>

          <preview-text :text="lastMessageTextNoFormats" />
        </v-list-item-subtitle>
      </template>
    </div>
  </v-list-item>
</template>

<script lang="ts" setup>
import { computed } from 'vue'
import { useStore } from 'vuex'
import { useI18n } from 'vue-i18n'

import AdmFillIcon from '@/components/icons/AdmFill.vue'
import ChatAvatar from '@/components/Chat/ChatAvatar.vue'
import Icon from '@/components/icons/BaseIcon.vue'
import PreviewText from '@/components/common/PreviewText'
import currency from '@/filters/currencyAmountWithSymbol'
import formatDate from '@/filters/dateBrief'
import { formatChatPreviewMessage } from '@/lib/markdown'
import { isAdamantChat, isWelcomeChat } from '@/lib/chat/meta/utils'
import type { NormalizedChatMessageTransaction } from '@/lib/chat/helpers'
import { getAttachmentPreviewText } from '@/lib/chat/helpers/getAttachmentPreviewText'
import { isStringEqualCI } from '@/lib/textHelpers'
import { tsColor, tsIcon, TransactionStatus as TS } from '@/lib/constants'
import { useChatName } from '@/components/AChat/hooks/useChatName'
import { TransactionProvider } from '@/providers/TransactionProvider'
import { mdiArrowLeftTop, mdiCheck, mdiDotsHorizontal } from '@mdi/js'
import { AdamantChatMeta } from '@/lib/chat/meta/chat-meta'

const className = 'chat-brief'
const CHAT_PREVIEW_AVATAR_SIZE = 52
const CHAT_PREVIEW_STATUS_ICON_SIZE = 15

type Props = {
  userId: string
  contactId: string
  transaction: NormalizedChatMessageTransaction
  isMessageReadonly?: boolean
  adamantChatMeta?: AdamantChatMeta | null
  isLoadingSeparator?: boolean
  isLoadingSeparatorActive?: boolean
  isActive?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  isMessageReadonly: false,
  adamantChatMeta: null,
  isLoadingSeparator: false,
  isLoadingSeparatorActive: false,
  isActive: false
})

defineEmits<{
  (e: 'click'): void
}>()

const store = useStore()
const { t } = useI18n()

const contactId = computed(() => props.contactId)
const chatName = useChatName(contactId, true)

const isTransferType = computed(
  () =>
    props.transaction.type !== 'message' &&
    props.transaction.type !== 'reaction' &&
    props.transaction.type !== 'attachment'
)
const isAttachment = computed(() => props.transaction.type === 'attachment')
const attachmentText = computed(() =>
  isAttachment.value ? getAttachmentPreviewText(props.transaction, t) : ''
)
const isReaction = computed(() => props.transaction.type === 'reaction')

const reactedText = computed(() => {
  const reaction = props.transaction.asset.react_message
  const isRemoveReaction = !reaction

  if (isRemoveReaction) {
    const label = isOutgoingTransaction.value
      ? `${t('chats.you')}: ${t('chats.you_removed_reaction')}`
      : t('chats.partner_removed_reaction')

    return label
  } else {
    const label = isOutgoingTransaction.value
      ? `${t('chats.you')}: ${t('chats.you_reacted')}`
      : t('chats.partner_reacted')

    return `${label} ${reaction}`
  }
})
const isNewChat = computed(() => !props.transaction.type)
const isMessageI18n = computed(() => props.transaction.i18n)

const lastMessageText = computed(() => props.transaction.message || '')
const lastMessageTextLocalized = computed(() =>
  isMessageI18n.value ? t(lastMessageText.value) : lastMessageText.value
)
const lastMessageTextNoFormats = computed(() => {
  if (isAdamantChat(contactId.value) || store.state.options.formatMessages) {
    return formatChatPreviewMessage(lastMessageTextLocalized.value)
  }

  return lastMessageTextLocalized.value
})
const transactionDirection = computed(() => {
  const direction = isStringEqualCI(props.userId, props.transaction.senderId)
    ? t('chats.sent_label')
    : t('chats.received_label')

  return direction
})
const transactionPreviewAmount = computed(() =>
  currency(props.transaction.amount, props.transaction.type)
)
const isIncomingTransaction = computed(
  () => !isStringEqualCI(props.userId, props.transaction.senderId)
)
const isOutgoingTransaction = computed(() => !isIncomingTransaction.value)
const numOfNewMessages = computed(() => store.getters['chat/numOfNewMessages'](contactId.value))
const createdAt = computed(() => props.transaction.timestamp)

const status = computed(() => props.transaction.status)
const admStatusIcon = computed(() =>
  status.value === TS.REGISTERED ? mdiCheck : tsIcon(status.value)
)
const isConfirmed = computed(() => status.value === TS.CONFIRMED)
</script>

<style lang="scss" scoped>
@use 'sass:map';
@use '@/assets/styles/components/_directional-icon.scss' as directionalIcon;
@use '@/assets/styles/components/_color-roles.scss' as colorRoles;
@use '@/assets/styles/components/_layout-primitives.scss' as layoutPrimitives;
@use '@/assets/styles/settings/_colors.scss';
@use '@/assets/styles/themes/adamant/_mixins.scss';

@keyframes movement {
  from {
    left: calc(var(--a-chat-brief-loading-separator-shift) * -1);
  }
  to {
    left: var(--a-chat-brief-loading-separator-shift);
  }
}

.kmove {
  --a-chat-brief-loading-separator-shift: 50px;
  --a-chat-brief-loading-separator-duration: 500ms;
  position: relative;
  animation-name: movement;
  animation-duration: var(--a-chat-brief-loading-separator-duration);
  animation-iteration-count: infinite;
  animation-direction: alternate;
}

/**
 * 1. Message/Transaction content.
 */
.chat-brief {
  --a-chat-brief-avatar-size: var(--a-chat-preview-avatar-size);
  --a-chat-brief-avatar-gap: var(--a-space-4);
  --a-chat-brief-date-gap: var(--a-space-4);
  --a-chat-brief-heading-gap: var(--a-chat-preview-heading-gap);
  --a-chat-brief-icon-size: var(--a-chat-preview-avatar-size);
  --a-chat-brief-item-padding-inline-start: var(--a-chat-preview-item-padding-inline-start);
  --a-chat-brief-item-padding-inline-end: var(--a-chat-preview-item-padding-inline-end);
  --a-chat-brief-subtitle-line-height: 1.5;
  --a-chat-brief-border-width: var(--a-border-width-thin);
  --a-chat-brief-icon-fill-light: var(--a-color-icon-subtle-light);
  @include colorRoles.a-color-role-subtle-var('--a-chat-brief-meta-color');
  position: relative;
  padding-inline-start: var(--a-chat-brief-item-padding-inline-start);
  padding-inline-end: var(--a-chat-brief-item-padding-inline-end);

  &__loading-separator {
    display: flex;
    justify-content: center;
  }

  &__chat-avatar {
    margin-inline-end: var(--a-chat-brief-avatar-gap);
  }

  &__icon {
    width: var(--a-chat-brief-icon-size);
    height: var(--a-chat-brief-icon-size);
    margin-inline-end: var(--a-chat-brief-avatar-gap);

    :deep(.svg-icon) {
      width: 100%;
      height: 100%;
    }
  }

  &__heading {
    @include layoutPrimitives.a-flex-space-between-center();
    margin-bottom: var(--a-chat-brief-heading-gap);
  }

  &__title {
    @include mixins.a-text-regular-enlarged-bold();
    line-height: var(--a-line-height-md);
    margin-bottom: 0;
  }

  &__subtitle {
    @include mixins.a-text-explanation-enlarged-bold();
    line-height: var(--a-chat-brief-subtitle-line-height);
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &__date {
    @include mixins.a-text-explanation-small();
    margin-inline-start: var(--a-chat-brief-date-gap);
    white-space: nowrap;
  }

  &__status-icon {
    display: inline-flex;
    vertical-align: middle;
    transform: translateY(var(--a-chat-preview-status-icon-shift-y));

    &--leading {
      margin-inline-end: var(--a-space-1);
    }

    &--trailing {
      margin-inline-start: var(--a-space-1);
    }
  }

  // The status icon already uses `transform` to align vertically, so the glyph is mirrored
  &__reply-icon :deep(svg) {
    @include directionalIcon.a-directional-icon();
  }

  &__badge {
    :deep(.v-badge__badge) {
      inset-inline-start: calc(100% - var(--a-space-3) - var(--a-space-4)) !important;
      font-size: var(--a-font-size-sm);
      width: var(--a-size-badge-md);
      height: var(--a-size-badge-md);
    }
  }
}

/** Themes **/
.v-theme--light {
  .chat-brief {
    border-bottom: var(--a-chat-brief-border-width) solid map.get(colors.$adm-colors, 'secondary2');

    &__date {
      color: var(--a-chat-brief-meta-color);
    }

    &__icon {
      fill: var(--a-chat-brief-icon-fill-light);
    }

    &--active {
      @include mixins.linear-gradient-light-gray();
    }

    :deep(.v-list-item-subtitle) {
      color: var(--a-chat-brief-meta-color);
    }
  }
}
.v-theme--dark {
  .chat-brief {
    &--active {
      @include mixins.linear-gradient-dark-soft();
    }

    :deep(.v-list-item-subtitle) {
      color: var(--a-chat-brief-meta-color);
    }
  }
}
</style>
