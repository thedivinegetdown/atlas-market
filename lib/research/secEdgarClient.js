import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { isVerifiedArchiveFiling } from './fundamentalIssuerRegistry.js'

export const SEC_EDGAR_BASE_URL = 'https://data.sec.gov'
export const SEC_ARCHIVES_BASE_URL = 'https://www.sec.gov/Archives/edgar/data'

const DEFAULT_TIMEOUT_MS = 5_000
const DEFAULT_MAX_RESPONSE_BYTES = 12 * 1024 * 1024
const DEFAULT_PACING_MS = 200
const DEFAULT_RATE_LIMIT_SECONDS = 60
export const SEC_SOURCE_CACHE_TTL_MS = 6 * 60 * 60 * 1_000
const ENDPOINTS = Object.freeze({
  submissions: (cik) => `/submissions/CIK${cik}.json`,
  companyFacts: (cik) => `/api/xbrl/companyfacts/CIK${cik}.json`,
})
const SUPPORTED_FILING_FORMS = new Set(['10-K', '10-K/A', '10-Q', '10-Q/A'])

const failure = (code, details = {}) => Object.freeze({ ok: false, code, ...details })
const validCik = (value) => /^\d{10}$/.test(String(value ?? ''))

export function isSecIdentifyingUserAgent(value) {
  const normalized = String(value ?? '').trim()
  return normalized.length >= 10 && normalized.length <= 200
    && /^[A-Za-z0-9][A-Za-z0-9 ._/-]+\s+[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
}

function retryAfterSeconds(response, requestedAt) {
  const raw = response?.headers?.get?.('retry-after')
  if (/^\d+$/.test(raw ?? '') && Number.isSafeInteger(Number(raw))) return Number(raw)
  const seconds = Math.ceil((Date.parse(raw) - requestedAt) / 1_000)
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null
}

function cacheKey(kind, cik) {
  return `${kind}:${cik}`
}

function filingDocumentUrl(identity = {}, filing = {}, verifiedRecent = false) {
  const cik = String(identity?.cik ?? '')
  const accessionNumber = String(filing?.accessionNumber ?? '')
  const primaryDocument = String(filing?.primaryDocument ?? '')
  const form = String(filing?.form ?? '').toUpperCase()
  if (!validCik(cik) || !/^\d{10}-\d{2}-\d{6}$/.test(accessionNumber)
    || !SUPPORTED_FILING_FORMS.has(form)
    || !/^[A-Za-z0-9][A-Za-z0-9_.-]*\.html?$/i.test(primaryDocument) || primaryDocument.includes('..')) return null
  if (accessionNumber.slice(0, 10) !== cik && !verifiedRecent && !isVerifiedArchiveFiling({ cik, accessionNumber, form, primaryDocument })) return null
  return `${SEC_ARCHIVES_BASE_URL}/${String(Number(cik))}/${accessionNumber.replaceAll('-', '')}/${primaryDocument}`
}

export function buildSecFilingDocumentUrl(identity, filing, submissionEvidence, at) {
  return filingDocumentUrl(identity, filing, verifiedRecentFiling(identity, filing, submissionEvidence, Date.parse(at), SEC_SOURCE_CACHE_TTL_MS))
}

// A third-party filing agent may appear in the accession prefix. The issuer's
// own fresh SEC submissions response must contain the exact filing tuple.
function verifiedRecentFiling(identity, filing, evidence, now, ttl) {
  const retrievedAt = Date.parse(evidence?.retrievedAt)
  if (!validCik(identity?.cik) || !evidence?.ok || !Number.isFinite(now) || !Number.isFinite(retrievedAt) || now < retrievedAt || now - retrievedAt > ttl
    || evidence.sourceUrl !== `${SEC_EDGAR_BASE_URL}${ENDPOINTS.submissions(identity.cik)}`) return false
  const submission = evidence.data
  const normalize = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (String(submission?.cik ?? '').padStart(10, '0') !== identity.cik
    || ![identity.issuer, ...(identity.verifiedFilingNames ?? []).map(entry => entry.name)].some(name => normalize(name) && normalize(name) === normalize(submission.name))) return false
  const tickerIndex = Array.isArray(submission.tickers) ? submission.tickers.indexOf(identity.tickers?.[0]) : -1
  if (tickerIndex < 0 || (identity.exchange && submission.exchanges?.[tickerIndex] !== identity.exchange)) return false
  const recent = submission.filings?.recent
  if (!Array.isArray(recent?.accessionNumber) || !filing?.filed || !filing?.reportDate) return false
  if (recent.accessionNumber.filter(value => value === filing.accessionNumber).length !== 1) return false
  const index = recent.accessionNumber.indexOf(filing.accessionNumber)
  return index >= 0 && recent.form?.[index] === filing.form && recent.primaryDocument?.[index] === filing.primaryDocument
    && recent.filingDate?.[index] === filing.filed && recent.reportDate?.[index] === filing.reportDate
}
async function readBoundedText(response, maxResponseBytes, controller) {
  const declaredLength = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) return { tooLarge: true, text: null }
  if (!response.body?.getReader) {
    const text = await response.text()
    return Buffer.byteLength(text, 'utf8') > maxResponseBytes ? { tooLarge: true, text: null } : { tooLarge: false, text }
  }
  const reader = response.body.getReader()
  const chunks = []
  let bytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maxResponseBytes) {
      controller.abort()
      await reader.cancel().catch(() => undefined)
      return { tooLarge: true, text: null }
    }
    chunks.push(Buffer.from(value))
  }
  return { tooLarge: false, text: Buffer.concat(chunks).toString('utf8') }
}

