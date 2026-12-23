<template>
  <div :class="className">
    <warning-on-partner-address-dialog
      v-model="showWarningOnPartnerAddressDialog"
      :info="warningOnPartnerInfo"
    />

    <chat-dialog
      :model-value="noAddressReason !== null"
      :title="noAddressTitle"
      :text="noAddressText"
      @update:model-value="closeNoAddressDialog"
    />

    <v-form ref="form" v-model="validForm" @submit.prevent="confirm">
      <div v-if="addressReadonly" class="fake-input">
        <div class="fake-input__label">
          {{ $t('transfer.crypto') }}
        </div>
        <div class="fake-input__box">
          <span class="fake-input__value">{{ currency }}</span>
        </div>
      </div>
      <v-select
        v-else
        v-model="currency"
        class="a-input"
        variant="underlined"
        :items="cryptoList"
        :menu-icon="mdiMenuDown"
      />

      <div v-if="addressReadonly" class="fake-input">
        <div class="fake-input__label">
          {{ readonlyRecipientLabel }}
        </div>
        <div class="fake-input__box">
          <span class="fake-input__value" dir="ltr">{{
            isAddressLoading ? HOURGLASS : cryptoAddress
          }}</span>
        </div>
      </div>
      <v-text-field
        v-else
        v-model.trim="cryptoAddress"
        dir="ltr"
        class="a-input"
        type="text"
        variant="underlined"
        color="primary"
        @paste="onPasteURIAddress"
      >
        <template #label>
          <span :class="`${className}__field-label`">
            {{ $t('transfer.to_address_label') }}
          </span>
        </template>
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
              <v-list-item :class="`${className}__menu-item`" @click="showQrcodeScanner = true">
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

      <v-text-field
        v-model="amountString"
        dir="ltr"
        class="a-input"
        :class="`${className}__amount-input`"
        variant="underlined"
        :max="maxToTransfer"
        :min="minToTransfer"
        :step="minToTransfer"
        type="number"
        color="primary"
      >
        <template #label>
          <span :class="`${className}__field-label`">{{ $t('transfer.amount_label') }}</span>
          <span class="max-amount-label">
            &nbsp;<i18n-t keypath="transfer.max_amount_label" tag="span">
              <template #amount>
                <bdi dir="ltr">{{ maxToTransferFixed }} {{ currency }}</bdi>
              </template>
            </i18n-t>
          </span>
        </template>
        <template #append-inner>
          <v-menu :offset-overflow="true" :offset-y="false" left>
            <template #activator="{ props }">
              <v-icon
                v-bind="props"
                :class="`${className}__menu-activator`"
                :icon="mdiDotsVertical"
              />
            </template>
            <v-list :class="`${className}__menu-list`">
              <v-list-item
                v-for="item in amountMenuItems"
                :key="item.title"
                :class="`${className}__menu-item`"
                @click="divideAmount(item.divider)"
              >
                <v-list-item-title :class="`${className}__menu-item-title`">
                  {{ $t(item.title) }}
                </v-list-item-title>
              </v-list-item>
            </v-list>
          </v-menu>
        </template>
      </v-text-field>
      <div class="fake-input">
        <div class="fake-input__label">
          {{ transferFeeLabel }}
        </div>
        <div class="fake-input__box">
          <span class="fake-input__value">
            <bdi dir="ltr">{{ transferFeeFixed }} {{ transferFeeCurrency }}</bdi>
          </span>
          <span class="fake-input__value fake-input__value--rate">
            <bdi dir="ltr">~{{ transferFeeRate }}</bdi>
          </span>
        </div>
      </div>
      <div v-if="!hideFinalAmount" class="fake-input">
        <div class="fake-input__label">
          {{ $t('transfer.final_amount_label') }}
        </div>
        <div class="fake-input__box">
          <span class="fake-input__value">
            <bdi dir="ltr">{{ finalAmountFixed }} {{ currency }}</bdi>
          </span>
          <span class="fake-input__value fake-input__value--rate">
            <bdi dir="ltr">~{{ finalAmountRate }}</bdi>
          </span>
        </div>
      </div>
      <v-text-field
        v-if="addressReadonly"
        v-model="comment"
        :label="$t('transfer.comments_label')"
        class="a-input"
        counter
        variant="underlined"
        maxlength="100"
        @paste="onPasteURIComment"
        color="primary"
      />

      <v-checkbox
        v-if="allowIncreaseFee"
        v-model="increaseFee"
        :label="$t('transfer.increase_fee')"
        color="grey darken-1"
      />
      <v-checkbox v-if="debug" v-model="dryRun" label="Dry run" color="grey darken-1" />

      <div :class="`${className}__actions`">
        <v-btn
          :class="`${className}__button`"
          class="a-btn-primary"
          :disabled="disabledButton || isAddressLoading"
          @click="confirm"
        >
          {{ $t('transfer.send_button') }}
        </v-btn>
      </div>
    </v-form>

    <v-dialog
      v-model="dialog"
      width="var(--a-secondary-dialog-width)"
      class="send-funds-confirm-dialog"
    >
      <v-card>
        <v-card-title class="send-funds-confirm-dialog__dialog-title">
          {{ $t('transfer.confirm_title') }}
        </v-card-title>

        <v-divider class="a-divider" />

        <v-card-text class="send-funds-confirm-dialog__dialog-body">
          <safe-html
            class="send-funds-confirm-dialog__message"
            :html="confirmMessage"
            profile="ui"
          />
        </v-card-text>

        <v-card-actions class="send-funds-confirm-dialog__dialog-actions">
          <v-spacer />

          <v-btn class="a-btn-regular" variant="text" @click="dialog = false">
            {{ $t('transfer.confirm_cancel') }}
          </v-btn>

          <v-btn class="a-btn-regular" variant="text" :disabled="disabledButton" @click="submit">
            <v-progress-circular
              v-show="showSpinner"
              indeterminate
              color="primary"
              :size="COMMON_INLINE_SPINNER_SIZE"
              class="send-funds-confirm-dialog__spinner"
            />
            {{ $t('transfer.confirm_approve') }}
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <qrcode-scanner-dialog
      v-if="showQrcodeScanner"
      v-model="showQrcodeScanner"
      @scan="onScanQrcode"
    />
  </div>
