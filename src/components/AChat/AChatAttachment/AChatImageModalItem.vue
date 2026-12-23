<template>
  <v-carousel-item :class="classes.root" :src="imageUrl" :max-width="width" :max-height="height">
    <div v-if="hasError" :class="classes.state">
      <v-icon :class="classes.errorIcon" :icon="mdiImageOff" />
      <div :class="classes.errorText">{{ t('chats.image_loading_error') }}</div>
      <v-btn variant="tonal" :prepend-icon="mdiRefresh" @click="loadImage">
        {{ t('chats.chat_actions.retry') }}
      </v-btn>
    </div>
    <div v-else-if="!imageUrl" :class="classes.state">
      <v-progress-circular indeterminate />
    </div>
  </v-carousel-item>
</template>

<script lang="ts">
import { defineComponent, PropType, ref, onMounted, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useStore } from 'vuex'
import { mdiImageOff, mdiRefresh } from '@mdi/js'

import { useAttachmentPublicKey } from '@/components/AChat/hooks/useAttachmentPublicKey'
import { NormalizedChatMessageTransaction } from '@/lib/chat/helpers'
import { FileAsset } from '@/lib/adamant-api/asset'
import { logger } from '@/utils/devTools/logger'

const className = 'a-chat-image-modal-item'
const classes = {
  root: className,
  state: `${className}__state`,
  errorIcon: `${className}__error-icon`,
  errorText: `${className}__error-text`
}

export default defineComponent({
  props: {
    file: {
      type: Object as PropType<FileAsset>,
      required: true
    },
    transaction: {
      type: Object as PropType<NormalizedChatMessageTransaction>,
      required: true
    }
  },
  setup(props) {
    const { t } = useI18n()
    const store = useStore()
    const imageUrl = ref('')
    const hasError = ref(false)

    const width = computed(() => props.file.resolution?.[0])
    const height = computed(() => props.file.resolution?.[1])
    const publicKey = useAttachmentPublicKey(() => props.transaction)

    const loadImage = async () => {
      const { id, nonce, size } = props.file

      hasError.value = false
      try {
        imageUrl.value = await store.dispatch('attachment/getAttachmentUrl', {
          cid: id,
          publicKey: publicKey.value,
          nonce,
          size
        })
      } catch (error) {
        hasError.value = true
        logger.log('AChatImageModalItem', 'warn', 'Failed to load the image', error)
      }
    }

    onMounted(loadImage)

    return {
      classes,
      hasError,
      height,
      imageUrl,
      loadImage,
      mdiImageOff,
      mdiRefresh,
      t,
      width
    }
  }
})
</script>

<style scoped lang="scss">
@use '@/assets/styles/components/_layout-primitives.scss' as layoutPrimitives;

.a-chat-image-modal-item {
  display: flex;
  align-items: center;
  justify-content: space-around;

  &__state {
    @include layoutPrimitives.a-flex-center();
    flex-direction: column;
    gap: var(--a-space-4);
    width: 100%;
    height: 100%;
  }

  &__error-icon {
    font-size: calc(var(--a-space-4) * 4);
  }
}
</style>
