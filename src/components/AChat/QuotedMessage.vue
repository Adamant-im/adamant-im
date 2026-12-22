<template>
  <div
    :class="{
      [classes.root]: true,
      [classes.nonClickable]: !!errorCode
    }"
  >
    <v-progress-circular v-if="loading" indeterminate :size="QUOTED_MESSAGE_LOADING_SPINNER_SIZE" />

    <div v-else-if="errorCode === ErrorCodes.INVALID_MESSAGE" :class="classes.invalidMessage">
      {{ '{ ' + t('chats.invalid_message') + ' }' }}
    </div>

    <div v-else-if="errorCode === ErrorCodes.MESSAGE_NOT_FOUND" :class="classes.messageNotFound">
      {{ '{ ' + t('chats.message_not_found') + ' }' }}
    </div>

    <div v-else-if="transaction" :class="classes.message">
      <span v-if="isCryptoTransfer">
        {{ cryptoTransferLabel }}
      </span>

      <span v-else-if="isAttachment">
        <span v-if="transaction.asset.files.length > 0">
          [{{ transaction.asset.files.length }} {{ t('chats.files') }}]:
        </span>
        {{ transaction.message }}
      </span>

      <span v-else>
        <preview-text :text="messageLabel" />
      </span>
    </div>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useStore } from 'vuex'

import {
  getTransaction,
  decodeChat,
  getVerifiedCounterpartyPublicKey,
  isTransactionBetweenPair,
  isTransactionParticipant
} from '@/lib/adamant-api'
import {
  isChatTransactionVisible,
  NormalizedChatMessageTransaction,
  normalizeMessage
} from '@/lib/chat/helpers'
import { Cryptos, Transactions } from '@/lib/constants'
import currencyFormatter from '@/filters/currencyAmountWithSymbol'
import PreviewText from '@/components/common/PreviewText'
import { formatChatPreviewMessage } from '@/lib/markdown'
import { ChatMessageTransaction } from '@/lib/schema/client/api'
import { logger } from '@/utils/devTools/logger'
import { QUOTED_MESSAGE_LOADING_SPINNER_SIZE } from '@/components/AChat/helpers/uiMetrics'

const className = 'quoted-message'
const classes = {
  root: className,
  nonClickable: `${className}--non-clickable`,
  message: `${className}__message`,
  invalidMessage: `${className}__invalid-message`,
  messageNotFound: `${className}__message-not-found`
}

const ErrorCodes = {
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  MESSAGE_NOT_FOUND: 'MESSAGE_NOT_FOUND'
} as const

type TErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes]

class ValidationError extends Error {
  public errorCode: TErrorCode

  constructor(message: string, errorCode: TErrorCode) {
    super(message)

    this.name = 'ValidationError'
    this.errorCode = errorCode
  }
}

async function fetchTransaction(transactionId: string, address: string, partnerId?: string) {
  const rawTx = (await getTransaction(transactionId)) as ChatMessageTransaction | null

  if (!rawTx) {
    throw new ValidationError(
      `QuotedMessage: Message not found: txId: ${transactionId}`,
      ErrorCodes.MESSAGE_NOT_FOUND
    )
  }

  if (!isChatTransactionVisible(rawTx)) {
    throw new ValidationError(
      `QuotedMessage: Signal messages are hidden: txId: ${transactionId}`,
      ErrorCodes.MESSAGE_NOT_FOUND
    )
  }

  if (
    !isTransactionParticipant(rawTx, address) ||
    (partnerId && !isTransactionBetweenPair(rawTx, address, partnerId))
  ) {
    throw new ValidationError(
      `QuotedMessage: Transaction does not belong to this chat: txId: ${transactionId}`,
      ErrorCodes.INVALID_MESSAGE
    )
  }

  if (rawTx.type !== Transactions.SEND && rawTx.type !== Transactions.CHAT_MESSAGE) {
    throw new ValidationError(
      `QuotedMessage: Unsupported transaction type: txId: ${transactionId}`,
      ErrorCodes.INVALID_MESSAGE
    )
  }

  if (rawTx.type === Transactions.SEND) {
    if (!(Number(rawTx.amount) > 0)) {
      throw new ValidationError(
        `QuotedMessage: Invalid direct transfer amount: txId: ${transactionId}`,
        ErrorCodes.INVALID_MESSAGE
      )
    }

    return normalizeMessage(rawTx)
  }

  // A quote is fetched by id straight from a node, so the key it hands back has to derive the
  // address it is attributed to. Otherwise a node can answer with its own key and a ciphertext
  // it wrote, and the quote renders as words the counterparty never said.
  let decodedTransaction: ReturnType<typeof decodeChat>

  try {
    decodedTransaction = decodeChat(rawTx, getVerifiedCounterpartyPublicKey(rawTx, address))
  } catch (error) {
    throw new ValidationError(
      `QuotedMessage: ${(error as Error)?.name || 'Error'}`,
      ErrorCodes.INVALID_MESSAGE
    )
  }

  if (!('message' in decodedTransaction)) {
    throw new ValidationError(
      `QuotedMessage: Cannot decode the message: txId: ${transactionId}`,
      ErrorCodes.INVALID_MESSAGE
    )
  }

  return normalizeMessage(decodedTransaction)
}

