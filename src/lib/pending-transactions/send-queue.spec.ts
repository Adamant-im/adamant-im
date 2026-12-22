import { describe, expect, it, vi } from 'vitest'
import { runInSendQueue } from './send-queue'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })

  return { promise, resolve, reject }
}

const flush = () => new Promise((resolve) => setTimeout(resolve))

describe('runInSendQueue', () => {
  it('starts the next transfer of an account after the previous one is over', async () => {
    const first = deferred<string>()
    const second = vi.fn(async () => 'second')

    const firstResult = runInSendQueue('ETH:0xAB', () => first.promise)
    // Checksummed and lowercase addresses are the same account
    const secondResult = runInSendQueue('ETH:0xab', second)
    await flush()
    expect(second).not.toHaveBeenCalled()

    first.resolve('first')
    await expect(firstResult).resolves.toBe('first')
    await expect(secondResult).resolves.toBe('second')
  })

  it('goes on after a failed transfer', async () => {
    const first = deferred<string>()
    const firstResult = runInSendQueue('ETH:0xab', () => first.promise)
    const secondResult = runInSendQueue('ETH:0xab', async () => 'second')

    first.reject(new Error('rejected'))
    await expect(firstResult).rejects.toThrow('rejected')
    await expect(secondResult).resolves.toBe('second')
  })

  it('does not hold transfers of another account', async () => {
    const first = deferred<string>()
    const firstResult = runInSendQueue('ETH:0xab', () => first.promise)

    await expect(runInSendQueue('BTC:bc1', async () => 'other')).resolves.toBe('other')
    first.resolve('first')
    await firstResult
  })
})
