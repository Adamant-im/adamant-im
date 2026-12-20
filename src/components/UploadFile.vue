<template>
  <input
    :accept="accept"
    ref="fileInput"
    :class="classes.input"
    multiple
    type="file"
    @change="uploadFile"
  />
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { useI18n } from 'vue-i18n'
import { useStore } from 'vuex'
import { logger } from '@/utils/devTools/logger'
import {
  computeCID,
  cropImage,
  readFileAsBuffer,
  readFileAsDataURL,
  stripImageMetadata,
  type FileData
} from '@/lib/files'
import { UPLOAD_MAX_FILE_COUNT, UPLOAD_MAX_FILE_SIZE } from '@/lib/constants'
import { useAttachments } from '@/stores/attachments'

import { encodeFile } from '@/lib/adamant-api'

function getImageResolution(file: File): Promise<{ width?: number; height?: number }> {
  return new Promise((resolve) => {
    const img = new Image()
    const objectUrl = URL.createObjectURL(file)
    img.onload = () => {
      resolve({ width: img.width, height: img.height })
      URL.revokeObjectURL(objectUrl)
    }
    img.onerror = (err) => {
      logger.log('UploadFile', 'warn', 'Error loading image:', err)
      resolve({})
      URL.revokeObjectURL(objectUrl)
    }

    img.src = objectUrl
  })
}

export default defineComponent({
  props: {
    accept: {
      type: String as PropType<string>,
      default: ''
    },
    partnerId: {
      type: String as PropType<string>,
      required: true
    }
  },
  emits: ['file'],
  setup(props, { emit }) {
    const className = 'upload-file'
    const classes = {
      input: `${className}__input`
    }
    const store = useStore()
    const { t } = useI18n()
    const attachments = useAttachments(props.partnerId)()

    const uploadFile = async (event: Event) => {
      const input = event.target as HTMLInputElement
      const selectedFiles = input.files

      if (!selectedFiles) {
        logger.log('UploadFile', 'warn', 'No files selected')
        return
      }

      const rawSelection = Array.from(selectedFiles)
      const remainingSlots = Math.max(0, UPLOAD_MAX_FILE_COUNT - attachments.list.length)
      const maxFileCountExceeded = rawSelection.length > remainingSlots
      const filesWithinCount = rawSelection.slice(0, remainingSlots)
      const maxFileSizeExceeded = filesWithinCount.some((file) => file.size >= UPLOAD_MAX_FILE_SIZE)
      const allowedFiles = filesWithinCount.filter((file) => file.size < UPLOAD_MAX_FILE_SIZE)

      if (maxFileCountExceeded) {
        void store.dispatch('snackbar/show', {
          message: t('chats.max_files', { count: UPLOAD_MAX_FILE_COUNT })
        })
      } else if (maxFileSizeExceeded) {
        void store.dispatch('snackbar/show', {
          message: t('chats.max_file_size', { count: UPLOAD_MAX_FILE_SIZE })
        })
      }

      for (const rawFile of allowedFiles) {
        const file = rawFile.type.startsWith('image/') ? await stripImageMetadata(rawFile) : rawFile

        if (file.size >= UPLOAD_MAX_FILE_SIZE) {
          void store.dispatch('snackbar/show', {
            message: t('chats.max_file_size', { count: UPLOAD_MAX_FILE_SIZE })
          })
          continue
        }

        const dataURL = await readFileAsDataURL(file)
        const arrayBuffer = await readFileAsBuffer(file)
        const { width, height } = file.type.startsWith('image/')
          ? await getImageResolution(file)
          : {}
        const encodedFile = await encodeFile(arrayBuffer, { to: props.partnerId })
        const cid = await computeCID(encodedFile.binary)

        // Cache the attachment
        const blob = new Blob([arrayBuffer], { type: file.type })
        const url = URL.createObjectURL(blob)

        // Cache image URL
        store.commit('attachment/setAttachment', { cid, url })

        const fileData: FileData = {
          cid,
          name: file.name,
          type: file.type,
          content: dataURL,
          encoded: encodedFile,
          isImage: file.type.includes('image/'),
          file: file,
          width,
          height
        }

        if (file.type.startsWith('image/')) {
          // Preview
          const previewFile = await cropImage(file)
          const previewDataURL = await readFileAsDataURL(previewFile)
          const previewArrayBuffer = await readFileAsBuffer(previewFile)
          const { width: previewWidth, height: previewHeight } =
            await getImageResolution(previewFile)
          const previewEncodedFile = await encodeFile(previewArrayBuffer, { to: props.partnerId })
          const previewCid = await computeCID(previewEncodedFile.binary)

          // Cache the attachment
          const previewBlob = new Blob([previewArrayBuffer], { type: previewFile.type })
          const previewUrl = URL.createObjectURL(previewBlob)

          fileData.preview = {
            cid: previewCid,
            file: previewFile,
            encoded: previewEncodedFile,
            content: previewDataURL,
            width: previewWidth!,
            height: previewHeight!
          }

          store.commit('attachment/setAttachment', { cid: previewCid, url: previewUrl })
        }

        emit('file', fileData)
      }

      // Reset the input value to allow selecting the same files again
      input.value = ''
    }

    return {
      classes,
      uploadFile
    }
  }
})
</script>

<style lang="scss" scoped>
.upload-file {
  &__input {
    display: none;
  }
}
</style>