</template>

<script>
import { createSessionGuard } from '@/lib/accountSession'
import { adm } from '@/lib/nodes'
import {
  AllNodesDisabledError,
  AllNodesOfflineError,
  NoInternetConnectionError
} from '@/lib/nodes/utils/errors'
import { PendingTransactionError } from '@/lib/pending-transactions'
import { computed, markRaw, nextTick } from 'vue'

import ChatDialog from '@/components/Chat/ChatDialog.vue'
import QrcodeCapture from '@/components/QrcodeCapture.vue'
import QrcodeScannerDialog from '@/components/QrcodeScannerDialog.vue'
import { BigNumber } from 'bignumber.js'
import { logger } from '@/utils/devTools/logger'

import {
  Cryptos,
  TransactionStatus as TS,
  isErc20,
  isFeeEstimate,
  isEthBased,
  isSelfTxAllowed,
  getMinAmount,
  CryptosInfo,
  MessageType,
  Fees,
  Symbols
} from '@/lib/constants'

import { parseURI } from '@/lib/uri'
import adamant from '@/lib/adamant'
import { sendMessage } from '@/lib/adamant-api'
import { replyMessageAsset } from '@/lib/adamant-api/asset'

import validateAddress from '@/lib/validateAddress'
import { formatNumber, isNumeric, trimTrailingZeros } from '@/lib/numericHelpers'
import partnerName from '@/mixins/partnerName'

import WarningOnPartnerAddressDialog from '@/components/WarningOnPartnerAddressDialog.vue'
import SafeHtml from '@/components/common/SafeHtml'
import { escapeHtml } from '@/lib/markdown'
import { isStringEqualCI } from '@/lib/textHelpers'
import { formatSendTxError } from '@/lib/txVerify'
import { AllCryptos } from '@/lib/constants/cryptos'
import { COMMON_INLINE_SPINNER_SIZE } from '@/components/common/helpers/uiMetrics'

import { mdiDotsVertical, mdiMenuDown } from '@mdi/js'
import { useStore } from 'vuex'

/**
 * @returns {string | boolean}
 */
function validateForm() {
  const errorMessage = Object.entries(this.validationRules)
    .flatMap(([property, validators]) => {
      const propertyValue = this[property]

      return validators
        .map((validator) => validator.call(this, propertyValue))
        .filter((v) => v !== true) // returns only errors
    })
    .slice(0, 1) // get first error
    .join() // array to string

  return errorMessage || true
}

