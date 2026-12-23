<template>
  <v-form :class="className" @submit.prevent="revealKeys">
    <div v-if="keys.length" :class="`${className}__keys`">
      <div v-for="key in keys" :key="key.crypto" :class="`${className}__key-field`">
        <v-text-field
          v-model="key.key"
          :readonly="true"
          autocomplete="off"
          spellcheck="false"
          class="a-input"
          :type="revealedKeys[key.crypto] ? 'text' : 'password'"
          variant="underlined"
          color="primary"
        >
          <template #label>
            <span :class="`${className}__field-label`">
              {{ key.cryptoName }}
            </span>
          </template>
          <template #append-inner>
            <v-btn
              :class="`${className}__field-action`"
              @click="toggleKeyVisibility(key.crypto)"
              icon
              type="button"
              :ripple="false"
              :size="AUTH_FORM_TOGGLE_BUTTON_SIZE"
              variant="plain"
            >
              <v-icon
                :icon="revealedKeys[key.crypto] ? mdiEye : mdiEyeOff"
                :size="AUTH_FORM_TOGGLE_ICON_SIZE"
              />
            </v-btn>
            <v-btn
              icon
              type="button"
              ripple
              :size="AUTH_FORM_TOGGLE_BUTTON_SIZE"
              :class="`${className}__btn-copy`"
              @click="copyKey(key.key)"
            >
              <v-icon
                :class="`${className}__icon`"
                :icon="mdiContentCopy"
                :size="AUTH_FORM_COPY_ICON_SIZE"
              />
            </v-btn>
          </template>
        </v-text-field>
      </div>

      <div :class="`${className}__shared-key-warning`">
        {{ t('options.export_keys.shared_key_warning') }}
      </div>

      <div :class="`${className}__copy-all-row`">
        <v-btn
          :class="`${className}__copy_all_button`"
          variant="text"
          size="small"
          type="button"
          @click="copyAll"
        >
          {{ t('options.export_keys.copy_all') }}
        </v-btn>
      </div>
    </div>

    <div :class="`${className}__disclaimer`">
      {{ t('options.export_keys.disclaimer') }}
    </div>

    <v-text-field
      v-model.trim="passphrase"
      autocomplete="off"
      spellcheck="false"
      class="a-input"
      variant="underlined"
      color="primary"
      :type="showPassphrase ? 'text' : 'password'"
    >
      <template #label>
        <span :class="`${className}__field-label`">
          {{ t('options.export_keys.passphrase') }}
        </span>
      </template>
      <template #append-inner>
        <v-btn
          :class="`${className}__field-action`"
          @click="togglePassphraseVisibility"
          icon
          type="button"
          :ripple="false"
          :size="AUTH_FORM_TOGGLE_BUTTON_SIZE"
          variant="plain"
        >
          <v-icon :icon="showPassphrase ? mdiEye : mdiEyeOff" :size="AUTH_FORM_TOGGLE_ICON_SIZE" />
        </v-btn>

        <v-menu :offset-overflow="true" :offset-y="false" left eager>
          <template #activator="{ props }">
            <v-btn
              v-bind="props"
              :class="[`${className}__field-action`, `${className}__menu-activator`]"
              icon
              type="button"
              variant="plain"
              :size="AUTH_FORM_TOGGLE_BUTTON_SIZE"
              :ripple="false"
            >
              <v-icon :icon="mdiDotsVertical" :size="AUTH_FORM_MENU_ICON_SIZE" />
            </v-btn>
          </template>
          <v-list :class="`${className}__menu-list`">
            <v-list-item :class="`${className}__menu-item`" @click="showQrcodeScanner = true">
              <v-list-item-title :class="`${className}__menu-item-title`">
                {{ t('transfer.decode_from_camera') }}
              </v-list-item-title>
            </v-list-item>
            <v-list-item :class="`${className}__menu-item`" link>
              <v-list-item-title :class="`${className}__menu-item-title`">
                <qrcode-capture @detect="onDetectQrcode" @error="onDetectQrcodeError">
                  <span>{{ t('transfer.decode_from_image') }}</span>
                </qrcode-capture>
              </v-list-item-title>
            </v-list-item>
          </v-list>
        </v-menu>
      </template>
    </v-text-field>

    <div :class="`${className}__actions`">
      <v-btn :class="`${className}__export_keys_button`" class="a-btn-primary" type="submit">
        {{ t('options.export_keys.button') }}
      </v-btn>
    </div>

    <qrcode-scanner-dialog
      v-if="showQrcodeScanner"
      v-model="showQrcodeScanner"
      @scan="onScanQrcode"
    />
  </v-form>
