import config from '@/config'
import type { NodeInfo } from '@/types/wallets'
import { DashClient, MAX_DASH_HISTORY_TX_IDS, MAX_DASH_RPC_BATCH_SIZE } from './DashClient'

const endpoints = config.dash.nodes.list as NodeInfo[]

export const dash = new DashClient(endpoints)

export { MAX_DASH_HISTORY_TX_IDS, MAX_DASH_RPC_BATCH_SIZE }
export default dash