export default {
  components: {
    ChatDialog,
    QrcodeCapture,
    QrcodeScannerDialog,
    WarningOnPartnerAddressDialog,
    SafeHtml
  },
  mixins: [partnerName],
  props: {
    cryptoCurrency: {
      type: String,
      default: 'ADM',
      validator: (value) => value in AllCryptos
    },
    recipientAddress: {
      type: String,
      default: ''
    },
    amountToSend: {
      type: Number,
      default: 0
    },
    addressReadonly: {
      type: Boolean,
      default: false
    },
    replyToId: {
      type: String
    }
  },
  emits: ['send', 'error', 'cancel'],
  setup() {
    const store = useStore()

    const isOnline = computed(() => store.getters['isOnline'])

    const checkIsOnline = () => {
      return navigator.onLine || isOnline.value
    }

    return {
      checkIsOnline,
      COMMON_INLINE_SPINNER_SIZE,
      HOURGLASS: Symbols.HOURGLASS,
      mdiDotsVertical,
      mdiMenuDown
    }
  },
  data: () => ({
    currency: '',
    address: '',
    cryptoAddress: '',
    amountString: '',
    amount: 0,
    amountMenuItems: [
      {
        divider: 10,
        title: 'transfer.amount_percent_10'
      },
      {
        divider: 3,
        title: 'transfer.amount_percent_33'
      },
      {
        divider: 2,
        title: 'transfer.amount_percent_50'
      },
      {
        divider: 1,
        title: 'transfer.amount_percent_100'
      }
    ],
    comment: '',
    textData: '',
    validForm: true,
    disabledButton: false,
    showQrcodeScanner: false,
    showSpinner: false,
    dialog: false,
    fetchAddress: null, // fn throttle
    increaseFee: false,
    showWarningOnPartnerAddressDialog: false,
    warningOnPartnerInfo: {},
    /** Last gas estimate and the transfer it was made for: `{ key, gasLimit }` */
    gasEstimate: null,

    /** Amount filled in by the "100%" menu item. It follows the fee until the user edits it. */
    maxAmountString: '',
    /** Estimate in progress: `{ key, promise }` */
    gasEstimateRequest: null,
    confirmedFeeSnapshot: null,
    fetchAddressSeq: 0,
    isAddressLoading: false,
    /** Why the wallet address of the partner is unknown: `offline`, `missing` or `null` */
    noAddressReason: null,

    // Account exists check
    account: {
      isNew: false,
      abortController: new AbortController(),
      loading: false
    },

    // Debugging section
    dryRun: false,
    debug: !!localStorage.getItem('DEBUG')
  }),
  computed: {
    className: () => 'send-funds-form',

    noAddressTitle() {
      return this.noAddressReason === 'offline'
        ? this.$t('transfer.no_address_title_offline')
        : this.$t('transfer.no_address_title', { crypto: this.currency })
    },
    noAddressText() {
      return this.noAddressReason === 'offline'
        ? this.$t('transfer.no_address_text_offline', { crypto: this.currency })
        : this.$t('transfer.no_address_text', { crypto: this.currency })
    },

    /**
     * Label for a textData input
     * @returns {string}
     */
    textDataLabel() {
      return this.$t('transfer.textdata_label', { crypto: CryptosInfo[this.currency].name })
    },

    /**
     * Identifies the transfer a gas estimate belongs to, or is empty if there is nothing to
     * estimate yet. An estimate for another coin, recipient or amount must never be used: ETH
     * needs 21,000 gas, while a USDT transfer to a new address needs three times as much.
     * @returns {string}
     */
    gasEstimateKey() {
      const canEstimate =
        isEthBased(this.currency) &&
        this.amount > 0 &&
        this.cryptoAddress &&
        validateAddress(this.currency, this.cryptoAddress)

      return canEstimate ? JSON.stringify([this.currency, this.cryptoAddress, this.amount]) : ''
    },

    /**
     * Gas limit estimated for the current transfer
     * @returns {number | null}
     */
    estimatedGasLimit() {
      return this.gasEstimate && this.gasEstimate.key === this.gasEstimateKey
        ? this.gasEstimate.gasLimit
        : null
    },

    /**
     * @returns {number}
     */
    transferFee() {
      return this.calculateTransferFee(this.amount)
    },

    /**
     * String representation of `this.transferFee`
     * @returns {string}
     */
    transferFeeFixed() {
      const feeCurrency = isErc20(this.currency) ? 'ETH' : this.currency

      return this.formatDisplayAmount(this.transferFee, feeCurrency)
    },

    /**
     * Label for fee field. Estimate fee or precise value.
     * @returns {string}
     */
    transferFeeLabel() {
      return isFeeEstimate(this.currency)
        ? this.$t('transfer.commission_estimate_label')
        : this.$t('transfer.commission_label')
    },

    /**
     * Transfer currency (may differ from the amount currency in case of ERC-20 tokens)
     * @returns {string}
     */
    transferFeeCurrency() {
      return isErc20(this.currency) ? AllCryptos.ETH : this.currency
    },

    /**
     * @returns {number}
     */
    finalAmount() {
      return isErc20(this.currency)
        ? this.amount
        : BigNumber.sum(this.amount, this.transferFee).toNumber()
    },

    /**
     * String representation of `this.finalAmount`
     * @returns {string}
     */
    finalAmountFixed() {
      return this.formatDisplayAmount(this.finalAmount, this.currency)
    },

    /**
     * Indicates whether final amount field should be hidden (e.g., for the ERC20 tokens)
     * @returns {boolean}
     */
    hideFinalAmount() {
      return isErc20(this.currency)
    },

    /**
     * Return balance of specific cryptocurrency
     * @returns {number}
     */
    balance() {
      return this.currency === Cryptos.ADM
        ? this.$store.state.balance
        : this.$store.state[this.currency.toLowerCase()].balance
    },

    /**
     * Return ADM balance
     * @returns {number}
     */
    admBalance() {
      return this.$store.state.balance
    },

    ethBalance() {
      return this.$store.state.eth.balance
    },

    /**
     * @returns {number}
     */
    maxToTransfer() {
      // ERC20 tokens are feed in ETH, so the fee itself does not affect balance
      if (isErc20(this.currency)) {
        return this.balance
      }

      if (this.balance < this.transferFee) return 0

      let amount = BigNumber(this.balance)

      // Some cryptos require minimum balance to maintain on a wallet
      const { minBalance } = CryptosInfo[this.currency]
      amount = amount.minus(minBalance || 0)

      const amt = amount.minus(this.calculateTransferFee(this.balance)).toNumber()

      return Math.max(amt, 0)
    },
    /**
     * String representation of `this.maxToTransfer`
     * @returns {string}
     */
    maxToTransferFixed() {
      return this.formatMaxAmount()
    },

    /**
     * Minimum amount to transfer
     * @returns {number}
     */
    minToTransfer() {
      return 10 ** (this.exponent * -1)
    },

    /**
     * Own address depending on selected currency
     * @returns {string}
     */
    ownAddress() {
      return this.$store.state[this.currency.toLowerCase()].address
    },
    recipientName() {
      return this.getPartnerName(this.address)
    },
    readonlyRecipientLabel() {
      return this.recipientName
        ? this.$t('transfer.to_name_label', { name: this.recipientName })
        : this.$t('transfer.to_address_label')
    },
    exponent() {
      return CryptosInfo[this.currency].cryptoTransferDecimals
    },
    orderedVisibleWalletSymbols() {
      return this.$store.getters['wallets/getVisibleOrderedWalletSymbols']
    },
    cryptoList() {
      return this.orderedVisibleWalletSymbols.map((crypto) => {
        return crypto.symbol
      })
    },
    confirmMessage() {
      const snapshot = this.confirmedFeeSnapshot
      const currency = snapshot?.currency ?? this.currency
      const amount = snapshot?.amount ?? this.amount
      const cryptoAddress = snapshot?.cryptoAddress ?? this.cryptoAddress
      const recipientName = snapshot ? snapshot.recipientName : this.recipientName
      const addressReadonly = snapshot ? snapshot.addressReadonly : this.addressReadonly

      const msgType =
        recipientName && addressReadonly
          ? 'transfer.confirm_message_with_name'
          : 'transfer.confirm_message'

      const feeValue = snapshot?.fee ?? this.transferFee
      const feeCurrency = snapshot?.feeCurrency ?? this.transferFeeCurrency

      // The locale strings carry markup, so every interpolated value has to be escaped:
      // `recipientName` is a contact name that can originate from the network.
      const baseMessage = this.$t(msgType, {
        amount: escapeHtml(BigNumber(amount).toFixed()),
        crypto: escapeHtml(currency),
        name: escapeHtml(recipientName ?? ''),
        address: escapeHtml(cryptoAddress ?? ''),
        fee: escapeHtml(String(feeValue ?? ''))
      })

      if (!snapshot) {
        return baseMessage
      }

      const feeDisplay =
        feeValue !== undefined && feeValue !== null && feeValue !== ''
          ? `${escapeHtml(this.$t('transfer.commission_label'))}: <b>${escapeHtml(
              BigNumber(feeValue).toFixed()
            )} ${escapeHtml(feeCurrency)}</b>`
          : ''

      const sections = [baseMessage]
      if (feeDisplay) {
        sections.push(feeDisplay)
      }

      if (snapshot.highGasWarningGwei) {
        sections.push(
          this.$t('transfer.warning_high_gas_price', {
            gwei: escapeHtml(snapshot.highGasWarningGwei)
          })
        )
      }

      if (snapshot.highBtcFeeWarningSatPerVByte) {
        sections.push(
          `${escapeHtml(this.$t('transfer.commission_label'))}: <b>${escapeHtml(
            snapshot.highBtcFeeWarningSatPerVByte
          )} sat/vB</b>`
        )
      }

      return sections.join('<br><br>')
    },
    validationRules() {
      return {
        cryptoAddress: [
          (v) =>
            validateAddress(this.currency, v) ||
            this.$t('transfer.error_incorrect_address', { crypto: this.currency }),
          (v) =>
            !isStringEqualCI(v, this.ownAddress) ||
            isSelfTxAllowed(this.currency) ||
            this.$t('transfer.error_same_recipient')
        ],
        amount: [
          (v) => v > 0 || this.$t('transfer.error_incorrect_amount'),
          () => {
            const isAdmTransfer = this.currency === Cryptos.ADM
            const isDirectTransfer = !this.address

            if (isAdmTransfer || isDirectTransfer) {
              return true // skips validation
            }

            return (
              this.admBalance >= Fees.NOT_ADM_TRANSFER ||
              this.$t('transfer.error_not_enough_adm_fee')
            )
          },
          () => this.amount <= this.maxToTransfer || this.$t('transfer.error_not_enough'),
          (v) => this.validateMinAmount(v, this.currency) || this.$t('transfer.error_dust_amount'),
          (v) => this.validateNaturalUnits(v, this.currency) || this.$t('transfer.error_precision'),
          () =>
            isErc20(this.currency)
              ? this.ethBalance >= this.transferFee || this.$t('transfer.error_not_enough_eth_fee')
              : true,
          () =>
            this.currency === Cryptos.BTC
              ? Number(this.transferFee) > 0 || this.$t('transfer.error_unknown')
              : true
        ]
      }
    },
    allowIncreaseFee() {
      return this.currency === Cryptos.BTC || isEthBased(this.currency)
    },
    currentCurrency: {
      get() {
        return this.$store.state.options.currentRate
      },
      set(value) {
        this.$store.commit('options/updateOption', {
          key: 'currentRate',
          value
        })
      }
    },
    transferFeeRate() {
      const currentRate =
        this.$store.state.rate.rates[`${this.transferFeeCurrency}/${this.currentCurrency}`]

      if (currentRate === undefined) {
        return Symbols.HOURGLASS
      }

      const feeRate = (this.transferFeeFixed * currentRate).toFixed(2)

      return `${feeRate} ${this.currentCurrency}`
    },
    finalAmountRate() {
      const currentRate = this.$store.state.rate.rates[`${this.currency}/${this.currentCurrency}`]

      if (currentRate === undefined) {
        return Symbols.HOURGLASS
      }

      const amountRate = (this.finalAmountFixed * currentRate).toFixed(2)

      return `${amountRate} ${this.currentCurrency}`
    }
  },
  watch: {
    amountString(value) {
      if (isNumeric(value) && value > 0) {
        this.amount = +value
      } else {
        this.amount = 0
      }
    },
    async gasEstimateKey() {
      await this.estimateGasLimit()
      // `confirm()` does it itself, because it has to wait for the next estimate
      if (!this.disabledButton && !this.dialog) this.fitMaxAmount()
    },
    cryptoAddress(cryptoAddress) {
      this.checkIsNewAccount(cryptoAddress)
    },
    increaseFee(newValue) {
      const storageKey = isEthBased(this.currency) ? 'ETH' : this.currency
      localStorage.setItem(`increaseFee_${storageKey}`, newValue)
    },
    currency() {
      this.restoreIncreaseFeeState()
    },
    dialog(isOpen) {
      if (!isOpen && !this.showSpinner) {
        this.confirmedFeeSnapshot = null
      }
    }
  },
  created() {
    this.currency = this.cryptoCurrency
    this.address = this.recipientAddress
    this.amount = this.amountToSend

    const isSaved = this.$store.getters['options/wasSendingFunds']

    // if not from chats: restore only the crypto recipient address, never `this.address`
    // (which represents a chat ADM partner and would otherwise trigger KVS lookup / chat notifications)
    if (isSaved && !this.$route.query.from) {
      this.amountString = this.$store.getters['options/savedAmountToSend']
      this.cryptoAddress = this.$store.getters['options/savedRecipientAddress']
      this.increaseFee = this.$store.getters['options/savedIncreaseFee']
    }

    // if from chats
    if (this.$route.query.from) {
      this.amountString = this.$store.getters['options/savedAmountFromChat']
      this.comment = this.$store.getters['options/savedComment']
      this.increaseFee = this.$store.getters['options/savedIncreaseFeeChat']
    }

    // create watcher after setting default from props
    this.$watch('currency', () => {
      this.$refs.form.validate()
      if (!this.addressReadonly && this.$store.state.options.currentWallet !== this.currency) {
        this.$store.commit('options/updateOption', {
          key: 'currentWallet',
          value: this.currency
        })
      }
    })

    // sync carousel → form when wallet tab is tapped while on SendFunds
    this.$watch(
      () => this.$store.state.options.currentWallet,
      (newVal) => {
        if (!this.addressReadonly && this.currency !== newVal && this.cryptoList.includes(newVal)) {
          this.currency = newVal
        }
      }
    )
  },
  mounted() {
    this.fetchUserCryptoAddress()
  },
  methods: {
    formatDisplayAmount(amount, currency) {
      const decimals = CryptosInfo[currency].cryptoTransferDecimals
      const formatted = BigNumber(amount).decimalPlaces(decimals, BigNumber.ROUND_DOWN).toFixed()

      return trimTrailingZeros(formatted)
    },
    checkIsNewAccount(cryptoAddress) {
      this.account.isNew = false

      if (!validateAddress(this.currency, cryptoAddress)) {
        return
      }

      // Cancel the previous fetch request
      this.account.abortController.abort()

      // Create a new AbortController for the current request
      this.account.abortController = new AbortController()
    },
    /**
     * Validates the form and opens the confirmation dialog with the fee that will be used.
     */
    async confirm() {
      this.fitMaxAmount()
      if (!this.validateBeforeConfirm()) return

      if (isEthBased(this.currency)) {
        this.disabledButton = true
        try {
          if (!(await this.ensureGasEstimate())) return
          // The estimate may have raised the fee. A lowered amount needs an estimate of its own.
          if (this.fitMaxAmount() && !(await this.ensureGasEstimate())) return
        } finally {
          this.disabledButton = false
        }

        // The estimate may have changed the fee
        if (!this.validateBeforeConfirm()) return
      }

      this.confirmedFeeSnapshot = this.createFeeSnapshot()
      this.dialog = true
    },

    /**
     * Waits for the gas estimate of the current transfer.
     * @returns {Promise<boolean>} whether the transfer can be confirmed with it
     */
    async ensureGasEstimate() {
      const gasEstimateKey = this.gasEstimateKey

      await this.estimateGasLimit()

      // The form was edited while the estimate was in progress: nothing to confirm yet
      if (gasEstimateKey !== this.gasEstimateKey) return false

      // Without an estimate the fee to approve is unknown. A guessed gas limit may be too low,
      // and then the transfer fails while its fee is still spent.
      if (!this.estimatedGasLimit) {
        this.showSnackbar(this.$t('transfer.error_gas_estimate'))
        return false
      }

      return true
    },

    /**
     * @returns {boolean} whether the form is valid. Shows the first error otherwise.
     */
    validateBeforeConfirm() {
      const abstract = validateForm.call(this)

      if (abstract !== true) {
        this.showSnackbar(abstract)
        return false
      }

      return true
    },

    showSnackbar(message) {
      this.$store.dispatch('snackbar/show', { message, timeout: 3500 })
    },

    /**
     * Fee parameters shown in the confirmation dialog. They are passed to the transaction as is,
     * so that the user pays what they approved.
     */
    createFeeSnapshot() {
      const snapshot = {
        currency: this.currency,
        amount: this.amount,
        cryptoAddress: this.cryptoAddress,
        admAddress: this.address,
        recipientName: this.recipientName,
        addressReadonly: this.addressReadonly,
        comment: this.comment,
        increaseFee: this.increaseFee,
        textData: this.textData,
        replyToId: this.replyToId,
        dryRun: this.dryRun,
        fee: this.transferFee,
        feeCurrency: this.transferFeeCurrency,
        lockedGasPrice: undefined,
        lockedGasLimit: undefined,
        highGasWarningGwei: null,
        highBtcFeeWarningSatPerVByte: null
      }

      if (this.currency === Cryptos.BTC) {
        const feeRate = Number(this.$store.state.btc?.feeRate)
        if (Number.isFinite(feeRate) && feeRate > 150) {
          snapshot.highBtcFeeWarningSatPerVByte = String(Math.round(feeRate))
        }
        return snapshot
      }

      if (!isEthBased(this.currency)) return snapshot

      const tokenInfo = CryptosInfo[this.currency]
      const ethInfo = CryptosInfo[Cryptos.ETH]

      const finalGasPriceGetter =
        this.$store.getters[`${this.currency.toLowerCase()}/finalGasPrice`]
      if (typeof finalGasPriceGetter === 'function') {
        snapshot.lockedGasPrice = String(finalGasPriceGetter(this.increaseFee))

        const warningThresholdGwei = tokenInfo.warningGasPriceGwei ?? ethInfo.warningGasPriceGwei
        const currentGwei = new BigNumber(snapshot.lockedGasPrice).div(1e9)
        if (warningThresholdGwei && currentGwei.isGreaterThan(warningThresholdGwei)) {
          snapshot.highGasWarningGwei = currentGwei.decimalPlaces(2).toFixed()
        }
      }

      const reliabilityPercent =
        tokenInfo.reliabilityGasLimitPercent ?? ethInfo.reliabilityGasLimitPercent ?? 0
      snapshot.lockedGasLimit = new BigNumber(this.estimatedGasLimit)
        .times(1 + reliabilityPercent / 100)
        .integerValue()
        .toFixed(0)

      return snapshot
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
      this.cryptoAddress = ''
      this.$store.dispatch('snackbar/show', {
        message: this.$t('transfer.invalid_qr_code')
      })
      logger.log('SendFundsForm', 'warn', error)
    },

    /**
     * Parse address from an URI on paste text
     * @param {ClipboardEvent} e Event
     */
    onPasteURIAddress(e) {
      const data = e.clipboardData.getData('text')
      const { address, crypto, protocol } = parseURI(data)
      const isCompatibleErc20AddressUri = crypto === Cryptos.ETH && isErc20(this.currency)
      const hasUnrecognizedScheme = Boolean(protocol && !crypto)
      const hasIncompatibleScheme = Boolean(
        hasUnrecognizedScheme ||
        (crypto && crypto !== this.currency && !isCompatibleErc20AddressUri)
      )

      if (!hasIncompatibleScheme && validateAddress(this.currency, address)) {
        e.preventDefault()
        this.cryptoAddress = address
      } else {
        this.$emit('error', this.$t('transfer.error_incorrect_address', { crypto: this.currency }))
      }
    },

    /**
     * Parse comment from an URI on paste text
     * @param {string} e Event
     */
    onPasteURIComment(e) {
      nextTick(() => {
        const params = parseURI(e.target.value).params

        if (params.message) {
          this.comment = params.message
        }
      })
    },

    /**
     * Parse info from an URI
     * @param {string} uri URI
     */
    onScanQrcode(uri) {
      const recipient = parseURI(uri)
      const { params, address, crypto, protocol } = recipient
      const isCompatibleErc20AddressUri = crypto === Cryptos.ETH && isErc20(this.currency)
      const hasEthSpecificPaymentParams =
        isCompatibleErc20AddressUri && (params.amount !== undefined || params.value !== undefined)
      const hasUnrecognizedScheme = Boolean(protocol && !crypto)
      if (
        hasUnrecognizedScheme ||
        hasEthSpecificPaymentParams ||
        (crypto && crypto !== this.currency && !isCompatibleErc20AddressUri)
      ) {
        this.$emit('error', this.$t('transfer.error_incorrect_address', { crypto: this.currency }))
        return
      }
      const isValidAddress = validateAddress(this.currency, address)
      if (isValidAddress) {
        this.cryptoAddress = address
        if (params.amount && !this.amountString && !isCompatibleErc20AddressUri) {
          const parsedAmount = Number(params.amount)
          if (Number.isFinite(parsedAmount) && parsedAmount > 0) {
            const amount = formatNumber(this.exponent)(params.amount)
            if (Number(amount) > 0 && Number(amount) <= this.maxToTransfer) {
              this.amountString = amount
            }
          }
        }
      } else {
        this.$emit('error', this.$t('transfer.error_incorrect_address', { crypto: this.currency }))
      }
    },
    submit() {
      this.disabledButton = true
      this.showSpinner = true
      const session = createSessionGuard()
      const transferSnapshot = this.confirmedFeeSnapshot ?? this.createFeeSnapshot()
      this.activeSubmitSnapshot = transferSnapshot

      return this.sendFunds(transferSnapshot)
        .then((transactionId) => {
          // The chats already belong to another account, or to nobody
          if (!session.isActive()) return

          if (!transactionId) {
            throw new Error(this.$t('transfer.error_no_hash'))
          }

          if (transferSnapshot.currency === Cryptos.ADM) {
            // push fast transaction if come from chat
            if (transferSnapshot.admAddress) {
              this.pushTransactionToChat(transactionId, transferSnapshot.cryptoAddress)
            }
          } else {
            // other cryptos
            // if come from chat
            if (transferSnapshot.admAddress) {
              this.pushTransactionToChat(transactionId, transferSnapshot.admAddress)
            }
          }

          this.$emit('send', transactionId, transferSnapshot.currency)
        })
        .catch((error) => {
          if (!session.isActive()) return

          const formattedError = formatSendTxError(error)
          logger.log('SendFundsForm', 'warn', 'Error while sending transaction', formattedError)
          let message = formattedError.errorMessage
          if (
            /dust/i.test(message) ||
            error?.response?.data?.error?.code === -26 ||
            error?.details?.code === -26
          ) {
            message = this.$t('transfer.error_dust_amount')
          } else if (/Invalid JSON RPC Response/i.test(message)) {
            message = this.$t('transfer.error_unknown')
          } else if (error instanceof AllNodesOfflineError) {
            if (this.currency !== Cryptos.ADM && error.nodeLabel === 'adm') {
              message = this.$t('errors.all_adm_nodes_offline')
            } else {
              message = this.$t('errors.all_nodes_offline', {
                crypto: error.nodeLabel.toUpperCase()
              })
            }
          } else if (error instanceof AllNodesDisabledError) {
            message = this.$t('errors.all_nodes_disabled', {
              crypto: error.nodeLabel.toUpperCase()
            })
          } else if (error instanceof PendingTransactionError) {
            message = this.$t('transfer.error_pending_transaction', {
              crypto: error.crypto
            })
          } else if (error instanceof NoInternetConnectionError) {
            message = this.$t('connection.offline')
          }
          this.$emit('error', message)
        })
        .finally(() => {
          this.disabledButton = false
          this.showSpinner = false
          this.dialog = false
          this.confirmedFeeSnapshot = null
          this.activeSubmitSnapshot = null
        })
    },
    async sendFunds(snapshotArg) {
      if (!this.checkIsOnline()) {
        throw new NoInternetConnectionError()
      }

      const snapshot = snapshotArg ?? this.confirmedFeeSnapshot ?? this.createFeeSnapshot()
      const {
        currency,
        amount,
        cryptoAddress,
        admAddress,
        comment,
        increaseFee,
        textData,
        replyToId,
        dryRun,
        fee,
        lockedGasPrice,
        lockedGasLimit
      } = snapshot

      if (currency === Cryptos.ADM) {
        let promise
        // 1. if come from Chat then sendMessage
        // 2. else send regular transaction with `type = 0`
        if (admAddress) {
          const type = replyToId
            ? MessageType.RICH_CONTENT_MESSAGE
            : MessageType.BASIC_ENCRYPTED_MESSAGE
          const asset = replyToId
            ? replyMessageAsset({
                replyToId,
                replyMessage: comment
              })
            : comment

          adm.assertAnyNodeOnline()
          promise = sendMessage({
            amount,
            message: asset,
            to: cryptoAddress,
            type
          })
        } else {
          promise = this.$store.dispatch('adm/sendTokens', {
            address: cryptoAddress,
            amount
          })
        }
        return promise.then((result) => result.transactionId)
      } else {
        const resolvedFee = fee ?? this.transferFee
        if (currency === Cryptos.BTC && !(Number(resolvedFee) > 0)) {
          throw new Error(this.$t('transfer.error_unknown'))
        }

        return this.$store.dispatch(currency.toLowerCase() + '/sendTokens', {
          amount,
          admAddress,
          address: cryptoAddress,
          comments: comment,
          fee: resolvedFee,
          increaseFee,
          lockedGasPrice,
          lockedGasLimit,
          textData,
          replyToId,
          dryRun
        })
      }
    },

    /**
     * Rounds down: a higher last digit would already exceed the balance
     * @param {number} divider
     * @returns {string}
     */
    formatMaxAmount(divider = 1) {
      return BigNumber(this.maxToTransfer)
        .div(divider)
        .decimalPlaces(this.exponent, BigNumber.ROUND_DOWN)
        .toFixed()
    },

    /**
     * Divide amount by predefined value
     * @param {number} divider How much less to send
     */
    divideAmount(divider) {
      this.amountString = this.formatMaxAmount(divider)
      this.maxAmountString = divider === 1 ? this.amountString : ''
    },

    /**
     * Lowers the amount chosen as "100%" if the fee has grown since, so that the user does not
     * get an error about an amount that the app has filled in. Never changes a typed amount.
     * @returns {boolean} whether the amount was changed
     */
    fitMaxAmount() {
      const isMaxAmount = this.amountString !== '' && this.amountString === this.maxAmountString
      if (!isMaxAmount || this.maxToTransfer <= 0 || this.amount <= this.maxToTransfer) return false

      this.divideAmount(1)
      // The watcher of `amountString` runs later, while the gas estimate depends on the amount now
      this.amount = +this.amountString

      return true
    },
    pushTransactionToChat(transactionId, adamantAddress, snapshotArg) {
      const snapshot = snapshotArg ?? this.activeSubmitSnapshot ?? this.confirmedFeeSnapshot
      const currency = snapshot?.currency ?? this.currency
      let amount = snapshot?.amount ?? this.amount
      const comment = snapshot?.comment ?? this.comment
      const replyToId = snapshot?.replyToId ?? this.replyToId

      // Store ADM in the integer units of the broadcast transaction. `amount * 1e8` is not an
      // integer for amounts like 0.29, and REST reconciliation compares ADM amounts exactly
      if (currency === Cryptos.ADM) {
        amount = adamant.prepareAmount(amount)
      }

      this.$store.dispatch('chat/pushTransaction', {
        transactionId,
        hash: transactionId,
        recipientId: adamantAddress,
        type: currency,
        status: TS.PENDING,
        amount,
        comment,
        replyToId
      })
    },
    fetchUserCryptoAddress() {
      if (this.currency === Cryptos.ADM) {
        if (this.addressReadonly || !this.cryptoAddress) {
          this.cryptoAddress = this.address
        }

        return
      }

      if (validateAddress('ADM', this.address)) {
        const requestSeq = ++this.fetchAddressSeq
        const requestedCurrency = this.currency
        const requestedPartner = this.address
        const session = createSessionGuard()
        const isCurrentRequest = () => session.isActive() && requestSeq === this.fetchAddressSeq

        this.isAddressLoading = true
        return this.$store
          .dispatch('partners/fetchAddress', {
            crypto: requestedCurrency,
            partner: requestedPartner,
            records: 20
          })
          .then((addresses) => {
            if (
              !isCurrentRequest() ||
              this.dialog ||
              this.currency !== requestedCurrency ||
              this.address !== requestedPartner
            ) {
              return
            }

            if (!Array.isArray(addresses) || addresses.length === 0) {
              if (this.addressReadonly) this.noAddressReason = 'missing'
              return
            }

            if (!this.addressReadonly && this.cryptoAddress) {
              return
            }

            this.cryptoAddress = addresses[0]
            if (addresses.length > 1) {
              const addressesList = addresses.join(', ')
              this.warningOnPartnerInfo.coin = requestedCurrency
              this.warningOnPartnerInfo.ADMaddress = requestedPartner
              this.warningOnPartnerInfo.ADMname = ''
              if (this.recipientName) {
                this.warningOnPartnerInfo.ADMname = ' (' + this.recipientName + ')'
              }
              this.warningOnPartnerInfo.coinAddresses = addressesList
              this.showWarningOnPartnerAddressDialog = true
            }
          })
          .catch((error) => {
            logger.log('SendFundsForm', 'warn', 'Failed to get the address of the partner', error)
            if (isCurrentRequest()) this.noAddressReason = 'offline'
          })
          .finally(() => {
            if (isCurrentRequest()) this.isAddressLoading = false
          })
      }
    },
    /** Without the address the form is of no use, so the user goes back to the chat */
    closeNoAddressDialog() {
      this.noAddressReason = null
      this.$emit('cancel')
    },
    validateMinAmount(amount, currency) {
      const min = getMinAmount(currency)
      return amount >= min
    },
    validateNaturalUnits(amount, currency) {
      const units = CryptosInfo[currency].cryptoTransferDecimals

      const [, right = ''] = BigNumber(amount).toFixed().split('.')

      return right.length <= units
    },
    calculateTransferFee(amount) {
      return this.$store.getters[`${this.currency.toLowerCase()}/fee`](
        amount || this.balance,
        this.cryptoAddress,
        this.textData,
        this.account.isNew,
        this.increaseFee,
        this.estimatedGasLimit
      )
    },
    restoreIncreaseFeeState() {
      const storageKey = isEthBased(this.currency) ? 'ETH' : this.currency
      const saved = localStorage.getItem(`increaseFee_${storageKey}`)
      this.increaseFee = saved === 'true'
    },
    /**
     * Estimates the gas limit for the current transfer, unless it is already known or on its way.
     * A failed estimate is not kept, so the next call tries again.
     */
    async estimateGasLimit() {
      const key = this.gasEstimateKey
      if (!key || this.estimatedGasLimit) return

      if (this.gasEstimateRequest?.key !== key) {
        this.gasEstimateRequest = markRaw({ key, promise: this.requestGasLimit() })
      }

      const request = this.gasEstimateRequest
      const gasLimit = await request.promise

      if (this.gasEstimateRequest === request) {
        this.gasEstimateRequest = null
      }
      // A late answer for a transfer that has been edited since is dropped
      if (gasLimit && key === this.gasEstimateKey) {
        this.gasEstimate = { key, gasLimit }
      }
    },

    /**
     * @returns {Promise<number | null>} `null` if the estimate failed
     */
    async requestGasLimit() {
      try {
        return await this.$store.dispatch(`${this.currency.toLowerCase()}/estimateGasLimit`, {
          amount: this.amount,
          address: this.cryptoAddress
        })
      } catch (error) {
        logger.log('SendFundsForm', 'warn', `${this.currency} EstimateGas failed:`, error)
        return null
      }
    }
  }
}
</script>

