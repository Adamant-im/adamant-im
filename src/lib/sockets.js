import { io } from 'socket.io-client'
import { Transactions } from '@/lib/constants'
import { parseValidWsPort } from '@/lib/nodes/adm/AdmNode'
import { logger } from '@/utils/devTools/logger'

const CHAT_TRANSACTION_TYPES = [Transactions.SEND, Transactions.CHAT_MESSAGE]

export function buildSafeSocketUrl(node) {
  if (!node || typeof node !== 'object') return null
  if (node.wsProtocol !== 'ws:' && node.wsProtocol !== 'wss:') return null
  if (typeof node.hostname !== 'string' || !node.hostname) return null

  try {
    const url = new URL(`${node.wsProtocol}//${node.hostname}`)

    if (node.wsPortNeeded) {
      const validPort = parseValidWsPort(node.wsPort)
      if (!validPort) return null
      url.port = validPort
    }

    if (
      url.protocol !== node.wsProtocol ||
      url.hostname !== node.hostname ||
      url.username ||
      url.password
    ) {
      return null
    }

    return url.origin
  } catch {
    return null
  }
}

/**
 * interface Events {
 *   [key: string]: Function[];
 * }
 */
export class EventEmitter {
  /**
   * @param {Events} events
   */
  constructor(events) {
    this.events = events || {}
  }

  /**
   * @param {string} event
   * @param {Function} cb
   */
  subscribe(event, cb) {
    ;(this.events[event] || (this.events[event] = [])).push(cb)

    return {
      unsubscribe: () =>
        this.events[event] && this.events[event].splice(this.events[event].indexOf(cb) >>> 0, 1)
    }
  }

  /**
   * @param {string} event
   * @param {any[]} args
   */
  emit(event, ...args) {
    ;(this.events[event] || []).forEach((fn) => fn(...args))
  }
}

export class SocketClient extends EventEmitter {
  adamantAddress = ''
  nodes = {}

  /**
   * The current node to which we are connected
   * @type {string}
   */
  currentNode = {}

  /**
   * Set true when chat messages are loaded
   * @type {boolean}
   */
  isSocketReady = false

  /**
   * Sync with store.state.options.useSocketConnection
   * @type {boolean}
   */
  isSocketEnabled = false

  /**
   * Sync with store.state.nodes.useFastest
   * @type {boolean}
   */
  useFastest = false

  interval = null

  /**
   * Interval to revise socket connection on fastest node update, on disconnect, etc.
   * @type {number}
   */
  REVISE_CONNECTION_TIMEOUT = 5000

  /**
   * Get random socket address.
   * @returns {string}
   */
  get socketNode() {
    const node = this.useFastest ? this.fastestNode : this.randomNode
    if (!node) return undefined

    const socketUrl = buildSafeSocketUrl(node)
    if (!socketUrl) return undefined

    node.socketAddress = socketUrl
    return node
  }

  get fastestNode() {
    const onlineNodes = this.nodes.filter(this.isActiveSocketNode)
    if (onlineNodes.length === 0) return undefined
    return onlineNodes.reduce((fastest, current) =>
      current.ping < fastest.ping ? current : fastest
    )
  }

  get randomNode() {
    const onlineNodes = this.nodes.filter(this.isActiveSocketNode)
    const index = Math.floor(Math.random() * onlineNodes.length)
    return onlineNodes[index]
  }

  get hasActiveNodes() {
    return Object.values(this.nodes).some(this.isActiveSocketNode)
  }

  get isOnline() {
    return this.connection && this.connection.connected
  }

  get isCurrentNodeActive() {
    return this.nodes.some(
      (node) => node.hostname === this.currentNode.hostname && this.isActiveSocketNode(node)
    )
  }

  /**
   * Update nodes statuses.
   * @param nodes
   */
  setNodes(nodes) {
    this.nodes = nodes
  }

  setAdamantAddress(address) {
    this.adamantAddress = address
  }

  setSocketReady(value) {
    this.isSocketReady = value
  }

  setSocketEnabled(value) {
    this.isSocketEnabled = value
    clearTimeout(this.interval)
    if (value) {
      this.reviseConnection()
    } else {
      this.disconnect()
    }
  }

  /**
   * @param {boolean} value
   */
  setUseFastest(value) {
    this.useFastest = value
  }

  /**
   * Subscribe to socket events.
   */
  subscribeToEvents() {
    if (this.connection) {
      this.connection.on('newTrans', (transaction) => {
        if (!transaction || typeof transaction !== 'object') return
        if (CHAT_TRANSACTION_TYPES.includes(transaction.type)) this.emit('newMessage', transaction)
      })
    }
  }

  /**
   * @param address ADAMANT address
   */
  init(address) {
    clearTimeout(this.interval)
    if (this.adamantAddress && this.adamantAddress !== address) {
      this.disconnect()
    }
    this.setAdamantAddress(address)
    this.setSocketReady(true)
    this.reviseConnection()
  }

  destroy() {
    clearTimeout(this.interval)
    this.interval = null
    this.setSocketReady(false)
    this.adamantAddress = ''
    this.disconnect()
  }

  connect(node) {
    logger.log('socket', 'info', `[Socket] Connecting to ${node.socketAddress}..`)
    this.connection = io(`${node.socketAddress}`, { reconnection: false, timeout: 5000 })

    this.connection.on('connect', () => {
      this.currentNode = node
      logger.log(
        'sockets',
        'info',
        `[Socket] Connected to ${node.socketAddress} and subscribed to transactions of ${this.adamantAddress}`
      )
      this.connection.emit('address', this.adamantAddress)
      this.connection.emit('types', CHAT_TRANSACTION_TYPES)
    })

    this.connection.on('disconnect', (reason) => {
      // if (reason === 'ping timeout' || reason === 'io server disconnect') {
      // if (reason != 'io client disconnect') {
      logger.log('socket', 'warn', '[Socket] Disconnected. Reason:', reason)
      // }
    })

    this.connection.on('connect_error', (err) => {
      logger.log('socket', 'warn', '[Socket] connect_error', err)
    })
  }

  disconnect() {
    const connection = this.connection
    this.connection = null
    this.currentNode = {}
    if (!connection) return
    if (typeof connection.removeAllListeners === 'function') {
      connection.removeAllListeners()
    }
    return connection.close()
  }

  reviseConnection() {
    if (!this.isSocketReady) return
    if (!this.isSocketEnabled) return
    if (!this.hasActiveNodes) {
      this.disconnect()
      logger.log('socket', 'warn', '[Socket]: No active nodes')
      this.interval = setTimeout(() => this.reviseConnection(), this.REVISE_CONNECTION_TIMEOUT)
      return
    }

    if (!this.isOnline || !this.isCurrentNodeActive) {
      const node = this.socketNode
      if (node?.socketAddress) {
        this.disconnect()
        this.connect(node)
        this.subscribeToEvents()
      }
    }
    this.interval = setTimeout(() => this.reviseConnection(), this.REVISE_CONNECTION_TIMEOUT)
  }

  /**
   * @param {Node} node
   */
  isActiveSocketNode(node) {
    return Boolean(
      node &&
      node.online &&
      node.active &&
      !node.outOfSync &&
      node.socketSupport &&
      node.hasMinNodeVersion &&
      node.hasSupportedProtocol &&
      (!node.wsPortNeeded || parseValidWsPort(node.wsPort) !== null)
    )
  }
}

export default new SocketClient()
