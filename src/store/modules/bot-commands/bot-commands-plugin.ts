import type { Store } from 'vuex'
import type { RootState } from '@/store/types'

export const LEGACY_BOT_COMMANDS_STORAGE_KEY = 'botCommands'

export function clearLegacyBotCommandsStorage(storage?: Storage | null) {
  try {
    const targetStorage =
      storage !== undefined ? storage : typeof window !== 'undefined' ? window.sessionStorage : null
    targetStorage?.removeItem(LEGACY_BOT_COMMANDS_STORAGE_KEY)
  } catch {
    // Ignore storage access errors in restricted environments
  }
}

/**
 * Bot command history is kept strictly in memory and reconstructed from decrypted chat history.
 * Never persist command arguments or partner IDs in plaintext sessionStorage, and clear any
 * legacy `sessionStorage['botCommands']` left behind by older versions.
 */
export default function botCommandsPlugin(store: Store<RootState>) {
  clearLegacyBotCommandsStorage()

  store.subscribe((mutation) => {
    if (mutation.type === 'reset' || mutation.type === 'botCommands/reset') {
      clearLegacyBotCommandsStorage()
    }
  })
}