<style lang="scss" scoped>
@use '@/assets/styles/components/_form-action-layout.scss' as formActionLayout;
@use '@/assets/styles/components/_input-action-menu.scss' as inputActionMenu;
@use '@/assets/styles/components/_secondary-dialog.scss' as secondaryDialog;
@use '@/assets/styles/components/_text-content.scss' as textContent;
@use '@/assets/styles/themes/adamant/_mixins.scss' as mixins;

.a-input :deep(input[type='number']) {
  -moz-appearance: textfield;
}
.a-input :deep(input[type='number']::-webkit-inner-spin-button),
.a-input :deep(input[type='number']::-webkit-outer-spin-button) {
  -webkit-appearance: none;
}

.send-funds-confirm-dialog {
  @include secondaryDialog.a-secondary-dialog-card-frame();

  --a-send-funds-confirm-spinner-gap: var(--a-space-4);

  &__dialog-title {
    @include mixins.a-text-header();
  }

  &__message {
    @include textContent.a-content-body-copy();

    // The amount and destination come from transaction data, not the surrounding language.
    :deep(b),
    :deep(.address-in-confirm),
    :deep(.a-text-explanation-enlarged) {
      direction: ltr;
      unicode-bidi: isolate;
    }
  }

  &__spinner {
    margin-inline-end: var(--a-send-funds-confirm-spinner-gap);
  }
}

