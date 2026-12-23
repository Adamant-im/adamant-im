import { CoinTransaction } from '@/lib/nodes/types/transaction'

export type PendingTransaction = Pick<
  CoinTransaction,
  | 'id'
  | 'hash'
  | 'senderId'
  | 'recipientId'
  | 'amount'
  | 'fee'
  | 'status'
  | 'direction'
  | 'confirmations'
> & {
  /** Coin of the transaction, when it is stored under a key other than the coin itself */
  crypto?: string
  nonce?: number
  timestamp: number
  recipients?: string[]
  senders?: string[]
}