</template>
<script>
import { validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import copyToClipboard from 'copy-to-clipboard'
import { getAccountFromPassphrase as getEthAccount } from '@/lib/eth-utils'
import { getAccount as getBtcAccount } from '@/lib/bitcoin/btc-base-api'
import { Cryptos, CryptosInfo } from '@/lib/constants'
import { normalizePassphrase } from '@/lib/passphrase'
import QrcodeCapture from '@/components/QrcodeCapture.vue'
import QrcodeScannerDialog from '@/components/QrcodeScannerDialog.vue'
import { onBeforeUnmount, ref, defineComponent } from 'vue'
import { useStore } from 'vuex'
import { useI18n } from 'vue-i18n'
import { mdiContentCopy, mdiDotsVertical, mdiEye, mdiEyeOff } from '@mdi/js'
import { logger } from '@/utils/devTools/logger'
import {
  AUTH_FORM_COPY_ICON_SIZE,
  AUTH_FORM_MENU_ICON_SIZE,
  AUTH_FORM_TOGGLE_BUTTON_SIZE,
  AUTH_FORM_TOGGLE_ICON_SIZE
} from '@/components/Login/helpers/uiMetrics'

function getBtcKey(crypto, passphrase, asWif) {
  const keyPair = getBtcAccount(crypto, passphrase).keyPair
  try {
    const key = asWif ? keyPair.toWIF() : keyPair.privateKey.toString('hex')

    return {
      crypto: crypto,
      cryptoName: CryptosInfo[crypto].name,
      key
    }
  } finally {
    if (keyPair?.privateKey instanceof Uint8Array) {
      try {
        keyPair.privateKey.fill(0)
      } catch {
        // ignore non-writable buffers
      }
    }
  }
}

export default defineComponent({
  components: {
    QrcodeCapture,
    QrcodeScannerDialog
  },

  setup() {
    const passphrase = ref('')
    const showQrcodeScanner = ref(false)
    const store = useStore()
    const { t } = useI18n()
    const keys = ref([])
    const revealedKeys = ref({})
    const className = 'export-keys-form'
    let revealTimer = null

    const onDetectQrcode = (passphrase) => {
      onScanQrcode(passphrase)
    }
    const onDetectQrcodeError = (error) => {
      passphrase.value = ''
      store.dispatch('snackbar/show', {
        message: t('transfer.invalid_qr_code')
      })
      logger.log('ExportKeysForm', 'warn', error)
    }
    const onScanQrcode = (pass) => {
      passphrase.value = pass
      revealKeys()
    }
    const revealKeys = () => {
      keys.value = []
      revealedKeys.value = {}
      passphrase.value = normalizePassphrase(passphrase.value)

      if (!validateMnemonic(passphrase.value, wordlist)) {
        store.dispatch('snackbar/show', {
          message: t('login.invalid_passphrase')
        })
        return
      }

      // Keys generation will block the UI thread for a couple of seconds, so we'll use setTimeout
      // to let the UI changes happen first
      clearTimeout(revealTimer)
      const currentPassphrase = passphrase.value
      revealTimer = setTimeout(() => {
        revealTimer = null
        if (!currentPassphrase || passphrase.value !== currentPassphrase) return

        const eth = {
          crypto: Cryptos.ETH,
          cryptoName: t('options.export_keys.eth'),
          key: (
            getEthAccount(currentPassphrase, undefined, { cacheSeed: false }).privateKey || ''
          ).substr(2)
        }

        const bitcoin = getBtcKey(Cryptos.BTC, currentPassphrase, true)
        const dash = getBtcKey(Cryptos.DASH, currentPassphrase, true)
        const doge = getBtcKey(Cryptos.DOGE, currentPassphrase, true)

        keys.value = [bitcoin, eth, doge, dash]
      }, 0)
    }
    const copyKey = (key) => {
      copyToClipboard(key)
      store.dispatch('snackbar/show', {
        message: t('home.copied'),
        timeout: 2000
      })
    }
    const copyAll = () => {
      const allKeys = keys.value.map((k) => `${k.cryptoName}\r\n${k.key}`).join('\r\n\r\n')
      copyKey(allKeys)
    }

    const showPassphrase = ref(false)
    const togglePassphraseVisibility = () => {
      showPassphrase.value = !showPassphrase.value
    }
    const toggleKeyVisibility = (crypto) => {
      revealedKeys.value = {
        ...revealedKeys.value,
        [crypto]: !revealedKeys.value[crypto]
      }
    }

    onBeforeUnmount(() => {
      clearTimeout(revealTimer)
      revealTimer = null
      passphrase.value = ''
      keys.value = []
      revealedKeys.value = {}
      showPassphrase.value = false
    })

    return {
      passphrase,
      showQrcodeScanner,
      keys,
      revealedKeys,
      className,
      t,
      mdiContentCopy,
      mdiDotsVertical,
      mdiEye,
      mdiEyeOff,
      AUTH_FORM_COPY_ICON_SIZE,
      AUTH_FORM_MENU_ICON_SIZE,
      AUTH_FORM_TOGGLE_BUTTON_SIZE,
      AUTH_FORM_TOGGLE_ICON_SIZE,
      onDetectQrcode,
      onDetectQrcodeError,
      onScanQrcode,
      revealKeys,
      copyKey,
      copyAll,
      showPassphrase,
      togglePassphraseVisibility,
      toggleKeyVisibility
    }
  }
})
</script>
<style lang="scss" scoped>
@use '@/assets/styles/components/_form-action-layout.scss' as formActionLayout;
@use '@/assets/styles/components/_input-action-menu.scss' as inputActionMenu;
@use '@/assets/styles/components/_link-action-button.scss' as linkActionButton;
@use '@/assets/styles/components/_text-content.scss' as textContent;
@use '@/assets/styles/themes/adamant/_mixins.scss' as mixins;

.export-keys-form {
  --a-export-keys-section-spacing: var(--a-space-6);
  --a-export-keys-key-field-gap: var(--a-space-4);
  --a-export-keys-copy-all-margin-bottom: var(--a-space-3);
  --a-export-keys-button-margin-top: var(--a-space-4);
  --a-export-keys-button-margin-bottom: var(--a-space-6);
  --a-export-keys-field-label-font-weight: var(--a-font-weight-medium);

  @include inputActionMenu.a-input-action-menu();

  width: 100%;
  box-sizing: border-box;

  &__keys {
    margin-top: var(--a-export-keys-section-spacing);
    margin-bottom: var(--a-export-keys-section-spacing);
    display: grid;
    gap: var(--a-export-keys-key-field-gap);
  }
  &__copy-all-row {
    display: flex;
    justify-content: flex-end;
  }
  &__disclaimer {
    @include textContent.a-content-explanatory-copy();
    margin-top: var(--a-export-keys-section-spacing);
    margin-bottom: var(--a-export-keys-section-spacing);
  }
  &__shared-key-warning {
    @include textContent.a-content-explanatory-copy();
  }
  &__btn-copy {
    margin: 0;
  }
  &__field-action {
    margin: 0;
  }
  &__field-label {
    font-weight: var(--a-export-keys-field-label-font-weight);
  }
  &__export_keys_button {
    margin-top: var(--a-export-keys-button-margin-top);
    margin-bottom: var(--a-export-keys-button-margin-bottom);
  }

  &__actions {
    @include formActionLayout.a-form-actions-center();
  }
  &__copy_all_button {
    @include linkActionButton.a-link-action-button();
    padding-inline-end: 0;
    margin-inline-end: 0;
    margin-bottom: var(--a-export-keys-copy-all-margin-bottom);
  }
}

.v-theme--light {
  .export-keys-form {
    &__copy_all_button {
      @include linkActionButton.a-link-action-button-light();
    }
  }
}

.v-theme--dark {
  .export-keys-form {
    &__copy_all_button {
      @include linkActionButton.a-link-action-button-dark();
    }
  }
}
</style>
