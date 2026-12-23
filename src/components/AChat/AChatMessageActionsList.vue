<template>
  <v-list
    v-if="primaryAction || canCopy"
    density="compact"
    variant="text"
    elevation="9"
    :class="classes.root"
  >
    <v-list-item v-if="primaryAction" @click="$emit(primaryAction.event)">
      <v-list-item-title>{{ primaryAction.label }}</v-list-item-title>

      <template #append>
        <v-icon
          :icon="primaryAction.icon"
          :class="{ [classes.replyIcon]: primaryAction.event === 'click:reply' }"
        />
      </template>
    </v-list-item>

    <v-divider v-if="primaryAction && canCopy" />

    <v-list-item v-if="canCopy" @click="$emit('click:copy')">
      <v-list-item-title>{{ t('chats.chat_actions.copy') }}</v-list-item-title>

      <template #append>
        <v-icon :icon="mdiContentCopy" />
      </template>
    </v-list-item>
  </v-list>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { useI18n } from 'vue-i18n'
import { mdiContentCopy } from '@mdi/js'
import { NormalizedChatMessageTransaction } from '@/lib/chat/helpers'
import { useMessageActions } from './hooks/useMessageActions'

const className = 'message-actions-list'
const classes = {
  root: className,
  replyIcon: `${className}__reply-icon`
}

export default defineComponent({
  props: {
    transaction: {
      type: Object as PropType<NormalizedChatMessageTransaction>,
      required: true
    }
  },
  emits: ['click:reply', 'click:copy', 'click:retry'],
  setup(props) {
    const { t } = useI18n()
    const { primaryAction, canCopy } = useMessageActions(() => props.transaction)

    return { classes, t, primaryAction, canCopy, mdiContentCopy }
  }
})
</script>

<style lang="scss">
@use '@/assets/styles/components/_chat-action-surface.scss' as chatActionSurface;
@use '@/assets/styles/components/_directional-icon.scss' as directionalIcon;

.message-actions-list {
  --a-chat-message-actions-list-padding-block: 0;
  --a-chat-message-actions-list-offset-top: var(--a-space-2);
  @include chatActionSurface.a-chat-action-surface();
  padding-top: var(--a-chat-message-actions-list-padding-block);
  padding-bottom: var(--a-chat-message-actions-list-padding-block);
  margin-top: var(--a-chat-message-actions-list-offset-top);

  &__reply-icon {
    @include directionalIcon.a-directional-icon();
  }
}
</style>
