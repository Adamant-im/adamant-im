<template>
  <v-dialog
    v-model="show"
    width="var(--a-secondary-dialog-width)"
    :class="className"
    @keydown.enter="onEnter"
  >
    <v-card>
      <v-card-title :class="`${className}__card-title`">
        {{ $t('chats.new_chat') }}
      </v-card-title>

      <v-divider class="a-divider" />

      <v-row justify="center" align="center" gap="0" :class="`${className}__body`">
        <v-text-field
          ref="partnerField"
          v-model="recipientAddress"
          class="a-input"
          variant="underlined"
          color="primary"
          :label="$t('chats.recipient')"
          :title="$t('chats.recipient_tooltip')"
          autofocus
          @paste="onPasteURI"
        >
          <template #append-inner>
            <v-menu :offset-overflow="true" :offset-y="false" left eager>
              <template #activator="{ props }">
                <v-icon
                  v-bind="props"
                  :class="`${className}__menu-activator`"
                  :icon="mdiDotsVertical"
                />
              </template>
              <v-list :class="`${className}__menu-list`">
                <v-list-item :class="`${className}__menu-item`" @click="openQrcodeScanner">
                  <v-list-item-title :class="`${className}__menu-item-title`">
                    {{ $t('transfer.decode_from_camera') }}
                  </v-list-item-title>
                </v-list-item>
                <v-list-item :class="`${className}__menu-item`" link>
                  <v-list-item-title :class="`${className}__menu-item-title`">
                    <qrcode-capture @detect="onDetectQrcode" @error="onDetectQrcodeError">
                      <span>{{ $t('transfer.decode_from_image') }}</span>
                    </qrcode-capture>
                  </v-list-item-title>
                </v-list-item>
              </v-list>
            </v-menu>
          </template>
        </v-text-field>

        <v-col cols="12" :class="`${className}__actions`">
          <v-btn :class="[`${className}__btn-start-chat`, 'a-btn-primary']" @click="startChat">
            {{ $t('chats.start_chat') }}
          </v-btn>
        </v-col>

        <v-col cols="12" :class="`${className}__btn-show-qrcode`">
          <a :class="`${className}__link`" @click="openQrcodeRenderer">
            {{ $t('chats.show_my_qr_code') }}
          </a>
        </v-col>
      </v-row>
    </v-card>

  </v-dialog>
</template>

<script>
import { nextTick } from 'vue'

import { Cryptos } from '@/lib/constants'
import { generateURI, parseURIasAIP } from '@/lib/uri'
import validateAddress from '@/lib/validateAddress'
import QrcodeCapture from '@/components/QrcodeCapture.vue'
import partnerName from '@/mixins/partnerName'
import { mdiDotsVertical } from '@mdi/js'
import { logger } from '@/utils/devTools/logger'
import { useModalsStore } from '@/stores/modals'

