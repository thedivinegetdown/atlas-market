import { describe, expect, it, vi } from 'vitest'
import { createFinancialRevalidationService, readFinancialRevalidation } from '../lib/discovery/financialRevalidationService.js'
import { FINANCIAL_VERIFICATION_VERSION } from '../lib/discovery/financialRevalidationRepository.js'
import { withFinancialRevalidation } from '../lib/discovery/financialRevalidationContract.js'
import { buildInvestmentOpportunityBriefing, selectPriceableResearch } from '../lib/discovery/investmentOpportunityBriefing.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { createSecEdgarClient } from '../lib/research/secEdgarClient.js'
import { createLongTermOpportunityQuotesHandler } from '../netlify/functions/long-term-opportunity-quotes.js'
import { createLongTermDiscoveryJobsHandler } from '../netlify/functions/long-term-discovery-jobs.js'
import { sourceWithCompensation, gaap } from './fixtures/comparativeResearchFixtures.js'
import { retainedScreenFixture } from './fixtures/opportunityQuoteFixtures.js'

const scope = { organizationId: 'org-a', userId: 'owner-a', teamWorkspaceId: null }
const monday = '2026-12-28T15:10:00Z'
const tuesday = '2026-12-29T15:10:00Z'
const wednesday = '2026-12-30T16:11:00Z'
const thursday = '2026-12-31T16:11:00Z'
const saturday = '2027-01-02T16:11:00Z'
const userAgent = 'Atlas Fixture local@example.invalid'
const approval = { reference: 'existing-weekly-fixture', expiresAt: '2027-01-03T05:00:00Z',
  providerAllowance: { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 2, secPerDay: 220 } }

function fixture() {
  const results = retainedScreenFixture()
  const run = { runId: 'fixture-week', status: 'completed', cycle: { results } }
  const original = structuredClone(run)
  const raw = sourceWithCompensation('AAPL', '3571')
  let time = Date.parse(tuesday)
  let gate = false
  let responseCode = 200
  const clock = () => new Date(time).toISOString()
  const advance = value => { time = Date.parse(value) }
  const fetchImpl = vi.fn(async address => {
    const path = new URL(address).pathname
    if (responseCode !== 200) return Response.json({}, { status: responseCode, headers: { 'retry-after': '120' } })
    if (path === '/submissions/CIK0000320193.json') return Response.json(raw.submissions.data)
    if (path === '/api/xbrl/companyfacts/CIK0000320193.json') return Response.json(raw.companyFacts.data)
    throw Error('An unexpected endpoint was requested')
  })
  const storeRows = []
  const store = {
    list: async tenant => storeRows.filter(row => row.organizationId === tenant.organizationId && row.userId === tenant.userId).slice(-1),
    append: async (tenant, receipt) => {
      storeRows.push({ ...structuredClone(receipt), ...tenant, version: FINANCIAL_VERIFICATION_VERSION })
      return true
    },
  }
  const jobs = {
    ready: async () => true, get: async () => run, weeklyAuthorization: vi.fn(async () => true),
    acquireGate: vi.fn(async () => { if (gate) return null; gate = true; return 'lease' }),
    gateCurrent: vi.fn(async () => gate),
    releaseGate: vi.fn(async () => { gate = false }),
  }
  const reserve = vi.fn(async () => ({ allowed: true }))
  const recordCooldown = vi.fn(async () => true)
  const readScreeningPacket = vi.fn((...args) => createFundamentalEvidenceService({ clock, secClient: createSecEdgarClient({
    userAgent, fetchImpl, now: () => time, sleep: async milliseconds => { time += milliseconds },
  }) }).readScreeningPacket(...args))
  const recheck = createFinancialRevalidationService({ jobs, store, approval, reserve, recordCooldown, clock,
    fundamentalService: { readScreeningPacket } })
  const start = (symbol = 'AAPL') => recheck({ scope, run, symbol })
  const overlay = async () => withFinancialRevalidation(results, await readFinancialRevalidation(store, scope))
  return { raw, run, original, results, jobs, store, storeRows, reserve, recordCooldown, readScreeningPacket, fetchImpl,
    clock, advance, start, overlay, fail: status => { responseCode = status } }
}