.send-funds-form {
  --a-send-funds-button-margin-top: var(--a-space-4);
  --a-send-funds-actions-padding-bottom: var(--a-space-10);
  --a-send-funds-amount-label-size: var(--a-font-size-sm);
  --a-send-funds-amount-label-floating-scale: 0.75;
  --a-send-funds-field-label-font-weight: var(--a-font-weight-medium);

  @include inputActionMenu.a-input-action-menu();

  &__field-label {
    font-weight: var(--a-send-funds-field-label-font-weight);
  }

  &__button {
    margin-top: var(--a-send-funds-button-margin-top);
  }

  &__actions {
    @include formActionLayout.a-form-actions-center();
    padding-bottom: var(--a-send-funds-actions-padding-bottom);
  }
  &__amount-input {
    :deep(.v-field__field) {
      .v-label.v-field-label {
        align-items: baseline;

        .max-amount-label {
          font-size: var(--a-send-funds-amount-label-size);
        }
      }
    }

    :deep(.v-field__outline) {
      .v-label.v-field-label.v-field-label--floating .max-amount-label {
        font-size: calc(
          var(--a-send-funds-amount-label-size) * var(--a-send-funds-amount-label-floating-scale)
        );
        line-height: var(--a-send-funds-amount-label-line-height);
      }
    }
  }
}
</style>
