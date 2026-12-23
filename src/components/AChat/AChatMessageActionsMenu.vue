<template>
  <v-list
    v-if="primaryAction || canCopy"
    density="compact"
    variant="text"
    :class="classes.vList"
    elevation="9"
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

<script>
import { defineComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import { mdiContentCopy } from '@mdi/js'
import { useMessageActions } from './hooks/useMessageActions'

const className = 'message-actions-menu'
const classes = {
  root: className,
  vList: `${className}__list`,
  vOverlayContent: `${className}__overlay-content`,
  vOverlayContentLeft: `${className}__overlay-content--left`,
  vOverlayContentRight: `${className}__overlay-content--right`,
  replyIcon: `${className}__reply-icon`
}

export default defineComponent({
  props: {
    transaction: {
      type: Object,
      required: true
    }
  },
  emits: ['update:modelValue', 'click:reply', 'click:copy', 'click:retry'],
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
@use '@/assets/styles/components/_chat.scss';

.message-actions-menu {
  --a-chat-message-actions-menu-list-padding-block: 0;
  --a-chat-message-actions-menu-overlay-inset-inline: var(--a-space-4);
  --a-chat-message-actions-menu-list-min-width: 160px;

  &__list {
    @include chatActionSurface.a-chat-action-surface();
    padding-top: var(--a-chat-message-actions-menu-list-padding-block);
    padding-bottom: var(--a-chat-message-actions-menu-list-padding-block);
    min-width: var(--a-chat-message-actions-menu-list-min-width);
  }

  &__reply-icon {
    @include directionalIcon.a-directional-icon();
  }

  &__overlay-content {
    &--left {
      left: var(--a-chat-message-actions-menu-overlay-inset-inline) !important;
    }

    &--right {
      left: unset !important;
      right: calc(
        var(--a-chat-message-actions-menu-overlay-inset-inline) + #{chat.$scroll-bar-width}
      );
    }
  }
}
</style>