export function createSecEdgarClient({
  userAgent = process.env.SEC_USER_AGENT,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  pacingMs = DEFAULT_PACING_MS,
  cacheTtlMs = SEC_SOURCE_CACHE_TTL_MS,
  now = () => Date.now(),
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  cache = new Map(),
} = {}) {
  let lastRequestAt = 0
  let rateLimitedUntil = 0
  let pacingTail = Promise.resolve()

  function rateLimited(response, sourceUrl) {
    const requestedAt = now()
    const delay = retryAfterSeconds(response, requestedAt) || DEFAULT_RATE_LIMIT_SECONDS
    rateLimitedUntil = Math.max(rateLimitedUntil, requestedAt + delay * 1_000)
    return failure('sec_rate_limited', { retryAfterSeconds: delay, sourceUrl })
  }

  function cooldown() {
    const remaining = Math.ceil((rateLimitedUntil - now()) / 1_000)
    return remaining > 0 ? failure('sec_rate_limited', { retryAfterSeconds: remaining }) : null
  }

  async function pace() {
    const wait = Math.max(0, pacingMs - (now() - lastRequestAt))
    if (wait) await sleep(wait)
    lastRequestAt = now()
  }

  function scheduledPace() {
    const next = pacingTail.then(pace, pace)
    pacingTail = next.catch(() => undefined)
    return next
  }

  async function readEndpoint(kind, cik) {
    if (!isSecIdentifyingUserAgent(userAgent)) return failure('sec_user_agent_unconfigured')
    if (!validCik(cik) || !ENDPOINTS[kind]) return failure('sec_identity_invalid')
    if (typeof fetchImpl !== 'function') return failure('sec_transport_unavailable')

    const key = cacheKey(kind, cik)
    const cached = cache.get(key)
    if (cached && now() - cached.cachedAt <= cacheTtlMs) {
      return Object.freeze({ ...cached.result, cache: 'HIT' })
    }

    const deferred = cooldown()
    if (deferred) return deferred
    await scheduledPace()
    const queued = cooldown()
    if (queued) return queued
    const url = `${SEC_EDGAR_BASE_URL}${ENDPOINTS[kind](cik)}`
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': userAgent },
        redirect: 'error',
        signal: controller.signal,
      })
      if (response.status === 429) return rateLimited(response, url)
      if (!response.ok) return failure('sec_response_unavailable', { httpStatus: response.status, sourceUrl: url })
      const bounded = await readBoundedText(response, maxResponseBytes, controller)
      if (bounded.tooLarge) return failure('sec_response_too_large', { sourceUrl: url })
      let data
      try { data = JSON.parse(bounded.text) } catch { return failure('sec_response_malformed', { sourceUrl: url }) }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return failure('sec_response_malformed', { sourceUrl: url })
      const result = Object.freeze({ ok: true, data, sourceUrl: url, retrievedAt: new Date(now()).toISOString(), cache: 'MISS' })
      cache.set(key, { cachedAt: now(), result })
      while (cache.size > 8) cache.delete(cache.keys().next().value)
      return result
    } catch (error) {
      return failure(error?.name === 'AbortError' ? 'sec_timeout' : 'sec_request_failed', { sourceUrl: url })
    } finally {
      clearTimeout(timeout)
    }
  }

  async function readFilingDocument(identity, filing) {
    if (!isSecIdentifyingUserAgent(userAgent)) return failure('sec_user_agent_unconfigured')
    const url = filingDocumentUrl(identity, filing, verifiedRecentFiling(identity, filing, cache.get(cacheKey('submissions', identity?.cik))?.result, now(), cacheTtlMs))
    if (!url) return failure('sec_filing_identity_invalid')
    if (typeof fetchImpl !== 'function') return failure('sec_transport_unavailable')
    const key = `filing:${identity.cik}:${filing.accessionNumber}:${filing.primaryDocument}`
    const cached = cache.get(key)
    if (cached && now() - cached.cachedAt <= cacheTtlMs) return Object.freeze({ ...cached.result, cache: 'HIT' })

    const deferred = cooldown()
    if (deferred) return deferred
    await scheduledPace()
    const queued = cooldown()
    if (queued) return queued
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'text/html, application/xhtml+xml', 'user-agent': userAgent },
        redirect: 'error',
        signal: controller.signal,
      })
      if (response.status === 429) return rateLimited(response, url)
      if (!response.ok) return failure('sec_response_unavailable', { httpStatus: response.status, sourceUrl: url })
      const bounded = await readBoundedText(response, maxResponseBytes, controller)
      if (bounded.tooLarge) return failure('sec_response_too_large', { sourceUrl: url })
      if (!bounded.text || !/<(?:html|body|div|p|span|table|document)\b/i.test(bounded.text)) return failure('sec_filing_response_malformed', { sourceUrl: url })
      const result = Object.freeze({ ok: true, text: bounded.text, sourceUrl: url, retrievedAt: new Date(now()).toISOString(), cache: 'MISS' })
      cache.set(key, { cachedAt: now(), result })
      while (cache.size > 8) cache.delete(cache.keys().next().value)
      return result
    } catch (error) {
      return failure(error?.name === 'AbortError' ? 'sec_timeout' : 'sec_request_failed', { sourceUrl: url })
    } finally {
      clearTimeout(timeout)
    }
  }

  return {
    async readIssuer(identity = {}, { includeSourceDigest = false } = {}) {
      if (!validCik(identity.cik)) return { submissions: failure('sec_identity_invalid'), companyFacts: failure('sec_identity_invalid') }
      const submissions = await readEndpoint('submissions', identity.cik)
      if (submissions.code === 'sec_rate_limited') {
        return { submissions, companyFacts: failure('sec_rate_limited_without_retry') }
      }
      const companyFacts = await readEndpoint('companyFacts', identity.cik)
      if (!includeSourceDigest) return { submissions, companyFacts }
      const withDigest = result => result.ok
        ? { ...result, sourceDigest: createHash('sha256').update(JSON.stringify(result.data)).digest('hex') }
        : result
      return { submissions: withDigest(submissions), companyFacts: withDigest(companyFacts) }
    },
    readFilingDocument,
  }
}
