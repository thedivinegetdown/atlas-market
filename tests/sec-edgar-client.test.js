import { describe, expect, it, vi } from 'vitest'
import { buildSecFilingDocumentUrl, createSecEdgarClient, isSecIdentifyingUserAgent } from '../lib/research/secEdgarClient.js'
import { getSupportedFundamentalIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { APPLE_IDENTITY, appleAnnualFilingHtmlFixture, appleCompanyFactsFixture, appleSubmissionsFixture, jsonResponse } from './fixtures/secAppleFundamentalFixtures.js'

const USER_AGENT = 'AtlasMarket/1.0 research@example.test'

describe('SEC EDGAR bounded acquisition', () => {
  it('requires an identifying User-Agent and fixed CIK-bound endpoints', async () => {
    expect(isSecIdentifyingUserAgent('Atlas')).toBe(false)
    const absent = await createSecEdgarClient({ userAgent: '', fetchImpl: vi.fn(), pacingMs: 0 }).readIssuer(APPLE_IDENTITY)
    expect(absent.submissions.code).toBe('sec_user_agent_unconfigured')
    const calls = []
    const fetchImpl = vi.fn(async (url, options) => {
      calls.push({ url, options })
      return jsonResponse(url.includes('/submissions/') ? appleSubmissionsFixture() : appleCompanyFactsFixture())
    })
    const result = await createSecEdgarClient({ userAgent: USER_AGENT, fetchImpl, pacingMs: 0, now: () => Date.parse('2025-05-10T12:00:00Z') }).readIssuer(APPLE_IDENTITY)
    expect(result.submissions.ok).toBe(true)
    expect(calls.map((call) => call.url)).toEqual([
      'https://data.sec.gov/submissions/CIK0000320193.json',
      'https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json',
    ])
    expect(calls.every((call) => call.options.headers['user-agent'] === USER_AGENT && call.options.redirect === 'error')).toBe(true)
  })

  it('paces requests conservatively and reuses bounded process-local raw cache', async () => {
    let current = 1000
    const sleeps = []
    const fetchImpl = vi.fn(async (url) => jsonResponse(url.includes('/submissions/') ? appleSubmissionsFixture() : appleCompanyFactsFixture()))
    const client = createSecEdgarClient({ userAgent: USER_AGENT, fetchImpl, pacingMs: 200, now: () => current, sleep: async (milliseconds) => { sleeps.push(milliseconds); current += milliseconds } })
    const first = await client.readIssuer(APPLE_IDENTITY)
    const second = await client.readIssuer(APPLE_IDENTITY)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(sleeps).toEqual([200])
    expect(first.companyFacts.cache).toBe('MISS')
    expect(second.submissions.cache).toBe('HIT')
  })

  it('fails closed for malformed and oversized responses', async () => {
    const malformed = await createSecEdgarClient({ userAgent: USER_AGENT, pacingMs: 0, fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '{bad' }) }).readIssuer(APPLE_IDENTITY)
    expect(malformed.submissions.code).toBe('sec_response_malformed')
    const oversized = await createSecEdgarClient({ userAgent: USER_AGENT, pacingMs: 0, maxResponseBytes: 5, fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => '100' }, text: async () => '{}' }) }).readIssuer(APPLE_IDENTITY)
    expect(oversized.submissions.code).toBe('sec_response_too_large')
    const cancel = vi.fn(async () => undefined)
    const streaming = await createSecEdgarClient({ userAgent: USER_AGENT, pacingMs: 0, maxResponseBytes: 5, fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => null }, body: { getReader: () => ({ read: vi.fn().mockResolvedValueOnce({ done: false, value: new Uint8Array(6) }), cancel }) } }) }).readIssuer(APPLE_IDENTITY)
    expect(streaming.submissions.code).toBe('sec_response_too_large')
    expect(cancel).toHaveBeenCalledTimes(2)
  })

  it('bounds timeouts and does not retry after SEC rate limiting', async () => {
    const timeoutFetch = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))))
    const timedOut = await createSecEdgarClient({ userAgent: USER_AGENT, fetchImpl: timeoutFetch, timeoutMs: 2, pacingMs: 0 }).readIssuer(APPLE_IDENTITY)
    expect(timedOut.submissions.code).toBe('sec_timeout')
    expect(timedOut.companyFacts.code).toBe('sec_timeout')
    const bodyTimeoutFetch = vi.fn(async (...request) => {
      const { signal } = request[1]
      return { ok: true, status: 200, headers: { get: () => null }, body: { getReader: () => ({ read: () => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))), cancel: vi.fn() }) } }
    })
    const bodyTimedOut = await createSecEdgarClient({ userAgent: USER_AGENT, fetchImpl: bodyTimeoutFetch, timeoutMs: 2, pacingMs: 0 }).readIssuer(APPLE_IDENTITY)
    expect(bodyTimedOut.submissions.code).toBe('sec_timeout')
    const limitedFetch = vi.fn(async () => ({ ok: false, status: 429, headers: { get: (name) => name === 'retry-after' ? '30' : null }, text: async () => '{}' }))
    const limited = await createSecEdgarClient({ userAgent: USER_AGENT, fetchImpl: limitedFetch, pacingMs: 0 }).readIssuer(APPLE_IDENTITY)
    expect(limited.submissions).toMatchObject({ code: 'sec_rate_limited', retryAfterSeconds: 30 })
    expect(limited.companyFacts.code).toBe('sec_rate_limited_without_retry')
    expect(limitedFetch).toHaveBeenCalledTimes(1)
  })

  it('honors a date Retry-After across issuers without delaying or retrying inside a request', async () => {
    let current = Date.parse('2025-05-10T12:00:00Z')
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 429,
      headers: { get: () => 'Sat, 10 May 2025 12:00:30 GMT' } }))
    const client = createSecEdgarClient({ userAgent: USER_AGENT, fetchImpl, pacingMs: 0, now: () => current })
    expect((await client.readIssuer(APPLE_IDENTITY)).submissions).toMatchObject({ retryAfterSeconds: 30 })
    current += 5_000
    const next = await client.readIssuer(getSupportedFundamentalIdentity('MSFT'))
    expect(next.submissions).toMatchObject({ code: 'sec_rate_limited', retryAfterSeconds: 25 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    current += 25_000
    fetchImpl.mockResolvedValue(jsonResponse({}))
    expect((await client.readIssuer(getSupportedFundamentalIdentity('MSFT'))).companyFacts.ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('acquires only a CIK-bound SEC filing document and caches the bounded response', async () => {
    const filing = { accessionNumber: '0000320193-24-000123', form: '10-K', primaryDocument: 'aapl-20240928.htm' }
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => appleAnnualFilingHtmlFixture() }))
    const client = createSecEdgarClient({ userAgent: USER_AGENT, fetchImpl, pacingMs: 0, now: () => Date.parse('2025-05-10T12:00:00Z') })
    const first = await client.readFilingDocument(APPLE_IDENTITY, filing)
    const second = await client.readFilingDocument(APPLE_IDENTITY, filing)
    expect(first).toMatchObject({ ok: true, cache: 'MISS', sourceUrl: 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm' })
    expect(second.cache).toBe('HIT')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ method: 'GET', redirect: 'error', headers: { accept: 'text/html, application/xhtml+xml', 'user-agent': USER_AGENT } })
  })

  it('rejects arbitrary paths, cross-issuer accessions and unsupported forms without transport', async () => {
    const fetchImpl = vi.fn()
    const client = createSecEdgarClient({ userAgent: USER_AGENT, fetchImpl, pacingMs: 0 })
    expect(buildSecFilingDocumentUrl(null, null)).toBeNull()
    expect((await client.readFilingDocument(APPLE_IDENTITY, null)).code).toBe('sec_filing_identity_invalid')
    expect(buildSecFilingDocumentUrl(APPLE_IDENTITY, { accessionNumber: '0000789019-24-000123', form: '10-K', primaryDocument: 'aapl.htm' })).toBeNull()
    expect((await client.readFilingDocument(APPLE_IDENTITY, { accessionNumber: '0000320193-24-000123', form: '10-K', primaryDocument: '../secret.htm' })).code).toBe('sec_filing_identity_invalid')
    expect((await client.readFilingDocument(APPLE_IDENTITY, { accessionNumber: '0000320193-24-000123', form: '8-K', primaryDocument: 'aapl.htm' })).code).toBe('sec_filing_identity_invalid')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('binds filing-agent accessions to the same issuer’s fresh SEC submissions tuple', async () => {
    const identity = { ...APPLE_IDENTITY, exchange: 'Nasdaq' }
    const filing = { accessionNumber: '0001628280-25-000123', form: '10-K', filed: '2024-11-01', reportDate: '2024-09-28', primaryDocument: 'aapl-20240928.htm' }
    const submissions = appleSubmissionsFixture()
    submissions.exchanges = ['Nasdaq']
    const recent = submissions.filings.recent
    const index = recent.form.indexOf('10-K')
    recent.accessionNumber[index] = filing.accessionNumber
    recent.primaryDocument[index] = filing.primaryDocument
    const fetchImpl = vi.fn(async url => url.includes('/submissions/') ? jsonResponse(submissions) : url.includes('/api/xbrl/') ? jsonResponse(appleCompanyFactsFixture()) : { ok: true, status: 200, headers: { get: () => null }, text: async () => appleAnnualFilingHtmlFixture() })
    let now = Date.parse('2025-05-10T12:00:00Z')
    const client = createSecEdgarClient({ userAgent: USER_AGENT, fetchImpl, pacingMs: 0, now: () => now, cacheTtlMs: 1000 })
    expect((await client.readFilingDocument(identity, filing)).code).toBe('sec_filing_identity_invalid')
    await client.readIssuer(identity)
    for (const candidate of [{ ...filing, primaryDocument: 'unverified.htm' }, { ...filing, reportDate: '2024-09-29' }, { ...filing, filed: '2024-11-02' }]) {
      expect((await client.readFilingDocument(identity, candidate)).code).toBe('sec_filing_identity_invalid')
    }
    expect((await client.readFilingDocument({ ...identity, exchange: 'NYSE' }, filing)).code).toBe('sec_filing_identity_invalid')
    expect(await client.readFilingDocument(identity, filing)).toMatchObject({ ok: true, sourceUrl: 'https://www.sec.gov/Archives/edgar/data/320193/000162828025000123/aapl-20240928.htm' })
    now += 1001
    expect((await client.readFilingDocument(identity, filing)).code).toBe('sec_filing_identity_invalid')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })
  it('accepts the verified Microsoft filing tuple while rejecting substitutions before transport', async () => {
    const identity = getSupportedFundamentalIdentity('MSFT')
    const filing = { accessionNumber: '0001193125-26-323660', form: '10-K', primaryDocument: 'msft-20260630.htm' }
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => appleAnnualFilingHtmlFixture() }))
    const client = createSecEdgarClient({ userAgent: USER_AGENT, fetchImpl, pacingMs: 0 })
    for (const candidate of [{ ...filing, accessionNumber: '0001193125-26-323661' }, { ...filing, form: '10-K/A' },
      { ...filing, primaryDocument: 'different.htm' }]) {
      expect((await client.readFilingDocument(identity, candidate)).code).toBe('sec_filing_identity_invalid')
    }
    expect((await client.readFilingDocument(APPLE_IDENTITY, filing)).code).toBe('sec_filing_identity_invalid')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(await client.readFilingDocument(identity, filing)).toMatchObject({ ok: true,
      sourceUrl: 'https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm' })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })
})
