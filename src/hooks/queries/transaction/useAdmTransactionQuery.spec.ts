import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TransactionStatus } from '@/lib/constants'
import * as admApi from '@/lib/adamant-api'

const useQueryMock = vi.hoisted(() => vi.fn((options) => options))
const utilsMock = vi.hoisted(() => ({
  retryFactory: vi.fn(() => 'retry-sentinel'),
  retryDelayFactory: vi.fn(() => 'retry-delay-sentinel'),
  refetchIntervalFactory: vi.fn(() => 4321),
  refetchOnMountFn: vi.fn(() => true)
}))

vi.mock('@tanstack/vue-query', () => ({
  useQuery: useQueryMock
}))

vi.mock('vuex', () => ({
  useStore: () => ({
    state: {
      address: 'U123456789'
    }
  })
}))

vi.mock('./utils', () => utilsMock)
vi.mock('@/lib/adamant-api', () => ({
  getTransaction: vi.fn(),
  decodeTransaction: vi.fn()
}))
vi.mock('@/lib/constants', () => ({
  Cryptos: {
    ADM: 'ADM'
  },
  TransactionStatus: {
    CONFIRMED: 'CONFIRMED',
    REGISTERED: 'REGISTERED',
    INVALID: 'INVALID'
  }
}))

import { getSessionId } from '@/lib/accountSession'
import { useAdmTransactionQuery } from './useAdmTransactionQuery'

describe('useAdmTransactionQuery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('rejects an empty REST transaction instead of treating it as confirmed data', async () => {
    vi.mocked(admApi.getTransaction).mockResolvedValueOnce({} as any)
    useAdmTransactionQuery('adm-tx-id')
    const query = useQueryMock.mock.calls[0]?.[0]
    await expect(query.queryFn()).rejects.toThrow('missing ID')
  })

  it('polls pending ADM transactions and re-fetches them on remount until finalized', () => {
    useAdmTransactionQuery('adm-tx-id')
    const query = useQueryMock.mock.calls[0]?.[0]

    expect(useQueryMock).toHaveBeenCalledTimes(1)
    expect(query.queryKey).toEqual(['transaction', 'ADM', getSessionId(), 'adm-tx-id'])
    expect(query.retry).toBe('retry-sentinel')
    expect(query.retryDelay).toBe('retry-delay-sentinel')
    expect(query.refetchOnWindowFocus).toBe(false)

    const refetchInterval = query.refetchInterval({
      state: {
        status: 'pending',
        data: {
          status: 'PENDING',
          timestamp: 1_710_000_000
        }
      }
    })
    expect(refetchInterval).toBe(4321)
    expect(utilsMock.refetchIntervalFactory).toHaveBeenCalledWith(
      'ADM',
      'pending',
      {
        status: 'PENDING',
        timestamp: 1_710_000_000
      },
      undefined
    )

    const refetchOnMount = query.refetchOnMount({
      state: {
        data: {
          status: 'REGISTERED'
        }
      }
    })
    expect(refetchOnMount).toBe(true)
    expect(utilsMock.refetchOnMountFn).toHaveBeenCalledWith({
      status: 'REGISTERED'
    })
  })

  it('derives live ADM statuses using independent inclusion corroboration', async () => {
    const corroboratedTransaction = {
      id: 'confirmed-adm-tx',
      senderId: 'U123456789',
      recipientId: 'U999999999',
      height: 42,
      confirmations: 3,
      isInclusionCorroborated: true,
      amount: 200_000_000,
      fee: 50_000_000
    }
    vi.mocked(admApi.getTransaction).mockResolvedValueOnce(corroboratedTransaction as any)
    vi.mocked(admApi.decodeTransaction).mockReturnValueOnce(corroboratedTransaction as any)

    useAdmTransactionQuery('confirmed-adm-tx')
    const confirmedQuery = useQueryMock.mock.calls[0]?.[0]

    await expect(confirmedQuery.queryFn()).resolves.toMatchObject({
      status: TransactionStatus.CONFIRMED,
      amount: 2,
      fee: 0.5
    })

    vi.clearAllMocks()

    const singleNodeTransaction = {
      id: 'single-node-adm-tx',
      senderId: 'U999999999',
      recipientId: 'U123456789',
      height: 42,
      confirmations: 3,
      isInclusionCorroborated: false,
      amount: 100_000_000,
      fee: 50_000_000
    }
    vi.mocked(admApi.getTransaction).mockResolvedValueOnce(singleNodeTransaction as any)
    vi.mocked(admApi.decodeTransaction).mockReturnValueOnce(singleNodeTransaction as any)

    useAdmTransactionQuery('single-node-adm-tx')
    const singleNodeQuery = useQueryMock.mock.calls[0]?.[0]

    await expect(singleNodeQuery.queryFn()).resolves.toMatchObject({
      status: TransactionStatus.REGISTERED,
      amount: 1,
      fee: 0.5
    })
  })

  it('rejects a signed ADM transfer between two unrelated third-party accounts', async () => {
    const unrelatedTransaction = {
      id: 'unrelated-adm-tx',
      senderId: 'U111111111',
      recipientId: 'U222222222',
      height: 42,
      confirmations: 3,
      isInclusionCorroborated: true,
      amount: 100_000_000,
      fee: 50_000_000
    }
    vi.mocked(admApi.getTransaction).mockResolvedValueOnce(unrelatedTransaction as any)
    vi.mocked(admApi.decodeTransaction).mockReturnValueOnce(unrelatedTransaction as any)

    useAdmTransactionQuery('unrelated-adm-tx')
    const query = useQueryMock.mock.calls[0]?.[0]

    await expect(query.queryFn()).rejects.toThrow('does not belong to the current account')
  })

  it('keeps asking about an included transfer until a second node confirms it', () => {
    useAdmTransactionQuery('adm-tx-id')
    const { refetchInterval } = useQueryMock.mock.calls[0][0]
    const included = { id: 'adm-tx-id', status: 'REGISTERED', height: 42, confirmations: 3 }
    const ask = (data: object, dataUpdateCount: number) =>
      refetchInterval({ state: { status: 'success', data, dataUpdateCount } })

    expect(ask(included, 1)).toBe(4321)
    // The usual schedule gives up by now. The second node may come online later.
    expect(ask(included, 10)).toBe(60_000)
  })
})
