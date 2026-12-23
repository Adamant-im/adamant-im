import { Store } from 'vuex'

import { Transactions } from '@/lib/constants'
import { CryptoSymbol } from '@/lib/constants/cryptos'
import {
  AccountDto,
  AnyTransaction,
  BaseTransaction,
  ChatMessageTransaction,
  ChatsApiGetChatroomMessagesRequest,
  ChatsApiGetChatRoomsRequest,
  CreateNewChatMessageResponseDto,
  GetAccountVotesResponseDto,
  GetBlocksResponseDto,
  GetDelegatesCountResponseDto,
  GetDelegatesResponseDto,
  GetDelegateStatsResponseDto,
  GetNextForgersResponseDto,
  GetTransactionsResponseDto,
  GetUnconfirmedTransactionsResponseDto,
  QueuedTransaction,
  RegisterAnyTransaction,
  RegisterChatMessageTransaction,
  RegisterKVSTransaction,
  RegisterNewDelegateTransaction,
  RegisterTokenTransferTransaction,
  RegisterVoteForDelegateTransaction,
  SetKVSResponseDto,
  TransactionsApiGetTransactionsRequest,
  TransferTokenResponseDto
} from '@/lib/schema/client/api'
import { RootState } from '@/store/types'

export declare const TX_CHUNK_SIZE: number

export type UnsignedNewTransaction = Pick<
  BaseTransaction,
  'type' | 'amount' | 'senderId' | 'senderPublicKey'
>

export type RegisterChatMessageTransactionUnsigned = Omit<
  RegisterChatMessageTransaction,
  'signature' | 'timestamp'
>
export type RegisterTokenTransferTransactionUnsigned = Omit<
  RegisterTokenTransferTransaction,
  'signature' | 'timestamp'
>
export type RegisterKVSTransactionUnsigned = Omit<RegisterKVSTransaction, 'signature' | 'timestamp'>
export type RegisterVoteForDelegateTransactionUnsigned = Omit<
  RegisterVoteForDelegateTransaction,
  'signature' | 'timestamp'
>
export type RegisterNewDelegateTransactionUnsigned = Omit<
  RegisterNewDelegateTransaction,
  'signature' | 'timestamp'
>

export type RegisterAnyTransactionUnsigned =
  | RegisterChatMessageTransactionUnsigned
  | RegisterTokenTransferTransactionUnsigned
  | RegisterKVSTransactionUnsigned
  | RegisterVoteForDelegateTransactionUnsigned
  | RegisterNewDelegateTransactionUnsigned

export function newTransaction(type: number): UnsignedNewTransaction

export function signTransaction(
  transaction: RegisterAnyTransactionUnsigned,
  timeDelta: number
): RegisterAnyTransaction

export function lock(): void

export function unlock(passphrase: string): string

export type CurrentAccount = Omit<AccountDto, 'balance' | 'unconfirmedBalance'> & {
  balance: number // string balance was normalized into ADM units
  unconfirmedBalance: number // string balance was normalized into ADM units
}
export function getCurrentAccount(): Promise<CurrentAccount>

export function isReady(): boolean

export function isPublicKeyBoundToAddress(address: string, publicKey: string): boolean

export function getPublicKey(address: string): Promise<string>

export function getCachedPublicKey(address: string): string | undefined

export type SendMessageParams = {
  to: string // address
  message?: string | object
  type?: typeof Transactions.SEND | typeof Transactions.CHAT_MESSAGE
  amount?: number
}
export function sendMessage(params: SendMessageParams): Promise<CreateNewChatMessageResponseDto>

export function signChatMessageTransaction(
  params: SendMessageParams
): Promise<RegisterChatMessageTransaction>

export function sendSignedTransaction(
  signedTransaction: RegisterChatMessageTransaction
): Promise<CreateNewChatMessageResponseDto>

export type EncodedFile = {
  binary: Uint8Array<ArrayBuffer>
  nonce: string
}

export function encodeFile(file: Uint8Array, params: SendMessageParams): Promise<EncodedFile>

export function sendSpecialMessage(
  to: string,
  message: SendMessageParams['message']
): ReturnType<typeof sendMessage>

export function storeValue(
  key: string,
  value: string | object,
  encode?: boolean
): Promise<SetKVSResponseDto>

export function getStored(
  key: string,
  ownerAddress?: string,
  records?: number,
  options?: { requireEncrypted?: boolean; throwOnUnavailable?: boolean }
): Promise<unknown>

export function sendTokens(to: string, amount: number): Promise<TransferTokenResponseDto>
export function getDelegates(limit: number, offset: number): Promise<GetDelegatesResponseDto>
export function getDelegatesWithVotes(address: string): Promise<GetAccountVotesResponseDto>
export function getDelegatesCount(): Promise<GetDelegatesCountResponseDto>
export function checkUnconfirmedTransactions(): Promise<GetUnconfirmedTransactionsResponseDto>