describe('single issuer financial evidence revalidation', () => {
  it('restores Tuesday valuation qualification independently of an expired or missing market quote', async () => {
    const flow = fixture()
    expect(selectPriceableResearch(flow.results, Date.parse(monday))).toHaveLength(5)
    expect(selectPriceableResearch(flow.results, Date.parse(tuesday))).toHaveLength(0)
    expect(await flow.start()).toMatchObject({ status: 'VERIFIED_RECALCULATED', reservedSecRequests: 2, quoteRequests: 0 })
    expect(flow.fetchImpl).toHaveBeenCalledTimes(2)
    const [receipt] = flow.storeRows
    expect(receipt).toMatchObject({ symbol: 'AAPL', cik: '0000320193', organizationId: scope.organizationId,
      annual: { form: '10-K' }, quarterly: { form: '10-Q' }, sources: {
        submissions: { retrievedAt: new Date(tuesday).toISOString(), digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
        companyFacts: { retrievedAt: '2026-12-29T15:10:00.200Z', digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
      } })
    expect(Date.parse(receipt.verifiedAt) - Date.parse(receipt.sources.submissions.retrievedAt)).toBe(200)
    expect(Date.parse(receipt.expiresAt) - Date.parse(receipt.sources.submissions.retrievedAt)).toBeLessThanOrEqual(6 * 3600_000)
    const persisted = await flow.overlay()
    expect(selectPriceableResearch(persisted, Date.parse(flow.clock())).map(item => item.candidate.symbol)).toEqual(['AAPL'])
    const stale = { symbol: 'AAPL', price: 80, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
      provenance: { provider: 'synthetic', dataStatus: 'LIVE', fallbackUsed: false, observedAt: monday } }
    const briefing = buildInvestmentOpportunityBriefing({ results: persisted, quotes: [stale], now: Date.parse(flow.clock()) })
    expect(briefing).toMatchObject({ eligibleCount: 1, valuationQualified: 1, recommendationCount: 0 })
    expect(briefing.comparison.candidates.find(item => item.candidate.symbol === 'AAPL')).toMatchObject({ margin: null })
    expect(await flow.start()).toMatchObject({ status: 'ALREADY_CURRENT', reservedSecRequests: 0 })
    expect(flow.fetchImpl).toHaveBeenCalledTimes(2)
    expect(flow.run).toEqual(flow.original)
    expect((await readFinancialRevalidation(flow.store, { ...scope, organizationId: 'org-b' })).candidates).toEqual([])
    flow.advance(saturday)
    const weekend = buildInvestmentOpportunityBriefing({ results: await flow.overlay(), now: Date.parse(flow.clock()) })
    expect(weekend.eligibleCount).toBe(0)
    expect(weekend.previousResearch.find(item => item.candidate.symbol === 'AAPL')?.valuation).toBeTruthy()
  })

  it('re-verifies unchanged sources and detects revised facts under unchanged accessions', async () => {
    const flow = fixture()
    await flow.start()
    const [initial] = flow.storeRows
    flow.advance(wednesday)
    expect(await flow.start()).toMatchObject({ status: 'VERIFIED_UNCHANGED', reservedSecRequests: 2 })
    expect(flow.storeRows[1].financialEvidenceId).toBe(initial.financialEvidenceId)
    expect(flow.storeRows[1].verifiedAt).not.toBe(initial.verifiedAt)
    flow.advance(thursday)
    gaap(flow.raw).OperatingIncomeLoss.units.USD.find(point => point.form === '10-K').val += 100
    expect(await flow.start()).toMatchObject({ status: 'VERIFIED_RECALCULATED' })
    expect(flow.storeRows[2].annual).toEqual(initial.annual)
    expect(flow.storeRows[2].financialEvidenceId).not.toBe(initial.financialEvidenceId)
  })

  it('binds a new quarterly filing and withholds valuation after an annual amendment lacking aligned facts', async () => {
    const flow = fixture()
    await flow.start()
    const recent = flow.raw.submissions.data.filings.recent
    const add = (form, accessionNumber, reportDate, filingDate) => {
      const fields = { form, accessionNumber, reportDate, filingDate, primaryDocument: 'fixture-revised.htm' }
      for (const [field, value] of Object.entries(fields)) recent[field].push(value)
    }
    flow.advance(wednesday)
    add('10-Q', '0000320193-26-000099', '2026-12-28', '2026-12-29')
    expect((await flow.start()).status).toMatch(/^VERIFIED_/)
    expect(flow.storeRows[1].quarterly.accessionNumber).toBe('0000320193-26-000099')
    flow.advance(thursday)
    add('10-K/A', '0000320193-26-000100', flow.storeRows[0].annual.reportDate, '2026-12-30')
    expect(await flow.start()).toMatchObject({ status: 'VERIFIED_VALUATION_WITHHELD' })
    expect(flow.storeRows[2].annual.form).toBe('10-K/A')
    const briefing = buildInvestmentOpportunityBriefing({ results: await flow.overlay(), now: Date.parse(flow.clock()) })
    expect(briefing.eligibleCount).toBe(0)
    expect(briefing.previousResearch.find(item => item.candidate.symbol === 'AAPL')?.valuation).toBeTruthy()
    expect(flow.run).toEqual(flow.original)
  })

  it('withholds an out-of-date methodology and gives a later weekly record precedence', async () => {
    const flow = fixture()
    await flow.start()
    const receipt = flow.storeRows[0]
    receipt.modelFingerprint = 'prior-profile'
    const changed = await flow.overlay()
    expect(selectPriceableResearch(changed, Date.parse(flow.clock()))).toEqual([])
    expect(buildInvestmentOpportunityBriefing({ results: changed, now: Date.parse(flow.clock()) }).previousResearch
      .find(item => item.candidate.symbol === 'AAPL')?.valuation).toBeTruthy()
    const later = new Date(Date.parse(flow.clock()) + 1000).toISOString()
    flow.advance(later)
    const original = flow.results.top100.candidates[0]
    original.retrievedAt = later
    original.expiresAt = new Date(Date.parse(later) + 3600_000).toISOString()
    expect(selectPriceableResearch(await flow.overlay(), Date.parse(later))[0].candidate).toBe(original)
  })

  it('withholds acquisition after approval expiry and reuses a current withholding result', async () => {
    const flow = fixture()
    delete gaap(flow.raw).PaymentsToAcquirePropertyPlantAndEquipment
    expect(await flow.start()).toMatchObject({ status: 'VERIFIED_VALUATION_WITHHELD' })
    expect(await flow.start()).toMatchObject({ status: 'ALREADY_VERIFIED_UNQUALIFIED', reservedSecRequests: 0 })
    expect(flow.fetchImpl).toHaveBeenCalledTimes(2)
    flow.advance('2027-01-04T15:00:00Z')
    expect(await flow.start()).toMatchObject({ status: 'SEC_APPROVAL_REQUIRED', reservedSecRequests: 0 })
    expect(flow.fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('serializes duplicate requests and preserves the prior receipt after exhausted budget or provider failure', async () => {
    const flow = fixture()
    const results = await Promise.all([flow.start(), flow.start()])
    expect(results.map(result => result.status).sort()).toEqual(['REFRESH_IN_PROGRESS', 'VERIFIED_RECALCULATED'])
    expect(flow.fetchImpl).toHaveBeenCalledTimes(2)
    flow.advance(wednesday)
    flow.reserve.mockResolvedValueOnce({ allowed: false })
    expect(await flow.start()).toMatchObject({ status: 'SEC_BUDGET_UNAVAILABLE', reservedSecRequests: 0 })
    expect(flow.fetchImpl).toHaveBeenCalledTimes(2)
    flow.fail(429)
    expect(await flow.start()).toMatchObject({ status: 'SEC_RATE_LIMITED', reservedSecRequests: 2 })
    expect(flow.fetchImpl).toHaveBeenCalledTimes(3)
    expect(flow.recordCooldown).toHaveBeenCalledExactlyOnceWith(120)
    expect(flow.jobs.releaseGate.mock.lastCall[2]).toBe('2026-12-30T16:13:00.000Z')
    flow.fail(503)
    expect(await flow.start()).toMatchObject({ status: 'SEC_EVIDENCE_UNAVAILABLE', reservedSecRequests: 2 })
    expect(flow.storeRows).toHaveLength(1)
    expect(flow.run).toEqual(flow.original)
  })

  it('passes the same durable issuer evidence to quote evaluation and protects the refresh operation', async () => {
    const flow = fixture()
    await flow.start()
    const auth = { authProvider: { authenticate: async () => ({ ok: true, user: { id: scope.userId, status: 'active' },
      session: { id: 'session', userId: scope.userId, status: 'active', expiresAt: '2099-01-01T00:00:00Z', metadata: { localDevelopmentOnly: true } } }) },
    authorizationService: { assert: () => ({ allowed: true }) }, repositoryFactory: () => ({ end() {} }),
    organizationMembershipRepository: { getMembership: async () => ({ organizationId: scope.organizationId, userId: scope.userId, role: 'owner', status: 'active' }) } }
    const event = { httpMethod: 'POST', headers: { authorization: 'Bearer fixture', 'x-csrf-token': 'fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId: scope.organizationId, operation: 'evaluate-quotes' }) }
    const mockQuotes = vi.fn(async () => ({ ok: false, data: [] }))
    const quotes = createLongTermOpportunityQuotesHandler({ ...auth, clock: flow.clock, marketDataService: { getQuotes: mockQuotes },
      discoveryRepository: flow.jobs, revalidationRepository: flow.store, reserveCredits: async () => true })
    expect(JSON.parse((await quotes(event)).body).data.opportunityQuoteEvaluation.eligible).toEqual(['AAPL'])
    expect(mockQuotes.mock.calls[0][0]).toEqual(['AAPL'])

    const refresh = createLongTermDiscoveryJobsHandler({ ...auth, clock: flow.clock, discoveryRepository: { ...flow.jobs,
      readyRecurring: async () => true, readyNotifications: async () => false }, revalidationRepository: flow.store,
    env: { LIVE_BROKER_EXECUTION: 'NEVER', SEC_USER_AGENT: userAgent,
      ATLAS_DISCOVERY_APPROVAL: JSON.stringify({ enabled: true, weeklyRecurring: true, ...approval }) } })
    const request = { ...event, body: JSON.stringify({ organizationId: scope.organizationId, operation: 'revalidate-financial-evidence', symbol: 'AAPL' }) }
    expect((await refresh({ ...request, headers: { 'content-type': 'application/json' } })).statusCode).toBe(401)
    expect((await refresh({ ...request, headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' } })).statusCode).toBe(403)
    expect((await refresh({ ...request, body: JSON.stringify({ ...JSON.parse(request.body), organizationId: 'org-b' }) })).statusCode).toBe(403)
    expect((await refresh({ ...request, body: JSON.stringify({ ...JSON.parse(request.body), expiresAt: saturday }) })).statusCode).toBe(400)
    expect(JSON.parse((await refresh(request)).body).data.revalidation.status).toBe('ALREADY_CURRENT')
    expect(flow.fetchImpl).toHaveBeenCalledTimes(2)
  })
})
