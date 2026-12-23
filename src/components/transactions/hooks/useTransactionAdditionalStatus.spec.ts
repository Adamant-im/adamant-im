import { ref } from 'vue'
import { describe, expect, it } from 'vitest'
import { Cryptos, TransactionAdditionalStatus, TransactionStatus } from '@/lib/constants'
import { normalizeTransaction as normalizeDashTransaction } from '@/lib/nodes/dash/utils'
import { useTransactionAdditionalStatus } from './useTransactionAdditionalStatus'

describe('useTransactionAdditionalStatus', () => {
  it('marks Dash registered InstantSend transactions with an additional status when timestamp is present', () => {
    const additionalStatus = useTransactionAdditionalStatus(
      ref({
        status: TransactionStatus.REGISTERED,
        instantsend: true,
        timestamp: 1_710_000_000_000
      }),
      Cryptos.DASH
    )

    expect(additionalStatus.value).toBe(TransactionAdditionalStatus.INSTANT_SEND)
  })

  it('does not promote normalized unconfirmed Dash InstantSend without a timestamp', () => {
    const normalized = normalizeDashTransaction(
      {
        txid: 'dash-instant-no-ts',
        vin: [{ address: 'Xsender', value: 1 }],
        vout: [{ value: 0.99, scriptPubKey: { addresses: ['Xrecipient'] } }],
        confirmations: 0,
        instantlock: true,
        instantlock_internal: true
      } as any,
      'Xrecipient'
    )

    expect(normalized.instantsend).toBe(true)
    expect(Number.isFinite(normalized.timestamp)).toBe(false)

    const additionalStatus = useTransactionAdditionalStatus(ref(normalized), Cryptos.DASH)
    expect(additionalStatus.value).toBe(TransactionAdditionalStatus.NONE)
  })

  it('marks registered ADM transactions with an additional status', () => {
    const additionalStatus = useTransactionAdditionalStatus(
      ref({
        status: TransactionStatus.REGISTERED
      }),
      Cryptos.ADM
    )

    expect(additionalStatus.value).toBe(TransactionAdditionalStatus.ADM_REGISTERED)
  })

  it('does not add a special status for regular registered DOGE transactions', () => {
    const additionalStatus = useTransactionAdditionalStatus(
      ref({
        status: TransactionStatus.REGISTERED
      }),
      Cryptos.DOGE
    )

    expect(additionalStatus.value).toBe(TransactionAdditionalStatus.NONE)
  })
})
