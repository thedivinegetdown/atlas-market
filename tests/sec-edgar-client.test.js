import { describe, expect, it, vi } from 'vitest'
import { createSecEdgarClient, isSecIdentifyingUserAgent } from '../lib/research/secEdgarClient.js'
import { APPLE_IDENTITY, appleCompanyFactsFixture, appleSubmissionsFixture, jsonResponse } from './fixtures/secAppleFundamentalFixtures.js'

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
})