export default {
  components: {
    QrcodeCapture
  },
  mixins: [partnerName],
  props: {
    partnerId: {
      type: String
    },
    modelValue: {
      type: Boolean,
      required: true
    }
  },
  emits: ['close', 'dismiss', 'update:modelValue'],
  setup() {
    const modalsStore = useModalsStore()

    return {
      mdiDotsVertical,
      modalsStore
    }
  },
  data: () => ({
    recipientAddress: '',
    recipientName: '',
    uriMessage: ''
  }),
  computed: {
    className: () => 'chat-start-dialog',
    show: {
      get() {
        return this.modelValue
      },
      set(value) {
        this.$emit('update:modelValue', value)
      }
    },
    uri() {
      return generateURI(Cryptos.ADM, this.$store.state.address)
    }
  },
  mounted() {
    if (this.partnerId) {
      this.recipientAddress = this.partnerId
    }
  },
  watch: {
    modelValue(newVal) {
      if (!newVal) {
        this.recipientAddress = ''
        this.recipientName = ''
        this.uriMessage = ''
      }
    }
  },
  methods: {
    startChat() {
      this.recipientAddress = this.recipientAddress.trim().toUpperCase()

      if (!this.isValidUserAddress()) {
        this.$store.dispatch('snackbar/show', {
          message: this.$t('chats.incorrect_address')
        })

        return Promise.reject(new Error(this.$t('chats.incorrect_address')))
      }

      this.$emit('close', {
        partnerId: this.recipientAddress,
        messageText: this.uriMessage,
        partnerName: this.recipientName,
        retrieveKey: true
      })
      this.closeDialog()
    },

    async openQrcodeScanner() {
      const uri = await this.modalsStore.open({ component: 'QrcodeScannerDialog' })

      if (uri) this.onScanQrcode(uri)
    },

    openQrcodeRenderer() {
      this.modalsStore.open({
        component: 'QrcodeRendererDialog',
        props: { text: this.uri, logo: true }
      })
    },

    // Clear all values
    closeDialog() {
      this.$emit('update:modelValue', false)
      this.recipientAddress = ''
      this.recipientName = ''
      this.uriMessage = ''
    },

    /**
     * Handle successful address decode from a QR code
     * @param {string} address Address
     */
    onDetectQrcode(address) {
      this.onScanQrcode(address)
    },

    /**
     * Handle failed address decode from a QR code
     * @param {string} error Error instance
     */
    onDetectQrcodeError(error) {
      this.recipientAddress = ''
      this.$store.dispatch('snackbar/show', {
        message: this.$t('transfer.invalid_qr_code')
      })
      logger.log('ChatStartDialog', 'warn', error)
    },

    /**
     * Parse info from an URI on paste text
     * @param {ClipboardEvent} e Event
     */
    onPasteURI(e) {
      const data = e.clipboardData.getData('text')
      nextTick(() => {
        const { address } = parseURIasAIP(data)

        if (validateAddress('ADM', address)) {
          e.preventDefault()
          this.getInfoFromURI(data)
        } else {
          this.showError(this.$t('transfer.error_incorrect_address', { crypto: 'ADM' }))
        }
      })
    },

    /**
     * Parse info from an URI on QR code scan
     * @param {string} uri URI
     */
    onScanQrcode(uri) {
      this.getInfoFromURI(uri)
    },

    /**
     * Get info from an URI
     * @param {string} uri URI
     */
    getInfoFromURI(uri) {
      const partner = parseURIasAIP(uri)

      this.recipientAddress = ''
      if (validateAddress(Cryptos.ADM, partner.address)) {
        this.recipientAddress = partner.address
        if (!this.getPartnerName(this.recipientAddress)) {
          this.recipientName = partner.params.label
        }
        if (partner.params.message) {
          this.uriMessage = partner.params.message
        }
        this.startChat()
      } else {
        this.showError(this.$t('chats.incorrect_address', { crypto: Cryptos.ADM }))
      }
    },
    showError(message) {
      this.$store.dispatch('snackbar/show', { message })
    },
    isValidUserAddress() {
      return validateAddress(Cryptos.ADM, this.recipientAddress)
    },
    onEnter() {
      this.startChat()
    }
  }
}
</script>

<style lang="scss" scoped>
@use '@/assets/styles/components/_input-action-menu.scss' as inputActionMenu;
@use '@/assets/styles/settings/_colors.scss';
@use '@/assets/styles/components/_secondary-dialog.scss' as secondaryDialog;
.chat-start-dialog {
  @include secondaryDialog.a-secondary-dialog-card-frame();
  @include inputActionMenu.a-input-action-menu();

  &__card-title {
    @include secondaryDialog.a-secondary-dialog-title();
  }

  &__link {
    @include secondaryDialog.a-secondary-dialog-link-action();
  }

  &__actions {
    text-align: center;
  }

  &__btn-start-chat {
    margin-top: var(--a-secondary-dialog-action-margin-top);
  }

  &__btn-show-qrcode {
    margin-top: var(--a-secondary-dialog-link-margin-top);
    margin-bottom: var(--a-secondary-dialog-link-margin-bottom);
    text-align: center;
  }
}
</style>
