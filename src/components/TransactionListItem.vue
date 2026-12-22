<template>
  <div :class="className">
    <v-list-item avatar :class="`${className}__tile`" @click="onClickTransaction">
      <template #prepend>
        <v-icon
          :class="`${className}__prepend-icon ${directionClass}`"
          :icon="
            isStringEqualCI(resolvedSenderId, userId) ? mdiAirplaneTakeoff : mdiAirplaneLanding
          "
          size="small"
        />
      </template>

      <v-list-item-title v-if="partnerName">
        <span :class="`${className}__partner-primary`">{{ partnerName }}</span>
        <span :class="`${className}__partner-secondary`"> ({{ partnerId }})</span>
      </v-list-item-title>
      <v-list-item-title v-else>
        <span :class="`${className}__partner-primary`">{{ partnerId }}</span>
      </v-list-item-title>

      <v-list-item-title>
        <span :class="`${className}__amount ${directionClass}`">
          <bdi dir="ltr">{{ currency(resolvedAmount, crypto, isAdmLiveAmountNormalized) }}</bdi>
        </span>
        <span :class="`${className}__rates`"
          ><bdi dir="ltr">{{ historyRate }}</bdi></span
        >
        <span
          v-if="comment"
          :class="`${className}__note-prefix ${className}__note-prefix--comment`"
        >
          "</span
        >
        <span v-if="comment" :class="`${className}__note-text`">{{ comment }}</span>
        <span
          v-if="textData"
          :class="`${className}__note-prefix ${className}__note-prefix--text-data`"
        >
          #</span
        >
        <span v-if="textData" :class="`${className}__note-text`">{{ textData }}</span>
      </v-list-item-title>

      <v-list-item-subtitle :class="`${className}__date`">
        <span v-if="!isStatusVisibleTransaction">{{ formatDate(createdAt) }}</span>
        <span v-else-if="resolvedStatus" :class="`${className}__status-row`">
          <v-icon
            v-if="resolvedStatus === TransactionStatus.INVALID"
            :class="`${className}__invalid-status-icon`"
            :icon="tsIcon(resolvedStatus)"
            :color="tsColor(resolvedStatus)"
            :title="statusTooltip"
            size="x-small"
          />
          <span :class="`${className}__status ${className}__status--${resolvedStatus}`">{{
            $t(`transaction.statuses.${resolvedStatus}`)
          }}</span>
        </span>
      </v-list-item-subtitle>

      <template #append>
        <v-list-item-action v-if="isClickIcon" :class="`${className}__action`" end>
          <v-btn icon ripple variant="plain" @click.stop="onClickIcon">
            <v-icon
              :class="`${className}__icon`"
              :icon="isPartnerInChatList ? mdiMessageText : mdiMessageOutline"
              size="small"
            />
          </v-btn>
        </v-list-item-action>
      </template>
    </v-list-item>

    <v-divider :inset="true" class="a-divider" />
  </div>
</template>

<script>
import { computed, getCurrentInstance, ref, toRef } from 'vue'
import formatDate from '@/filters/date'
import { EPOCH, Cryptos, isErc20, TransactionStatus, tsColor, tsIcon } from '@/lib/constants'
import partnerName from '@/mixins/partnerName'
import { isStringEqualCI } from '@/lib/textHelpers'
import { BigNumber } from '@/lib/bignumber'
import currencyAmount from '@/filters/currencyAmount'
import { timestampInSec } from '@/filters/helpers'
import currency from '@/filters/currencyAmountWithSymbol'
import { mdiAirplaneLanding, mdiAirplaneTakeoff, mdiMessageOutline, mdiMessageText } from '@mdi/js'
import { useTransactionQuery } from '@/hooks/queries/transaction'
import { useTransactionAdditionalStatus } from '@/components/transactions/hooks/useTransactionAdditionalStatus'
import { useTransactionStatus } from '@/components/transactions/hooks/useTransactionStatus'
import { useClearPendingTransaction } from '@/components/transactions/hooks/useClearPendingTransaction'
import { useFindAdmTransaction } from '@/components/transactions/hooks/useFindAdmTransaction'
import { useInconsistentStatus } from '@/components/transactions/hooks/useInconsistentStatus'
import { TransactionInconsistentReason } from '@/components/transactions/utils/getInconsistentStatus'

