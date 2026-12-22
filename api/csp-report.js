const MAX_PAYLOAD_SIZE_BYTES = 64_000
const MAX_VIOLATIONS_TO_LOG = 25
const MAX_FIELD_LENGTH = 256
const MAX_POLICY_LENGTH = 512

/**
 * @typedef {{
 *   headers: Record<string, string | string[] | undefined>,
 *   method?: string,
 *   body?: unknown
 * } & Partial<AsyncIterable<Buffer | Uint8Array | string>>} CspReportRequest
 */

/**
 * @typedef {Object} CspReportResponse
 * @property {(name: string, value: string) => void} setHeader
 * @property {(code: number) => { json: (body: unknown) => void, end: () => void }} status
 */

/**
 * @param {unknown} value
 * @param {number} [maxLength]
 * @returns {string | null}
 */
function sanitizeScalarString(value, maxLength = MAX_FIELD_LENGTH) {
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/[\r\n\0]+/g, ' ').trim()
  if (!cleaned) return null
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function sanitizeFiniteNumber(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0 || num > 10_000_000) return null
  return Math.trunc(num)
}

/**
 * Strips route paths (which can contain chat partner addresses like `/chats/U123...`),
 * query strings, and fragments from `document-uri`, retaining only the origin.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function redactDocumentUri(value) {
  const raw = sanitizeScalarString(value, 1024)
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin
    }
    return parsed.protocol
  } catch {
    return null
  }
}

const ALLOWLISTED_ASSET_PATH_RE = /^\/assets\/[A-Za-z0-9._-]+\.(?:js|mjs|css|wasm)$/
const CSP_KEYWORD_RE = /^[a-z][a-z0-9-]*$/i

/**
 * Redacts private route paths (such as `/chats/U123...` or `/transactions/...`) from
 * `blocked-uri` and `source-file`, keeping only:
 * - bare CSP keywords (e.g. `eval`, `inline`, `data`, `blob`)
 * - origins (and public static bundle asset paths under `/assets/*.{js,mjs,css,wasm}`)
 * - non-HTTP(S) scheme names (e.g. `data:`, `blob:`)
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function redactReportUri(value) {
  const raw = sanitizeScalarString(value, 1024)
  if (!raw) return null
  if (CSP_KEYWORD_RE.test(raw)) {
    return raw.slice(0, MAX_FIELD_LENGTH)
  }
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      if (ALLOWLISTED_ASSET_PATH_RE.test(parsed.pathname)) {
        return sanitizeScalarString(`${parsed.origin}${parsed.pathname}`, MAX_FIELD_LENGTH)
      }
      return parsed.origin
    }
    return parsed.protocol
  } catch {
    const pathOnly = raw.split(/[?#]/)[0]
    if (ALLOWLISTED_ASSET_PATH_RE.test(pathOnly)) {
      return sanitizeScalarString(pathOnly, MAX_FIELD_LENGTH)
    }
    return null
  }
}

/**
 * @param {unknown} host
 * @returns {boolean}
 */
export function isAllowedHost(host) {
  const normalizedHost = String(host).toLowerCase()

  return (
    normalizedHost === 'dev.adamant.im' ||
    normalizedHost === 'adamant-team.vercel.app' ||
    normalizedHost.endsWith('.adamant-team.vercel.app') ||
    normalizedHost.endsWith('-adamant-team.vercel.app')
  )
}

/**
 * @param {unknown} entry
 */
