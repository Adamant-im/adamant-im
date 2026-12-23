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
  detectImageMimeType,
  readFileAsBuffer,
  stripImageMetadata,
  type FileData
} from '@/lib/files'
import { UPLOAD_MAX_FILE_COUNT, UPLOAD_MAX_FILE_SIZE } from '@/lib/constants'
import { useAttachments } from '@/stores/attachments'

import { createSessionGuard, type SessionGuard } from '@/lib/accountSession'
import { encodeFile, getPublicKey } from '@/lib/adamant-api'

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

    /**
     * Removes metadata from an image. If it cannot be removed, lets the user decide.
     * @returns `null` if the user chose not to send the file
     */
    const removeMetadata = async (file: File): Promise<File | null> => {
      if (!(await detectImageMimeType(file))) return file

      try {
        return await stripImageMetadata(file)
      } catch (error) {
        logger.log('UploadFile', 'warn', 'Failed to remove image metadata:', error)

        return window.confirm(t('chats.image_metadata_warning', { name: file.name })) ? file : null
      }
    }

    /** Encrypts a file and adds it to the message */
    const prepareFile = async (rawFile: File, session: SessionGuard) => {
      const file = await removeMetadata(rawFile)
      if (!file) return

      if (file.size >= UPLOAD_MAX_FILE_SIZE) {
        void store.dispatch('snackbar/show', {
          message: t('chats.max_file_size', { count: UPLOAD_MAX_FILE_SIZE })
        })
        return
      }

      const arrayBuffer = await readFileAsBuffer(file)
      const { width, height } = file.type.startsWith('image/') ? await getImageResolution(file) : {}
      // An image the browser cannot show, such as HEIC in Chrome, is sent as a regular file
      const isImage = Boolean(width && height)
      const encodedFile = await encodeFile(arrayBuffer, { to: props.partnerId })
      const cid = await computeCID(encodedFile.binary)
      const publicKey = await getPublicKey(props.partnerId)
      if (!session.isActive()) return

      // Cache the attachment
      const blob = new Blob([arrayBuffer], { type: file.type })
      const url = URL.createObjectURL(blob)

      // Cache image URL
      store.commit('attachment/setAttachment', {
        cid,
        publicKey,
        nonce: encodedFile.nonce,
        url
      })

      const fileData: FileData = {
        cid,
        name: file.name,
        type: file.type,
        content: url,
        encoded: encodedFile,
        isImage,
        file: file,
        width,
        height
      }

      if (isImage) {
        // Preview: skip cleanly when canvas pixel export is unavailable or randomized (e.g. Tor Browser / RFP)
        try {
          const previewFile = await cropImage(file)
          const previewArrayBuffer = await readFileAsBuffer(previewFile)
          const { width: previewWidth, height: previewHeight } =
            await getImageResolution(previewFile)
          const previewEncodedFile = await encodeFile(previewArrayBuffer, { to: props.partnerId })
          const previewCid = await computeCID(previewEncodedFile.binary)
          if (!session.isActive()) return

          // Cache the attachment
          const previewBlob = new Blob([previewArrayBuffer], { type: previewFile.type })
          const previewUrl = URL.createObjectURL(previewBlob)

          fileData.preview = {
            cid: previewCid,
            file: previewFile,
            encoded: previewEncodedFile,
            content: previewUrl,
            width: previewWidth!,
            height: previewHeight!
          }

          store.commit('attachment/setAttachment', {
            cid: previewCid,
            publicKey,
            nonce: previewEncodedFile.nonce,
            url: previewUrl
          })
        } catch {
          // Fall back to sending the stripped image without a canvas-generated preview
        }
      }

      emit('file', fileData)
    }

    /** One file that cannot be read must not stop the others */
    const attachFile = async (rawFile: File, session: SessionGuard) => {
      try {
        await prepareFile(rawFile, session)
      } catch (error) {
        if (!session.isActive()) return

        logger.log('UploadFile', 'warn', 'Failed to attach a file:', error)
        void store.dispatch('snackbar/show', {
          message: `${t('chats.file_loading_error')}: ${rawFile.name}`
        })
      }
    }

    const uploadFile = async (event: Event) => {
      const input = event.target as HTMLInputElement
      const selectedFiles = input.files

      if (!selectedFiles) {
        logger.log('UploadFile', 'warn', 'No files selected')
        return
      }

      const session = createSessionGuard()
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

      try {
        for (const rawFile of allowedFiles) {
          await attachFile(rawFile, session)
          if (!session.isActive()) return
        }
      } finally {
        // Reset the input value to allow selecting the same files again
        input.value = ''
      }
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