export default {
  mixins: [partnerName],
  props: {
    id: {
      type: String,
      required: true
    },
    // Crypto address, like 1F9bMGsui6GbcFaGSNao5YcjnEk38eXXg7 or U3716604363012166999
    senderId: {
      type: String,
      required: true
    },
    status: {
      type: String,
      required: true
    },
    recipientId: {
      type: String,
      required: true
    },
    textData: {
      type: String,
      required: false
    },
    timestamp: {
      type: Number,
      required: true
    },
    amount: {
      type: [Number, String],
      required: true
    },
    crypto: {
      type: String,
      default: 'ADM',
      validator: (v) => v in Cryptos
    }
  },
  emits: ['click:transaction', 'click:icon'],
  setup(props) {
    const hasLiveStatusTracking = computed(() => {
      return (
        props.status === TransactionStatus.PENDING || props.status === TransactionStatus.REGISTERED
      )
    })
    const {
      data: liveTransaction,
      status: liveQueryStatus,
      isFetching: isLiveTransactionFetching,
      isLoadingError: isLiveTransactionLoadingError,
      isRefetchError: isLiveTransactionRefetchError,
      error: liveTransactionError
    } = useTransactionQuery(toRef(props, 'id'), props.crypto, {
      enabled: hasLiveStatusTracking
    })
    // A wallet row can only have a chat record in the chats of its own participants. Scanning every
    // chat for every row would walk all loaded messages again on each new chat message.
    const knownAdmTransaction =
      props.crypto === Cryptos.ADM
        ? useFindAdmTransaction(
            toRef(props, 'id'),
            computed(() => [props.senderId, props.recipientId]),
            { searchAllChats: false }
          )
        : ref(undefined)
    const admTransactionForConsistency = computed(() => {
      if (props.crypto !== Cryptos.ADM) return undefined
      if (liveTransaction.value?.id) return liveTransaction.value

      return {
        id: props.id,
        senderId: props.senderId,
        recipientId: props.recipientId,
        amount: new BigNumber(props.amount).dividedBy(1e8).toNumber(),
        timestamp: props.timestamp,
        status: props.status
      }
    })
    const instance = getCurrentInstance()
    const isEthFamily = computed(() => props.crypto === Cryptos.ETH || isErc20(props.crypto))
    const walletAddress = computed(() => {
      const store = instance?.proxy?.$store
      if (!store) return ''
      if (props.crypto === Cryptos.ADM) {
        return store.state.address || ''
      }
      const cryptoModule = props.crypto.toLowerCase()
      return (
        store.state[cryptoModule]?.address ||
        (isErc20(props.crypto) ? store.state.eth?.address || '' : '')
      )
    })
    const admInconsistentStatus =
      props.crypto === Cryptos.ADM
        ? useInconsistentStatus(admTransactionForConsistency, Cryptos.ADM, knownAdmTransaction)
        : ref('')
    const ethOwnershipInconsistentStatus = computed(() => {
      if (!isEthFamily.value || !liveTransaction.value?.id || !walletAddress.value) {
        return ''
      }

      const matchesSender = isStringEqualCI(liveTransaction.value.senderId, walletAddress.value)
      const matchesRecipient = isStringEqualCI(
        liveTransaction.value.recipientId,
        walletAddress.value
      )
      if (matchesSender || matchesRecipient) {
        return ''
      }

      return isStringEqualCI(props.senderId, walletAddress.value)
        ? TransactionInconsistentReason.SENDER_CRYPTO_ADDRESS_MISMATCH
        : TransactionInconsistentReason.RECIPIENT_CRYPTO_ADDRESS_MISMATCH
    })
    const inconsistentStatus = computed(
      () => admInconsistentStatus.value || ethOwnershipInconsistentStatus.value
    )
    const liveTransactionStatus = computed(() => liveTransaction.value?.status)
    const liveAdditionalStatus = useTransactionAdditionalStatus(
      liveTransaction,
      toRef(props, 'crypto')
    )
    const liveStatus = useTransactionStatus(
      isLiveTransactionFetching,
      liveQueryStatus,
      liveTransactionStatus,
      inconsistentStatus,
      undefined,
      liveAdditionalStatus,
      isLiveTransactionLoadingError,
      isLiveTransactionRefetchError,
      liveTransactionError
    )

    useClearPendingTransaction(toRef(props, 'crypto'), liveTransaction, liveStatus)

    return {
      hasLiveStatusTracking,
      liveStatus,
      liveTransaction,
      liveQueryPending: computed(() => liveQueryStatus.value === 'pending'),
      inconsistentStatus,
      TransactionStatus,
      tsColor,
      tsIcon,
      mdiAirplaneLanding,
      mdiAirplaneTakeoff,
      mdiMessageOutline,
      mdiMessageText
    }
  },
  data: () => ({
    virtualTimestamp: Date.now()
  }),
  watch: {
    resolvedTimestamp() {
      this.getHistoryRates()
    }
  },
  computed: {
    resolvedSenderId() {
      return this.liveTransaction?.senderId || this.senderId
    },
    resolvedRecipientId() {
      return this.liveTransaction?.recipientId || this.recipientId
    },
    resolvedAmount() {
      return this.liveTransaction?.amount ?? this.amount
    },
    isAdmLiveAmountNormalized() {
      return this.crypto === Cryptos.ADM && typeof this.liveTransaction?.amount === 'number'
    },
    resolvedStatus() {
      if (this.inconsistentStatus) return TransactionStatus.INVALID

      // Until REST has returned a transaction, retain the state supplied by the wallet list.
      if (this.crypto === Cryptos.ADM && this.liveQueryPending) return this.status

      // The indexer has found this ETH or ERC-20 transaction in a block, and only its receipt is
      // still to be checked. A node that does not keep old transactions does not disprove it.
      if (
        (this.crypto === Cryptos.ETH || isErc20(this.crypto)) &&
        this.status === TransactionStatus.REGISTERED &&
        !this.liveTransaction?.id
      ) {
        return this.status
      }

      return this.hasLiveStatusTracking || (this.crypto === Cryptos.ADM && this.liveTransaction?.id)
        ? this.liveStatus
        : this.status
    },
    resolvedTimestamp() {
      return typeof this.liveTransaction?.timestamp === 'number'
        ? this.liveTransaction.timestamp
        : this.timestamp
    },
    // Own crypto address, like 1F9bMGsui6GbcFaGSNao5YcjnEk38eXXg7 or U3716604363012166999
    userId() {
      if (this.crypto === Cryptos.ADM) {
        return this.$store.state.address
      } else {
        const cryptoModule = this.crypto.toLowerCase()
        return this.$store.state[cryptoModule].address
      }
    },
    // Crypto address, like 1F9bMGsui6GbcFaGSNao5YcjnEk38eXXg7 or U3716604363012166999
    partnerId() {
      return isStringEqualCI(this.resolvedSenderId, this.userId)
        ? this.resolvedRecipientId
        : this.resolvedSenderId
    },
    // Partner's ADM address, if found. Else, returns 'undefined'
    partnerAdmId() {
      const admTx = this.getAdmTx
      if (admTx.senderId || admTx.recipientId) {
        return isStringEqualCI(admTx.senderId, this.$store.state.address)
          ? admTx.recipientId
          : admTx.senderId
      }

      if (this.isCryptoADM()) {
        return this.partnerId
      }

      const partners = this.$store.state.partners?.list || {}
      const cryptoKey = this.crypto

      return (
        Object.keys(partners).find((uid) =>
          isStringEqualCI(partners[uid]?.[cryptoKey], this.partnerId)
        ) || ''
      )
    },
    // Partner's name from KVS, if partnerAdmId found
    partnerName() {
      if (isStringEqualCI(this.partnerId, this.userId)) {
        return this.$t('transaction.me')
      }
      const name = this.getPartnerName(this.partnerAdmId) || ''
      if (this.isCryptoADM()) {
        return name
      } else {
        return name || this.partnerAdmId || ''
      }
    },
    createdAt() {
      if (this.crypto === 'ADM') {
        return this.resolvedTimestamp * 1000 + EPOCH
      }
      return this.resolvedTimestamp
    },
    isPartnerInChatList() {
      return this.$store.getters['chat/isPartnerInChatList'](this.partnerAdmId)
    },
    className() {
      return 'transaction-item'
    },
    isClickIcon() {
      const hasPartnerAddress = this.partnerAdmId && this.partnerAdmId !== undefined
      return this.isCryptoADM() || hasPartnerAddress
    },
    getAdmTx() {
      return this.admTx()
    },
    directionClass() {
      if (
        isStringEqualCI(this.resolvedSenderId, this.userId) &&
        isStringEqualCI(this.resolvedRecipientId, this.userId)
      ) {
        return `${this.className}__amount--is-itself`
      } else if (isStringEqualCI(this.resolvedSenderId, this.userId)) {
        return `${this.className}__amount--is-outgoing`
      } else if (isStringEqualCI(this.resolvedRecipientId, this.userId)) {
        return `${this.className}__amount--is-incoming`
      }
      return ''
    },
    comment() {
      const admTx = this.getAdmTx
      return admTx.message
    },
    historyRate() {
      const amount = currencyAmount(
        this.resolvedAmount,
        this.crypto,
        this.isAdmLiveAmountNormalized
      )
      return (
        '~' +
        this.$store.getters['rate/historyRate'](
          timestampInSec(this.crypto, this.resolvedTimestamp || this.virtualTimestamp),
          amount,
          this.crypto
        )
      )
    },
    isStatusVisibleTransaction() {
      return (
        this.resolvedStatus === TransactionStatus.PENDING ||
        this.resolvedStatus === TransactionStatus.REGISTERED ||
        this.resolvedStatus === TransactionStatus.REJECTED ||
        this.resolvedStatus === TransactionStatus.INVALID
      )
    },
    statusTooltip() {
      const statusText = this.$t(`chats.transaction_statuses.${this.resolvedStatus}`)

      if (!this.inconsistentStatus) return statusText

      const reason = this.$t(`transaction.inconsistent_reasons.${this.inconsistentStatus}`, {
        crypto: this.crypto
      })
      return `${statusText} ${reason}`
    }
  },
  mounted() {
    this.getHistoryRates()
  },
  methods: {
    isStringEqualCI(string1, string2) {
      return isStringEqualCI(string1, string2)
    },
    isCryptoADM() {
      return this.crypto === Cryptos.ADM
    },
    onClickTransaction() {
      this.$emit('click:transaction', this.id)
    },
    onClickIcon() {
      this.$emit('click:icon', this.partnerAdmId)
    },
    admTx() {
      // Note: because to Chatrooms API, we store only fetched messages, not all of them
      // So, we'll search through only stored messages

      if (this.isCryptoADM()) {
        const chatWithPartner = this.$store.state.chat.chats[this.partnerId]
        const msg =
          chatWithPartner && chatWithPartner.messages
            ? chatWithPartner.messages.find((message) => message.id === this.id)
            : undefined
        return (
          // this.$store.getters['chat/partnerMessageById'](this.partnerId, this.id) || // unable to use getter, as it causes "You may have an infinite update loop in a component render function"
          msg || // first, try to get message with comment
          this.$store.state.adm.transactions[this.id] || // next, try to get direct transaction
          {} // finally, return empty object
        )
      }

      // If crypto is not ADM: we have to scan all the messages
      const admTx = {}
      Object.values(this.$store.state.chat.chats).some((chat) => {
        Object.values(chat.messages).some((msg) => {
          if (msg.hash && msg.hash === this.id) {
            Object.assign(admTx, msg)
          }
          return !!admTx.id
        })
        return !!admTx.id
      })
      return admTx
    },
    getHistoryRates() {
      this.$store.dispatch('rate/getHistoryRates', {
        timestamp: timestampInSec(this.crypto, this.resolvedTimestamp || this.virtualTimestamp)
      })
    },
    currency,
    formatDate
  }
}
</script>

