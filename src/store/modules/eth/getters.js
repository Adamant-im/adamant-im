import { toWei } from '@/lib/eth-utils'
import baseGetters from '../eth-base/eth-base-getters'
import { getEthPrivateKey, getEthWeb3Account } from '../eth-base/eth-key-vault'
import { CryptosInfo } from '@/lib/constants'

const DEFAULT_GAS_PRICE = toWei(CryptosInfo['ETH'].defaultGasPriceGwei, 'gwei')

export default {
  gasPrice(state) {
    return state.gasPrice || DEFAULT_GAS_PRICE
  },

  privateKey: (state) => getEthPrivateKey(state.address) || state.privateKey || '',

  web3Account: (state) => getEthWeb3Account(state.address) || state.web3Account,

  ...baseGetters
}
