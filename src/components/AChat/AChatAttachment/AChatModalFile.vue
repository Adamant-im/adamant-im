<template>
  <v-carousel-item :class="classes.root" :max-width="fileMaxWidth" :max-height="fileMaxHeight">
    <v-card :class="classes.card" width="100%" height="100%">
      <div :class="classes.container">
        <IconFile :width="iconSize" :height="iconSize" :text="fileExtension" />

        <div>
          <div :class="classes.fileName">{{ fileName }}</div>
          <div :class="classes.fileSize">{{ formatBytes(fileSize) }}</div>

          <slot />
        </div>
      </div>
    </v-card>
  </v-carousel-item>
</template>

<script lang="ts">
import { computed, defineComponent, PropType } from 'vue'

import IconFile from '@/components/icons/common/IconFile.vue'
import { FileAsset } from '@/lib/adamant-api/asset'
import { formatBytes, formatFileExtension } from '@/lib/files'
import { sanitizeAttachmentFileName } from '@/lib/files/nativeAttachmentPath'
import {
  CHAT_MODAL_FILE_ICON_SIZE,
  CHAT_MODAL_FILE_MAX_HEIGHT,
  CHAT_MODAL_FILE_MAX_WIDTH
} from '@/components/AChat/helpers/uiMetrics'

const className = 'a-chat-modal-file'
const classes = {
  root: className,
  card: `${className}__card`,
  container: `${className}__container`,
  fileName: `${className}__file-name`,
  fileSize: `${className}__file-size`
}
export default defineComponent({
  components: { IconFile },
  props: {
    file: {
      type: Object as PropType<FileAsset>,
      required: true
    }
  },
  setup(props) {
    const fileExtension = computed(() => {
      const sanitizedExt = props.file.extension
        ? sanitizeAttachmentFileName(props.file.extension, '')
        : undefined
      return formatFileExtension(sanitizedExt)
    })

    const fileName = computed(() => {
      const { name = '', extension } = props.file
      const rawName = extension ? `${name}.${extension}` : name

      return sanitizeAttachmentFileName(rawName, 'UNNAMED')
    })

    const fileSize = computed(() => props.file.size)

    return {
      classes,
      fileName,
      fileExtension,
      fileSize,
      formatBytes,
      fileMaxWidth: CHAT_MODAL_FILE_MAX_WIDTH,
      fileMaxHeight: CHAT_MODAL_FILE_MAX_HEIGHT,
      iconSize: CHAT_MODAL_FILE_ICON_SIZE
    }
  }
})
</script>

<style lang="scss" scoped>
@use 'sass:map';
@use '@/assets/styles/components/_layout-primitives.scss' as layoutPrimitives;
@use '@/assets/styles/settings/_colors.scss';
@use '@/assets/styles/themes/adamant/_mixins.scss';
@use 'vuetify/settings';

.a-chat-modal-file {
  display: flex;
  align-items: center;
  justify-content: space-around;
  flex-grow: unset;

  :deep(.v-responsive__content) {
    display: flex;
    align-items: center;
    justify-content: space-around;
  }

  &__card {
    margin: var(--a-space-2);
  }

  &__container {
    height: inherit;
    @include layoutPrimitives.a-flex-center();
    gap: var(--a-space-2);
  }

  &__file-name {
    @include mixins.a-text-caption();
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: var(--a-chat-modal-file-name-max-width);
  }

  &__file-size {
    @include mixins.a-text-regular-enlarged();
  }
}

.v-theme--dark {
  .a-chat-modal-file {
    &__card {
      background-color: map.get(colors.$adm-colors, 'black2');
      border: var(--a-border-width-thin) solid
        map.get(colors.$adm-colors, 'secondary2-slightly-transparent');
    }

    &__file-name {
      color: map.get(settings.$shades, 'white');
    }

    &__file-size {
      color: var(--a-color-text-muted-dark);
    }
  }
}

.v-theme--light {
  .a-chat-modal-file {
    &__card {
      background-color: map.get(colors.$adm-colors, 'secondary2');
      border: var(--a-border-width-thin) solid map.get(colors.$adm-colors, 'secondary');
    }

    &__file-name {
      color: map.get(colors.$adm-colors, 'regular');
    }

    &__file-size {
      color: var(--a-color-text-muted-light);
    }
  }
}
</style>
