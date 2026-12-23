// @vitest-environment node

import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'

import { afterEach, describe, expect, it, vi } from 'vitest'

import handler, { isAllowedHost } from './csp-report'

function createResponse() {
  return {
    body: undefined,
    headers: {},
    statusCode: 200,
    setHeader(name, value) {
      this.headers[name] = value
      return this
    },
    status(statusCode) {
      this.statusCode = statusCode
      return this
    },
    json(body) {
      this.body = body
      return this
    },
    end() {
      return this
    }
  }
}

function createRequest({ body, host = 'preview.adamant-team.vercel.app' } = {}) {
  return {
    body,
    headers: { host, 'user-agent': 'csp-report-test' },
    method: 'POST'
  }
}

describe('CSP report endpoint', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('accepts only the expected Vercel domain boundary', () => {
    expect(isAllowedHost('adamant-team.vercel.app')).toBe(true)
    expect(isAllowedHost('preview.adamant-team.vercel.app')).toBe(true)
    expect(isAllowedHost('adamant-im-git-branch-adamant-team.vercel.app')).toBe(true)
    expect(isAllowedHost('notadamant-team.vercel.app')).toBe(false)
  })

  it('accepts reports from every host that vercel.json asks to report', () => {
    const { headers: rules } = JSON.parse(
      readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')
    )
    const reportingHosts = rules
      .filter((rule) =>
        rule.headers.some(({ value }) => value.includes('report-uri /api/csp-report'))
      )
      .flatMap((rule) => rule.has ?? [])

    expect(reportingHosts.length).toBeGreaterThan(0)
    for (const { type, value } of reportingHosts) {
      expect(type).toBe('host')
      expect(
        isAllowedHost(typeof value === 'string' ? value : `adamant-im-git-dev-${value.suf}`)
      ).toBe(true)
    }
  })

  it('parses a raw application/csp-report request stream', async () => {
    const report = JSON.stringify({
      'csp-report': {
        'document-uri': 'https://preview.adamant-team.vercel.app/',
        'violated-directive': 'script-src',
        'blocked-uri': 'eval'
      }
    })
    const request = Readable.from([report])
    request.body = undefined
    request.headers = {
      host: 'preview.adamant-team.vercel.app',
      'content-type': 'application/csp-report',
      'user-agent': 'csp-report-test'
    }
    request.method = 'POST'
    const response = createResponse()
    const stdoutWrite = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)

    await handler(request, response)

    expect(response.statusCode).toBe(204)
    expect(stdoutWrite).toHaveBeenCalledTimes(1)
    expect(JSON.parse(stdoutWrite.mock.calls[0][0])).toMatchObject({
      event: 'csp-violation',
      count: 1,
      violations: [{ violatedDirective: 'script-src', blockedUri: 'eval' }]
    })
  })

  it('rejects an empty or malformed report instead of logging count zero', async () => {
    const response = createResponse()

    await handler(createRequest({ body: {} }), response)

    expect(response.statusCode).toBe(400)
    expect(response.body).toEqual({ error: 'Invalid CSP report payload' })
  })

  it('rejects oversized parsed payloads', async () => {
    const response = createResponse()

    await handler(createRequest({ body: 'x'.repeat(64_001) }), response)

    expect(response.statusCode).toBe(413)
    expect(response.body).toEqual({ error: 'Payload Too Large' })
  })

  it('redacts private chat and transaction routes in document-uri, source-file, blocked-uri, and relative paths', async () => {
    const stdoutWrite = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const response = createResponse()

    await handler(
      createRequest({
        body: {
          'csp-report': {
            'document-uri': 'https://dev.adamant.im/chats/U1234567890123456789?foo=bar',
            'source-file': 'https://dev.adamant.im/chats/U1234567890123456789',
            'blocked-uri': 'https://dev.adamant.im/transactions/ADM/987654321',
            'violated-directive': 'script-src'
          }
        }
      }),
      response
    )

    expect(response.statusCode).toBe(204)
    const logged = stdoutWrite.mock.calls[0][0]
    expect(logged).not.toContain('U1234567890123456789')
    expect(logged).not.toContain('987654321')
    expect(JSON.parse(logged).violations[0]).toMatchObject({
      documentUri: 'https://dev.adamant.im',
      sourceFile: 'https://dev.adamant.im',
      blockedUri: 'https://dev.adamant.im'
    })

    // Relative chat paths are dropped while allowlisted static bundle asset paths are preserved
    stdoutWrite.mockClear()
    const response2 = createResponse()
    await handler(
      createRequest({
        body: {
          'csp-report': {
            'document-uri': 'https://dev.adamant.im/chats/U1234567890123456789',
            'source-file': 'https://dev.adamant.im/assets/index-AbC123.js',
            'blocked-uri': '/chats/U9999999999999999999',
            'violated-directive': 'script-src'
          }
        }
      }),
      response2
    )
    const logged2 = stdoutWrite.mock.calls[0][0]
    expect(logged2).not.toContain('U9999999999999999999')
    expect(JSON.parse(logged2).violations[0]).toMatchObject({
      sourceFile: 'https://dev.adamant.im/assets/index-AbC123.js',
      blockedUri: null
    })
  })
})
