import { isErc20, type CryptoSymbol } from '@/lib/constants'

/** Type of the nodes a coin works with, as in `store.getters['nodes/eth']`. Tokens use ETH nodes */
export const getCoinNodeType = (crypto: string): string =>
  isErc20(crypto as CryptoSymbol) ? 'eth' : crypto.toLowerCase()