function normalizeReportEntry(entry) {
  if (!entry || typeof entry !== 'object') {
    return null
  }

  const record = /** @type {Record<string, unknown>} */ (entry)
  const candidate = record['csp-report'] ?? record.body ?? record

  if (!candidate || typeof candidate !== 'object') {
    return null
  }

  const report = /** @type {Record<string, unknown>} */ (candidate)
  const normalized = {
    documentUri: redactDocumentUri(
      report['document-uri'] ?? report.documentURI ?? report.documentUri
    ),
    violatedDirective: sanitizeScalarString(
      report['violated-directive'] ?? report.violatedDirective ?? report.effectiveDirective
    ),
    blockedUri: redactReportUri(report['blocked-uri'] ?? report.blockedURI ?? report.blockedUri),
    sourceFile: redactReportUri(report['source-file'] ?? report.sourceFile),
    lineNumber: sanitizeFiniteNumber(report['line-number'] ?? report.lineNumber),
    columnNumber: sanitizeFiniteNumber(report['column-number'] ?? report.columnNumber),
    disposition: sanitizeScalarString(report.disposition, 32),
    originalPolicy: sanitizeScalarString(
      report['original-policy'] ?? report.originalPolicy,
      MAX_POLICY_LENGTH
    )
  }

  return Object.values(normalized).some((value) => value !== null) ? normalized : null
}

/**
 * @param {unknown} body
 * @returns {unknown[]}
 */
function parseBody(body) {
  if (!body) {
    return []
  }

  if (Array.isArray(body)) {
    return body
  }

  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    const parsed = JSON.parse(body.toString())
    return Array.isArray(parsed) ? parsed : [parsed]
  }

  if (typeof body === 'object') {
    return [body]
  }

  return []
}

/**
 * @param {CspReportRequest} request
 * @returns {Promise<unknown>}
 */
async function readRequestBody(request) {
  if (request.body !== undefined) {
    return request.body
  }

  if (typeof request[Symbol.asyncIterator] !== 'function') {
    return undefined
  }

  /** @type {Buffer[]} */
  const chunks = []
  let totalSize = 0

  for await (const chunk of /** @type {AsyncIterable<Buffer | Uint8Array | string>} */ (
    /** @type {unknown} */ (request)
  )) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalSize += buffer.byteLength

    if (totalSize > MAX_PAYLOAD_SIZE_BYTES) {
      throw Object.assign(new Error('Payload Too Large'), { code: 'PAYLOAD_TOO_LARGE' })
    }

    chunks.push(buffer)
  }

  return Buffer.concat(chunks)
}

/**
 * @param {unknown} body
 * @returns {number}
 */
function getPayloadSize(body) {
  if (body === undefined || body === null) return 0
  if (Buffer.isBuffer(body)) return body.byteLength
  if (typeof body === 'string') return Buffer.byteLength(body, 'utf8')

  return Buffer.byteLength(JSON.stringify(body), 'utf8')
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isPayloadTooLargeError(error) {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    /** @type {{ code?: unknown }} */ (error).code === 'PAYLOAD_TOO_LARGE'
  )
}

/**
 * @param {CspReportRequest} request
 * @param {CspReportResponse} response
 */
export default async function handler(request, response) {
  const hostHeader = request.headers.host ?? ''
  const host = String(hostHeader).split(':')[0]

  if (!isAllowedHost(host)) {
    response.status(404).end()
    return
  }

  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    response.status(405).json({ error: 'Method Not Allowed' })
    return
  }

  let body

  try {
    body = await readRequestBody(request)
  } catch (error) {
    if (isPayloadTooLargeError(error)) {
      response.status(413).json({ error: 'Payload Too Large' })
      return
    }

    response.status(400).json({ error: 'Invalid CSP report payload' })
    return
  }

  try {
    if (getPayloadSize(body) > MAX_PAYLOAD_SIZE_BYTES) {
      response.status(413).json({ error: 'Payload Too Large' })
      return
    }
  } catch {
    response.status(400).json({ error: 'Invalid CSP report payload' })
    return
  }

  let reportEntries
  try {
    reportEntries = parseBody(body)
  } catch {
    response.status(400).json({ error: 'Invalid JSON payload' })
    return
  }

  const violations = reportEntries
    .map(normalizeReportEntry)
    .filter(Boolean)
    .slice(0, MAX_VIOLATIONS_TO_LOG)

  if (violations.length === 0) {
    response.status(400).json({ error: 'Invalid CSP report payload' })
    return
  }

  const payload = {
    event: 'csp-violation',
    host: sanitizeScalarString(host, 128),
    count: violations.length,
    violations
  }

  process.stdout.write(`${JSON.stringify(payload)}\n`)
  response.status(204).end()
}