<style lang="scss" scoped>
@use 'sass:map';
@use '@/assets/styles/components/_color-roles.scss' as colorRoles;
@use '@/assets/styles/settings/_colors.scss';
@use '@/assets/styles/themes/adamant/_mixins.scss';

.transaction-item {
  --a-transaction-item-rates-gap: var(--a-space-1);
  --a-transaction-item-subtitle-margin-top: var(--a-space-1);
  --a-transaction-item-prepend-gap: var(--a-space-4);
  --a-transaction-item-prepend-top: var(--a-space-2);
  --a-transaction-item-divider-inset: var(--toolbar-height);
  --a-transaction-item-action-width: var(--a-control-size-sm);
  --a-transaction-item-padding-inline: var(--a-screen-padding-inline);
  --a-transaction-item-note-weight: 100;
  --a-transaction-item-note-prefix-style: var(--a-font-style-emphasis);
  --a-transaction-item-rates-style: var(--a-font-style-emphasis);
  @include colorRoles.a-color-role-supporting-var('--a-transaction-item-amount-color');
  @include colorRoles.a-color-role-subtle-var('--a-transaction-item-rates-color');
  --a-transaction-item-icon-color: var(--a-color-text-muted-light);
  --a-transaction-item-status-attention-color: var(--a-color-status-attention);
  --a-transaction-item-status-danger-color: var(--a-color-status-danger);
  --a-transaction-item-status-success-color: var(--a-color-status-success);

  &__rates {
    color: var(--a-transaction-item-rates-color);
    font-style: var(--a-transaction-item-rates-style);
    @include mixins.a-text-regular();
    margin-inline-start: var(--a-transaction-item-rates-gap);
  }
  &__amount {
    @include mixins.a-text-regular-enlarged-bold();
  }
  &__partner-primary {
    @include mixins.a-text-regular-enlarged();
  }
  &__partner-secondary {
    @include mixins.a-text-explanation-enlarged();
  }
  &__date {
    @include mixins.a-text-explanation-small();
    margin-top: var(--a-transaction-item-subtitle-margin-top);
  }
  &__prepend-icon {
    margin-inline-end: var(--a-transaction-item-prepend-gap);
    margin-top: var(--a-transaction-item-prepend-top);
  }
  :deep(.v-divider--inset:not(.v-divider--vertical)) {
    margin-inline-start: var(--a-transaction-item-divider-inset);
    max-width: calc(100% - var(--a-transaction-item-divider-inset));
  }
  &__action {
    min-width: var(--a-transaction-item-action-width);
  }
  &__note-prefix {
    @include mixins.a-text-regular-enlarged-bold();
    font-style: var(--a-transaction-item-note-prefix-style);
  }
  &__note-text {
    @include mixins.a-text-explanation();
    font-weight: var(--a-transaction-item-note-weight);
  }
  &__status {
    color: var(--a-transaction-item-status-attention-color);

    &--REJECTED {
      color: var(--a-transaction-item-status-danger-color);
    }
  }
  &__status-row {
    display: inline-flex;
    align-items: center;
    gap: var(--a-space-1);
  }
  &__invalid-status-icon {
    flex: 0 0 auto;
  }
  // Do not break computed length of v-divider
  /*&__tile*/
  /*:deep(.v-list__tile)*/
  /*padding: 0 12px*/

  &__tile {
    padding-inline: var(--a-transaction-item-padding-inline);
  }
}

/** Themes **/
.v-theme--light.v-list {
  .transaction-item {
    --a-transaction-item-icon-color: var(--a-color-text-muted-light);

    &__amount {
      color: var(--a-transaction-item-amount-color);
      &--is-incoming {
        color: var(--a-transaction-item-status-success-color);
      }
      &--is-outgoing {
        color: var(--a-transaction-item-status-danger-color);
      }
    }
    &__icon {
      color: var(--a-transaction-item-icon-color);
    }
  }
}
.v-theme--dark.v-list {
  .transaction-item {
    &__amount {
      color: var(--a-transaction-item-amount-color);
      &--is-incoming {
        color: var(--a-transaction-item-status-success-color);
      }
      &--is-outgoing {
        color: var(--a-transaction-item-status-danger-color);
      }
    }
  }
}
</style>