export default defineComponent({
  components: {
    PreviewText
  },
  props: {
    /**
     * Quoted message ID (see AIP-16: `replyto_id`)
     */
    messageId: {
      type: String,
      required: true
    },
    /**
     * Open chat partner ADM address used to scope quotes to the current conversation
     */
    partnerId: {
      type: String,
      default: ''
    }
  },
  setup(props) {
    const { t } = useI18n()

    const loading = ref(false)
    const store = useStore()
    const errorCode = ref<TErrorCode | null>(null)

    const address = computed(() => store.state.address)
    const stateTransaction = ref<NormalizedChatMessageTransaction | null>(null)
    const cachedTransaction = computed(() => {
      const candidate = props.partnerId
        ? store.getters['chat/partnerMessageById'](props.partnerId, props.messageId)
        : store.getters['chat/messageById'](props.messageId)
      if (!candidate) return null
      if (!isTransactionParticipant(candidate, address.value)) return null
      if (props.partnerId && !isTransactionBetweenPair(candidate, address.value, props.partnerId)) {
        return null
      }
      return candidate
    })
    const transaction = computed(() => stateTransaction.value || cachedTransaction.value)
    const isCryptoTransfer = computed(() => {
      const validCryptos = Object.keys(Cryptos)
      return transaction.value ? validCryptos.includes(transaction.value.type) : false
    })
    const isAttachment = computed(() => transaction.value?.type === 'attachment')

    const cryptoTransferLabel = computed(() => {
      const direction =
        transaction.value.senderId === address.value
          ? t('chats.sent_label')
          : t('chats.received_label')
      const amount = currencyFormatter(transaction.value.amount, transaction.value.type)
      const message = transaction.value.message ? `: ${transaction.value.message}` : ''

      return `${direction} ${amount}${message}`
    })

    const messageLabel = computed(() => {
      if (transaction.value.i18n) {
        return t(transaction.value.message)
      }

      return store.state.options.formatMessages
        ? formatChatPreviewMessage(transaction.value.message)
        : transaction.value.message
    })

    onMounted(async () => {
      // fetch transaction if not found in the store
      if (!transaction.value) {
        loading.value = true

        try {
          stateTransaction.value = await fetchTransaction(
            props.messageId,
            address.value,
            props.partnerId
          )
        } catch (err: ValidationError | Error | unknown) {
          if (err instanceof ValidationError) {
            errorCode.value = err.errorCode
          }

          logger.log('QuotedMessage', 'warn', (err as Error)?.name || 'Error')
        } finally {
          loading.value = false
        }
      }
    })

    return {
      classes,
      t,
      loading,
      transaction,
      isCryptoTransfer,
      isAttachment,
      address,
      currencyFormatter,
      errorCode,
      ErrorCodes,
      QUOTED_MESSAGE_LOADING_SPINNER_SIZE,
      cryptoTransferLabel,
      messageLabel
    }
  }
})
</script>

<style lang="scss" scoped>
@use 'sass:map';
@use '@/assets/styles/settings/_colors.scss';
@use '@/assets/styles/themes/adamant/_mixins.scss';

.quoted-message {
  --a-quoted-message-height: var(--a-control-size-sm);
  --a-quoted-message-radius: var(--a-radius-sm);
  --a-quoted-message-padding-block: var(--a-space-1);
  --a-quoted-message-padding-inline: var(--a-space-2);
  --a-quoted-message-border-width: var(--a-chat-accent-border-width);
  --a-quoted-message-error-font-style: italic;
  height: var(--a-quoted-message-height);
  border-radius: var(--a-quoted-message-radius);
  padding: var(--a-quoted-message-padding-block) var(--a-quoted-message-padding-inline);
  cursor: pointer;

  &--non-clickable {
    pointer-events: none;
  }

  &__message {
    @include mixins.a-text-regular();
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &__invalid-message {
    font-style: var(--a-quoted-message-error-font-style);
  }

  &__message-not-found {
    font-style: var(--a-quoted-message-error-font-style);
  }
}

.v-theme--light {
  .quoted-message {
    border-inline-start: var(--a-quoted-message-border-width) solid
      map.get(colors.$adm-colors, 'attention');
    background-color: map.get(colors.$adm-colors, 'secondary2');
    color: map.get(colors.$adm-colors, 'regular');
  }
}

.v-theme--dark {
  .quoted-message {
    border-inline-start: var(--a-quoted-message-border-width) solid
      map.get(colors.$adm-colors, 'attention');
    background-color: map.get(colors.$adm-colors, 'secondary2-slightly-transparent');
    color: map.get(colors.$adm-colors, 'secondary');
  }
}
</style>
