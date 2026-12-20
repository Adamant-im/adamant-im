import { MutationTree, GetterTree, ActionTree } from 'vuex'
import { RootState } from '@/store/types'
import { AttachmentsState } from '@/store/modules/attachment/types'
import { AttachmentApi } from '@/lib/attachment-api'
import { logger } from '@/utils/devTools/logger'

const createSafeDict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>

const hasOwn = <T>(record: Record<string, T>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key)

const state = (): AttachmentsState => ({
  attachments: createSafeDict<string>(),
  uploadProgress: createSafeDict<number>()
})

const mutations: MutationTree<AttachmentsState> = {
  setAttachment(state, { cid, url }) {
    const next = Object.assign(createSafeDict<string>(), state.attachments)
    next[cid] = url
    state.attachments = next
  },

  setUploadProgress(state, { cid, progress }: { cid: string; progress: number }) {
    state.uploadProgress[cid] = progress
  },

  resetUploadProgress(state, { cid }: { cid: string }) {
    delete state.uploadProgress[cid]
  },

  reset(state) {
    state.attachments = createSafeDict<string>()
    state.uploadProgress = createSafeDict<number>()
  }
}

const getters: GetterTree<AttachmentsState, RootState> = {
  getImageUrl: (state) => (cid: string) => {
    return hasOwn(state.attachments, cid) ? state.attachments[cid] : undefined
  },
  getUploadProgress: (state) => (cid: string) => {
    return hasOwn(state.uploadProgress, cid) ? state.uploadProgress[cid] : 100
  },
  isUploadInProgress(state) {
    for (const progress of Object.values(state.uploadProgress)) {
      if (progress < 100) return true
    }

    return false
  }
}

let attachmentApi: AttachmentApi | null = null
const actions: ActionTree<AttachmentsState, RootState> = {
  afterLogin: {
    root: true,
    handler(context, passphrase) {
      attachmentApi?.destroy()
      attachmentApi = new AttachmentApi(passphrase)
    }
  },
  getAttachment(
    _context,
    {
      cid,
      publicKey,
      nonce,
      size
    }: { cid: string; publicKey: string; nonce: string; size?: number }
  ) {
    return attachmentApi?.getFile(cid, nonce, publicKey, size)
  },
  async getAttachmentUrl(
    { state, commit },
    {
      cid,
      publicKey,
      nonce,
      size
    }: { cid: string; publicKey: string; nonce: string; size?: number }
  ) {
    if (hasOwn(state.attachments, cid)) {
      return state.attachments[cid]
    } else {
      try {
        const fileData = await attachmentApi?.getFile(cid, nonce, publicKey, size)
        if (!fileData) {
          throw new Error('Failed to fetch image')
        }

        const blob = new Blob([fileData], { type: 'application/octet-stream' })
        const url = URL.createObjectURL(blob)
        commit('setAttachment', { cid, url })
        return url
      } catch (error) {
        logger.log('attachment-store', 'warn', 'Error fetching image:', error)
        throw error
      }
    }
  },
  async uploadAttachment(state, { file, publicKey }: { file: Uint8Array; publicKey: string }) {
    return attachmentApi?.uploadFile(file, publicKey)
  },
  reset: {
    root: true,
    handler({ state, commit }) {
      attachmentApi?.destroy()
      attachmentApi = null
      for (const fileUrl of Object.values(state.attachments)) {
        URL.revokeObjectURL(fileUrl)
      }
      commit('reset')
    }
  }
}

export default {
  state,
  mutations,
  getters,
  actions,
  namespaced: true
}