export function voteForDelegates(votes: string[]): Promise<RegisterVoteForDelegateTransaction>
export function getNextForgers(): Promise<GetNextForgersResponseDto>
export function getBlocks(): Promise<GetBlocksResponseDto>
export function getForgedByAccount(): Promise<GetDelegateStatsResponseDto>

export function storeCryptoAddress(crypto: CryptoSymbol, address: string): Promise<boolean>

type GetTransactionsOptions = Pick<
  TransactionsApiGetTransactionsRequest,
  'minAmount' | 'toHeight' | 'fromHeight' | 'type' | 'orderBy' | 'offset'
>

/** Position of an authentic transaction in a list, see `walkOffsetPages()` */
type TransactionRow = { id: string; timestamp: number; height: number | null }

type VerifiedHistoryTransactions = Pick<GetTransactionsResponseDto, 'transactions'> & {
  rows: TransactionRow[]
  postponed: GetTransactionsResponseDto['transactions']
  minHeight: number
  maxHeight: number
}

export function getTransactions(
  options: GetTransactionsOptions
): Promise<GetTransactionsResponseDto & VerifiedHistoryTransactions & { fetchedCount: number }>

export function verifyPostponedTransactions(
  transactions: GetTransactionsResponseDto['transactions']
): Promise<VerifiedHistoryTransactions>

export function getTransaction(
  id: string
): Promise<((AnyTransaction | QueuedTransaction) & { isInclusionCorroborated: boolean }) | null>

export function getChats(
  from?: number,
  offset?: number,
  orderBy?: 'asc' | 'desc',
  options?: { limit?: number; isProcessed?: (id: string) => boolean }
): Promise<
  ProcessedChatTransactions & { count: number; nodeTimestamp: number; fetchedCount: number }
>

export function retryPostponedChats(
  transactions: ChatMessageTransaction[]
): Promise<ProcessedChatTransactions>

type ProcessedChatTransactions = {
  transactions: Array<DecodedChatMessageTransaction>
  rows: TransactionRow[]
  highestTransaction: { id: string; height: number } | null
  postponed: ChatMessageTransaction[]
}

export function confirmChatHeight(transaction: { id: string; height: number }): Promise<number>

export type DecodedChatMessageTransaction = ChatMessageTransaction & {
  message: string | object
  i18n: boolean
  isInclusionCorroborated?: boolean
}

export function decodeChat(
  transaction: ChatMessageTransaction,
  key: string
): DecodedChatMessageTransaction

export function decodeTransaction(
  transaction: AnyTransaction | QueuedTransaction,
  address: string
): DecodedChatMessageTransaction

/** @throws when the node-supplied key does not derive the address it is claimed for */
export function getVerifiedCounterpartyPublicKey(
  transaction: AnyTransaction | QueuedTransaction,
  address: string
): string

export function isPublicKeyBoundToAddress(address: string, publicKey: string): boolean

export function isTransactionParticipant(transaction: unknown, address: string): boolean

export function isTransactionBetweenPair(
  transaction: unknown,
  address1: string,
  address2: string
): boolean

export function isTransactionSignatureValid(transaction: unknown): boolean

export function verifyTransactionSignature(transaction: unknown): Promise<boolean>

/** Accepts a missing signature: only for the `/api/chatrooms/{address}` previews */
export function isTransactionSignatureValidOrAbsent(transaction: unknown): boolean

/** Removes `status` and `isInclusionCorroborated`, which only the app itself may set */
export function omitLocalTransactionFields<T>(transaction: T): T

export function cacheVerifiedPublicKey(address: string, publicKey: string): boolean

export function getI18nMessage(message: string, senderId: string): string

export function loginOrRegister(): Promise<ReturnType<typeof getCurrentAccount>>

export type CurrentAccountWithPassphrase = CurrentAccount & {
  passphrase: string
}

export function loginViaPassword(
  password: string,
  store: Store<RootState>,
  options?: {
    isAttemptActive?: () => boolean
    onOfflineUnlock?: (account: CurrentAccountWithPassphrase) => Promise<void> | void
  }
): Promise<CurrentAccountWithPassphrase>

type GetChatRoomsParams = Pick<
  ChatsApiGetChatRoomsRequest,
  'offset' | 'limit' | 'orderBy' | 'includeDirectTransfers'
>

export function getChatRooms(
  address: string,
  params: GetChatRoomsParams
): Promise<Array<ReturnType<typeof decodeChat>>>

type GetChatRoomMessagesParams = Pick<
  ChatsApiGetChatroomMessagesRequest,
  'offset' | 'limit' | 'orderBy' | 'includeDirectTransfers'
>

export function getChatRoomMessages(
  address1: string,
  address2: string,
  params?: GetChatRoomMessagesParams,
  recursive?: boolean,
  position?: { oldestTimestamp?: number }
): Promise<{
  participants: unknown
  messages: Array<ReturnType<typeof decodeChat>>
  lastOffset: number
  oldestTimestamp?: number
  isComplete: boolean
  error?: Error
}>
