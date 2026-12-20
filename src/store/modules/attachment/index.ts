import { MutationTree, GetterTree, ActionTree } from 'vuex'
import { RootState } from '@/store/types'
import { AttachmentsState } from '@/store/modules/attachment/types'
import { createSessionGuard } from '@/lib/accountSession'
import { AttachmentApi } from '@/lib/attachment-api'
import { logger } from '@/utils/devTools/logger'
import { AttachmentReference, getAttachmentKey } from './getAttachmentKey'

const createSafeDict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>

const hasOwn = <T>(record: Record<string, T>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key)

const state = (): AttachmentsState => ({
  attachments: createSafeDict<string>(),
  uploadProgress: createSafeDict<number>()
})

const mutations: MutationTree<AttachmentsState> = {
  setAttachment(state, { url, ...reference }: AttachmentReference & { url: string }) {
    const next = Object.assign(createSafeDict<string>(), state.attachments)
    next[getAttachmentKey(reference)] = url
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
  getImageUrl: (state) => (reference: AttachmentReference) => {
    const key = getAttachmentKey(reference)

    return hasOwn(state.attachments, key) ? state.attachments[key] : undefined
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
    { cid, publicKey, nonce, size }: AttachmentReference & { size?: number }
  ) {
    return attachmentApi?.getFile(cid, nonce, publicKey, size)
  },
  async getAttachmentUrl(
    { getters, commit },
    { size, ...reference }: AttachmentReference & { size?: number }
  ) {
    const cachedUrl = getters.getImageUrl(reference)
    if (cachedUrl) return cachedUrl

    const session = createSessionGuard()

    try {
      const { cid, nonce, publicKey } = reference
      const fileData = await attachmentApi?.getFile(cid, nonce, publicKey, size)
      // The file must not get into the cache of the next account
      session.assertActive()
      if (!fileData) {
        throw new Error('Failed to fetch image')
      }

      // The same file may have been requested twice, e.g. by the chat and by the image viewer
      const existingUrl = getters.getImageUrl(reference)
      if (existingUrl) return existingUrl

      const blob = new Blob([fileData], { type: 'application/octet-stream' })
      const url = URL.createObjectURL(blob)
      commit('setAttachment', { ...reference, url })

      return url
    } catch (error) {
      logger.log('attachment-store', 'warn', 'Error fetching image:', error)
      throw error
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
