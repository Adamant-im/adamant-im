import { describe, expect, it } from 'vitest'
import { TransactionStatus } from '@/lib/constants'
import { normalizeTransaction } from '../utils'

const OWNER = '0x2222222222222222222222222222222222222222'
const SENDER = '0x1111111111111111111111111111111111111111'
const CONTRACT = '0x3333333333333333333333333333333333333333'

const native = {
  txhash: '0xabc',
  txfrom: SENDER,
  txto: OWNER,
  value: 1_000_000_000_000_000_000,
  gas: 21_000,
  gasprice: 1_000_000_000,
  time: 1_700_000_000,
  block: 100,
  contract_to: '',
  contract_value: ''
}
const token = {
  ...native,
  txto: CONTRACT,
  value: 0,
  contract_to: OWNER.slice(2).padStart(64, '0'),
  contract_value: '2faf080'
}

const getStatus = (transaction: object, status: unknown) =>
  normalizeTransaction({ ...transaction, status } as any, OWNER, 6).status

describe('status of an ETH indexer record', () => {
  it('keeps native ETH indexer transfers provisional so RPC verifies ownership and receipt', () => {
    expect(getStatus(native, true)).toBe(TransactionStatus.REGISTERED)
  })

  it('leaves a token transfer to the receipt check', () => {
    expect(getStatus(token, true)).toBe(TransactionStatus.REGISTERED)
  })

  it.each([
    ['native', native],
    ['token', token]
  ])('rejects a reverted %s transfer', (_type, transaction) => {
    expect(getStatus(transaction, false)).toBe(TransactionStatus.REJECTED)
  })

  it.each([
    ['native', native, null],
    ['native', native, undefined],
    ['token', token, null],
    ['token', token, undefined]
  ])('keeps a %s transfer provisional when its outcome is %s', (_type, transaction, status) => {
    expect(getStatus(transaction, status)).toBe(TransactionStatus.REGISTERED)
  })
})
