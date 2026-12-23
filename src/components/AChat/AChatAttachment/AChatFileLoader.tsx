import { computed, defineComponent, PropType, unref, watch } from 'vue'
import { useStore } from 'vuex'
import { useQuery } from '@tanstack/vue-query'

import { useAttachmentPublicKey } from '@/components/AChat/hooks/useAttachmentPublicKey'
import { getSessionId } from '@/lib/accountSession'
import { FileAsset } from '@/lib/adamant-api/asset'
import { NormalizedChatMessageTransaction } from '@/lib/chat/helpers'
import { LocalFile, isLocalFile } from '@/lib/files'
import type { NodeStatusResult } from '@/lib/nodes/abstract.node'

/** Bound inline auto-fetched previews when declared `size` is omitted or preview blob is loaded */
const INLINE_PREVIEW_MAX_SIZE = 10 * 1024 * 1024

export const AChatFileLoader = defineComponent(
  (props, { slots }) => {
    const store = useStore()
    const publicKey = useAttachmentPublicKey(() => props.transaction)

    const width = computed(() => {
      if (isLocalFile(props.file)) {
        return props.file.file.width
      } else {
        return props.file.resolution?.[0]
      }
    })

    const height = computed(() => {
      if (isLocalFile(props.file)) {
        return props.file.file.height
      } else {
        return props.file.resolution?.[1]
      }
    })

    const targetAsset = computed(() => {
      if (isLocalFile(props.file)) return null

      const file = props.file as FileAsset
      if (file.preview?.id && file.preview?.nonce) {
        return {
          cid: file.preview.id,
          nonce: file.preview.nonce,
          size: INLINE_PREVIEW_MAX_SIZE
        }
      }

      const inlineSize =
        typeof file.size === 'number' && Number.isFinite(file.size) && file.size > 0
          ? Math.min(file.size, INLINE_PREVIEW_MAX_SIZE)
          : INLINE_PREVIEW_MAX_SIZE

      return {
        cid: file.id,
        nonce: file.nonce,
        size: inlineSize
      }
    })

    const { data, isLoading, error, refetch } = useQuery({
      // The query cache outlives a logout, while the URLs in it are revoked. The key and the nonce
      // are listed because the same CID in another message may decrypt differently.
      queryKey: [
        'file',
        getSessionId(),
        publicKey,
        computed(() => targetAsset.value?.nonce),
        computed(() => targetAsset.value?.cid)
      ],
      queryFn: async () => {
        const asset = targetAsset.value
        if (!asset) return undefined

        const fileUrl = await store.dispatch('attachment/getAttachmentUrl', {
          cid: asset.cid,
          publicKey: publicKey.value,
          nonce: asset.nonce,
          size: asset.size
        })

        return fileUrl
      },
      enabled: computed(() => !isLocalFile(props.file)),
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnMount: true
    })

    // A preview that failed without a connection would stay broken until the chat is opened again
    const areIpfsNodesOnline = computed(() =>
      store.getters['nodes/ipfs'].some((node: NodeStatusResult) => node.status === 'online')
    )
    watch(areIpfsNodesOnline, (isOnline) => {
      if (isOnline && error.value && !isLocalFile(props.file)) void refetch()
    })

    const fileUrl = computed(() => {
      if (isLocalFile(props.file)) {
        const { cid, encoded } = props.file.file

        return store.getters['attachment/getImageUrl']({
          cid,
          publicKey: publicKey.value,
          nonce: encoded.nonce
        })
      }

      return data.value
    })

    const uploadProgress = computed(() => {
      if (isLocalFile(props.file)) {
        return store.getters['attachment/getUploadProgress'](props.file.file.cid)
      }

      return 100
    })

    return () => (
      <>
        {slots.default?.({
          isLoading: unref(isLoading),
          uploadProgress: unref(uploadProgress),
          fileUrl: unref(fileUrl),
          error: unref(error),
          width: unref(width),
          height: unref(height)
        })}
      </>
    )
  },
  {
    props: {
      file: {
        type: Object as PropType<FileAsset | LocalFile>,
        required: true
      },
      partnerId: {
        type: String,
        required: true
      },
      transaction: {
        type: Object as PropType<NormalizedChatMessageTransaction>,
        required: true
      }
    }
  }
)
