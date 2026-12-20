import { afterEach, describe, expect, it, vi } from 'vitest'
import { AdmNode } from '../adm/AdmNode'

describe('AdmNode#updateURL', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('recomputes wsPortNeeded when switching from HTTPS domain to HTTP alt_ip and back', () => {
    const node = new AdmNode({
      url: 'https://lake.adamant.im',
      alt_ip: 'http://46.4.37.157:36666'
    })

    expect(node.wsProtocol).toBe('wss:')
    expect(node.wsPortNeeded).toBe(false)

    node.preferDomain = false
    node.updateURL()

    expect(node.protocol).toBe('http:')
    expect(node.hostname).toBe('46.4.37.157')
    expect(node.port).toBe('36666')
    expect(node.wsProtocol).toBe('ws:')
    expect(node.wsPortNeeded).toBe(true)

    node.preferDomain = true
    node.updateURL()

    expect(node.protocol).toBe('https:')
    expect(node.hostname).toBe('lake.adamant.im')
    expect(node.wsProtocol).toBe('wss:')
    expect(node.wsPortNeeded).toBe(false)
  })

  it('sets wsPortNeeded to true after domain failure falls back to HTTP alt_ip during healthcheck', async () => {
    const node = new AdmNode({
      url: 'https://bid.adamant.im',
      alt_ip: 'http://159.69.31.136:36666'
    })
    node.active = true
    node.healthcheckCount = 0

    vi.spyOn(node, 'request').mockImplementation(async () => {
      if (node.preferDomain) {
        throw new Error('domain unreachable')
      }

      return {
        success: true,
        version: { version: '0.10.0' },
        network: { height: 100 },
        wsClient: { enabled: true, port: 36668 }
      }
    })

    await node.startHealthcheck()
    clearTimeout(node.timer)

    expect(node.online).toBe(true)
    expect(node.preferDomain).toBe(false)
    expect(node.hostname).toBe('159.69.31.136')
    expect(node.wsProtocol).toBe('ws:')
    expect(node.wsPort).toBe('36668')
    expect(node.wsPortNeeded).toBe(true)
  })

  it('keeps wsPortNeeded false for onion HTTP nodes and HTTPS proxies', () => {
    const onionNode = new AdmNode({
      url: 'http://fqjcvsibnbwhlwxndzqzziapiwoidgn24avfiauu4wo2fc3yyiy2qcid.onion'
    })
    const proxyNode = new AdmNode({
      url: 'https://sunshine.bbry.org'
    })

    expect(onionNode.wsProtocol).toBe('ws:')
    expect(onionNode.wsPortNeeded).toBe(false)
    expect(proxyNode.wsProtocol).toBe('wss:')
    expect(proxyNode.wsPortNeeded).toBe(false)
  })
})
