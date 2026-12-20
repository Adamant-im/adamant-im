type EthKeyRecord = {
  privateKey: string
  web3Account?: unknown
}

const ethKeyVault = new Map<string, EthKeyRecord>()

function normalizeAddressKey(address?: string): string {
  return typeof address === 'string' ? address.toLowerCase() : ''
}

export function setEthAccountSecrets(address: string | undefined, record: EthKeyRecord): void {
  const key = normalizeAddressKey(address)
  if (!key || !record.privateKey) return

  ethKeyVault.set(key, {
    privateKey: record.privateKey,
    web3Account: record.web3Account
  })
}

export function getEthPrivateKey(address?: string): string {
  const key = normalizeAddressKey(address)
  if (!key) return ''

  return ethKeyVault.get(key)?.privateKey ?? ''
}

export function getEthWeb3Account(address?: string): unknown {
  const key = normalizeAddressKey(address)
  if (!key) return undefined

  return ethKeyVault.get(key)?.web3Account
}

export function clearEthAccountSecrets(address?: string): void {
  if (address) {
    ethKeyVault.delete(normalizeAddressKey(address))
    return
  }

  ethKeyVault.clear()
}
