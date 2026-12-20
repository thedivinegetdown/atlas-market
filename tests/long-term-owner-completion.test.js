import { describe, expect, it, vi } from 'vitest'
import { compareLongTermCompanies } from '../lib/discovery/longTermCompanyComparison.js'
import { getLongTermQuoteDeadline } from '../lib/intelligence/longTermQuoteDeadline.js'
import { evaluateLongTermTotalReturn } from '../lib/intelligence/longTermTotalReturn.js'
import { createLongTermMonitoringScheduleRepository, runLongTermHoldingMonitorBatch } from '../lib/research/longTermMonitoringSchedule.js'
import { readLongTermMonitoringApproval } from '../lib/research/longTermMonitoringActivation.js'
import { runApprovedLongTermHoldingMonitor } from '../scripts/run-long-term-holding-monitor.mjs'
import { createInvestmentResearchRuntime, createInvestmentResearchUsageReservation } from '../lib/ai/investmentResearchRuntime.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { getFundamentalResearchIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { createAtlasAiProviderAdapter } from '../lib/ai/atlasAiGateway.js'

const NOW = '2026-11-29T19:00:00.000Z'

function company(symbol, { start = '2025-09-28', end = '2026-09-27', filed = '2026-11-01' } = {}) {
  const issuer = getFundamentalResearchIdentity(symbol)
  const accessionNumber = '0000000000-26-000001'
  const sourceUrl = `https://www.sec.gov/Archives/edgar/data/${Number(issuer.cik)}/000000000026000001/annual.htm`
  const filing = { reportDate: end, filed, accessionNumber, sourceUrl }
  const annual = { start, end, unit: 'USD', taxonomy: 'us-gaap', accessionNumber, sourceUrl, value: 1_000_000 }
  return { symbol, fundamentalEvidence: { symbol, issuer, identity: { valid: true }, status: 'AVAILABLE', freshness: { status: 'FRESH' },
    filings: { latest10K: filing }, metrics: { revenue: { periods: { annual } } },
    ratios: { operatingMargin: { ...annual, unit: 'percent', value: 20, sourceUrl } } },
  filingDocumentEvidence: { issuer, filing, sections: [{ key: 'riskFactors', title: 'Risk factors', text: 'Evidence excerpt', evidence: filing }] },
  valuation: { symbol, status: 'AVAILABLE', assumptionProfileVersion: getValuationAssumptions(symbol).version, intrinsicValueRange: { base: 200 } },
  priceEvidence: { symbol, price: 150, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
    provenance: { provider: 'fixture', asOf: NOW, dataStatus: 'LIVE', fallbackUsed: false } },
  decision: { symbol, price: { value: 150, asOf: NOW, source: 'fixture', mic: 'XNAS', currency: 'USD', dataStatus: 'LIVE', expiresAt: '2026-11-29T19:01:30Z' } } }
}

describe('comparable operating-company research', () => {
  it('includes aligned GAAP measures and cites disclosures and approved models', () => {
    const apple = company('AAPL')
    const microsoft = company('MSFT', { start: '2025-07-01', end: '2026-06-30', filed: '2026-07-29' })
    const result = compareLongTermCompanies([apple, microsoft], NOW)
    expect(result).toMatchObject({ basis: 'US_GAAP_OPERATING_COMPANY', metrics: ['operatingMargin'],
      companies: [{ symbol: 'AAPL', periodEnd: '2026-09-27', marginOfSafety: { value: 25 },
        disclosures: [{ excerpt: 'Evidence excerpt', sourceUrl: apple.fundamentalEvidence.filings.latest10K.sourceUrl }] },
      { symbol: 'MSFT', periodEnd: '2026-06-30', marginOfSafety: { value: 25 } }] })
    expect(compareLongTermCompanies([apple, microsoft], '2026-11-29T19:01:31Z').companies[0].marginOfSafety).toBeNull()
    microsoft.fundamentalEvidence.ratios.operatingMargin.unit = 'USD'
    expect(compareLongTermCompanies([apple, microsoft], NOW)).toBeNull()
  })

  it('rejects a different issuer, a mismatched filing period and an unqualified model for market comparison', () => {
    const microsoft = company('MSFT', { start: '2025-01-01', end: '2025-12-31', filed: '2026-01-30' })
    expect(compareLongTermCompanies([company('AAPL'), microsoft], NOW)).toBeNull()
    microsoft.fundamentalEvidence.issuer = getFundamentalResearchIdentity('AAPL')
    expect(compareLongTermCompanies([company('AAPL'), microsoft], NOW)).toBeNull()
    const apple = company('AAPL')
    apple.valuation.assumptionProfileVersion = 'unqualified'
    expect(compareLongTermCompanies([apple, company('MSFT')], NOW).companies[0].marginOfSafety).toBeNull()
  })

  it('keeps filed comparisons available while withholding a model comparison based on another quote', () => {
    const apple = company('AAPL')
    apple.decision.price.value = 151
    const comparison = compareLongTermCompanies([apple, company('MSFT')], NOW)
    expect(comparison).toMatchObject({ metrics: ['operatingMargin'], companies: [
      { symbol: 'AAPL', marginOfSafety: null }, { symbol: 'MSFT', marginOfSafety: { value: 25 } },
    ] })
  })

  it('withholds company comparisons when annual revenue has a conflicting filing source', () => {
    const apple = company('AAPL')
    apple.fundamentalEvidence.metrics.revenue.periods.annual.sourceUrl = company('MSFT').fundamentalEvidence.filings.latest10K.sourceUrl
    expect(compareLongTermCompanies([apple, company('MSFT')], NOW)).toBeNull()
  })
})

describe('coordinated quote deadlines', () => {
  it('uses the earliest required quote or account cutoff and fails closed for invalid component dates', () => {
    const decision = { price: { expiresAt: '2026-11-29T19:01:30Z' }, accountExpiresAt: '2026-11-29T19:00:45Z',
      portfolioPricing: { expiresAt: '2026-11-29T19:01:10Z', positions: [{ expiresAt: '2026-11-29T19:00:40Z' }] } }
    expect(getLongTermQuoteDeadline(decision)).toBe(Date.parse('2026-11-29T19:00:40Z'))
    decision.portfolioPricing.positions[0].expiresAt = '2026-11-29T19:01:30Z'
    expect(getLongTermQuoteDeadline(decision)).toBe(Date.parse(decision.accountExpiresAt))
    decision.portfolioPricing.positions[0].expiresAt = null
    expect(getLongTermQuoteDeadline(decision)).toBeNull()
  })
})

describe('cash-inclusive forward observations', () => {
  const starting = { asOf: '2026-11-25T19:00:00Z', value: 100, currency: 'USD', mic: 'XNAS', source: 'fixture' }
  const evidence = { sources: { price: starting }, benchmark: { mark: { ...starting, symbol: 'VTI', mic: 'ARCX' } } }
  const observation = { status: 'COMPARISON_AVAILABLE', observedAt: NOW, marks: {
    target: { ...starting, symbol: 'AAPL', asOf: NOW, value: 55 },
    benchmark: { ...starting, symbol: 'VTI', mic: 'ARCX', asOf: NOW, value: 105 },
  } }
  const targetLedger = { symbol: 'AAPL', mic: 'XNAS', currency: 'USD', complete: true, source: 'fixture actions',
    quoteSource: 'fixture', quoteBasis: 'UNADJUSTED_PRICE', coveredFrom: starting.asOf, coveredThrough: NOW,
    retrievedAt: NOW, reference: 'test-ledger-01', events: [
      { kind: 'SPLIT', id: 'split', value: 2, effectiveAt: '2026-11-26T08:00:00Z', availableAt: '2026-11-25T06:00:00Z', reference: 'split-notice' },
      { kind: 'CASH_DISTRIBUTION', id: 'distribution', value: 1, currency: 'USD', effectiveAt: '2026-11-27T08:00:00Z',
        availableAt: '2026-11-26T06:00:00Z', reference: 'distribution-notice' },
    ] }
  const benchmarkLedger = { ...targetLedger, symbol: 'VTI', mic: 'ARCX', events: [] }

  it('separates split-adjusted price, cash-inclusive, comparable benchmark and explicit cost scenarios', () => {
    const performance = evaluateLongTermTotalReturn({ evidence, observation, targetLedger, benchmarkLedger,
      costAssumptions: { entryBasisPoints: 10, exitBasisPoints: 20, reference: 'test-cost-scenario' } })
    expect(performance).toMatchObject({ status: 'COMPARISON_AVAILABLE',
      target: { distributionsPerInitialShare: 2, terminalSharesPerInitialShare: 2 } })
    expect(performance.target.priceReturnPercent).toBeCloseTo(10)
    expect(performance.target.totalReturnPercent).toBeCloseTo(12)
    expect(performance.grossRelativePoints).toBeCloseTo(7)
    expect(performance.target.netScenarioPercent).toBeCloseTo((111.78 / 100.1 - 1) * 100)
  })

  it('fails closed for incomplete, adjusted, ambiguous or look-ahead evidence', () => {
    for (const invalid of [{ ...targetLedger, complete: false }, { ...targetLedger, quoteBasis: 'SPLIT_ADJUSTED' },
      { ...targetLedger, events: [...targetLedger.events, targetLedger.events[0]] },
      { ...targetLedger, events: [{ ...targetLedger.events[0], availableAt: '2026-11-30T08:00:00Z' }] }]) {
      expect(evaluateLongTermTotalReturn({ evidence, observation, targetLedger: invalid, benchmarkLedger })).toMatchObject({
        status: 'UNAVAILABLE', target: null, grossRelativePoints: null,
      })
    }
    expect(evaluateLongTermTotalReturn({ evidence, observation, targetLedger })).toMatchObject({ status: 'TARGET_ONLY',
      benchmark: null, target: { netScenarioPercent: null } })
  })
})

describe('scheduled Owner monitoring', () => {
  const scope = { organizationId: 'fixture-org', userId: 'fixture-owner', teamWorkspaceId: null, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }
  const first = { id: 'eligible', token: 'fixture-claim', scope, symbol: 'AAPL', checkType: 'fundamentals', ownerConfirmed: true }

  it('runs only authorized live leases in a bounded queue and counts durable in-app outcomes', async () => {
    const claims = [first, { ...first, id: 'foreign-role', scope: { ...scope, userId: 'second-owner' } },
      { ...first, id: 'withdrawn' }, { ...first, id: 'beyond-cap' }]
    const schedules = { claimDue: vi.fn(async () => claims), isCurrent: vi.fn(async ({ claim }) => claim.id !== 'withdrawn'),
      finish: vi.fn(async ({ claim }) => claim.id !== 'withdrawn') }
    const resolveAuthority = vi.fn(async () => ({ tenantContext: scope, user: { id: scope.userId }, role: 'owner' }))
    const monitor = vi.fn(async () => ({ notificationStatus: 'created' }))
    const reserveProviderCapacity = vi.fn(async () => ({ allowed: true }))
    const context = { schedules, resolveAuthority, reserveProviderCapacity, monitor, clock: () => NOW }
    expect(await runLongTermHoldingMonitorBatch(context)).toMatchObject({ status: 'DISABLED' })
    expect(schedules.claimDue).not.toHaveBeenCalled()
    expect(await runLongTermHoldingMonitorBatch({ ...context, enabled: true })).toEqual({ status: 'COMPLETED', checked: 1, delivered: 1, skipped: 1, failed: 1 })
    expect(monitor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tenantContext: scope, mode: 'scheduled', symbol: 'AAPL' }))
    expect(reserveProviderCapacity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scope, maxQuoteRequests: 0, maxSecRequests: 3 }))
    expect(schedules.finish).toHaveBeenCalledWith(expect.objectContaining({ claim: claims[1], disabled: true, outcome: 'SKIPPED' }))
    expect(schedules.finish).toHaveBeenCalledTimes(3)
  })

  it('uses an atomic lease with expired-claim recovery and binds completion to the scoped claim', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: first.id, organization_id: scope.organizationId, user_id: scope.userId,
      team_workspace_id: null, payload: { scope, symbol: first.symbol, checkType: first.checkType, ownerConfirmed: true } }] })
      .mockResolvedValueOnce({ rows: [{ id: first.id }] })
    const schedules = createLongTermMonitoringScheduleRepository({ database: { connected: true, query } })
    const [claim] = await schedules.claimDue({ now: NOW, leaseUntil: '2026-11-29T19:03:00.000Z' })
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE SKIP LOCKED')
    expect(query.mock.calls[0][0]).toContain("payload->>'leaseUntil' <= ")
    expect(await schedules.finish({ claim, now: NOW, nextRunAt: '2026-11-30T19:00:00.000Z', outcome: 'created' })).toBe(true)
    expect(query.mock.calls[1][1]).toEqual(expect.arrayContaining([claim.token, scope.organizationId, scope.userId]))
  })

  it('requires an unexpired private worker approval and a usable provider allowance before connecting', async () => {
    const approval = { enabled: true, reference: 'test-approval', expiresAt: '2026-11-30T00:00:00Z',
      providerAllowance: { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 3, secPerDay: 9 } }
    const env = { LIVE_BROKER_EXECUTION: 'NEVER', SEC_USER_AGENT: 'fixture only', ATLAS_LONG_TERM_MONITOR_APPROVAL: JSON.stringify(approval) }
    const repositoryFactory = vi.fn()
    for (const blocked of [{}, { ...env, LIVE_BROKER_EXECUTION: 'ALWAYS' }, { ...env, SEC_USER_AGENT: '' },
      { ...env, ATLAS_LONG_TERM_MONITOR_APPROVAL: JSON.stringify({ ...approval, expiresAt: NOW }) },
      { ...env, ATLAS_LONG_TERM_MONITOR_APPROVAL: JSON.stringify({ ...approval, providerAllowance: { ...approval.providerAllowance, secPerMinute: 1 } }) }]) {
      expect(await runApprovedLongTermHoldingMonitor({ env: blocked, repositoryFactory, clock: () => NOW })).toEqual({ status: 'DISABLED' })
    }
    expect(repositoryFactory).not.toHaveBeenCalled()
    expect(readLongTermMonitoringApproval(env, Date.parse(NOW))).toMatchObject({ providerAllowance: approval.providerAllowance })
  })

  it('composes a private worker with current persistent organization membership and closes its repository', async () => {
    const approvedScope = { ...scope, userId: 'netlify-identity:synthetic-subject' }
    let role = 'owner'
    let now = NOW
    const query = vi.fn(async (sql, params) => {
      if (sql.includes('FROM atlas_organizations')) return { rows: [{ id: params[0], status: 'active' }] }
      if (sql.includes('FROM atlas_organization_memberships')) return { rows: [{ organization_id: params[0], user_id: params[1], status: 'active', role }] }
      if (sql.includes('FROM atlas_users')) return { rows: [{ id: approvedScope.userId, provider: params[0], provider_subject: params[1], role: 'viewer' }] }
      throw new Error('Unexpected persistence access')
    })
    const repository = { connected: true, query, end: vi.fn(async () => {}) }
    const approval = { enabled: true, reference: 'test-approval', expiresAt: '2026-11-30T00:00:00Z',
      providerAllowance: { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 3, secPerDay: 9 } }
    const env = { LIVE_BROKER_EXECUTION: 'NEVER', SEC_USER_AGENT: 'fixture only', ATLAS_LONG_TERM_MONITOR_APPROVAL: JSON.stringify(approval) }
    const workerFactory = vi.fn(({ resolveAuthority, ...context }) => async () => {
      expect(context).toMatchObject({ schedulingEnabled: true, providerAllowance: approval.providerAllowance, repository })
      expect(await resolveAuthority({ ...approvedScope, accountId: 'paper-portfolio' })).toBeNull()
      expect(query).not.toHaveBeenCalled()
      expect(await resolveAuthority(approvedScope)).toMatchObject({ role: 'owner', user: { id: approvedScope.userId },
        tenantContext: { organizationId: scope.organizationId, userId: approvedScope.userId, teamWorkspaceId: null } })
      role = 'viewer'
      expect(await resolveAuthority(approvedScope)).toBeNull()
      const previousQueries = query.mock.calls.length
      now = approval.expiresAt
      expect(await resolveAuthority(approvedScope)).toBeNull()
      expect(query).toHaveBeenCalledTimes(previousQueries)
      return { status: 'COMPLETED', checked: 0 }
    })
    expect(await runApprovedLongTermHoldingMonitor({ env, repositoryFactory: () => repository, workerFactory, clock: () => now }))
      .toEqual({ status: 'COMPLETED', checked: 0 })
    expect(repository.end).toHaveBeenCalledOnce()
  })
})

describe('approved investment AI runtime activation', () => {
  it('pins the approved model and Owner, requires a durable reservation and passes the provider output cap', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{"highlights":[]}' } }] }) }))
    const provider = createAtlasAiProviderAdapter({ descriptor: { provider: 'openai', defaultModel: 'fixture-model', credentialEnv: 'TEST_AI_KEY' },
      env: { TEST_AI_KEY: 'fixture-key' }, fetchImpl })
    const approval = { enabled: true, reference: 'fixture-approval', organizationId: 'fixture-org', ownerUserId: 'fixture-owner',
      provider: 'openai', model: 'fixture-model', expiresAt: '2026-12-01T00:00:00Z', timeoutMs: 2500,
      maxOutputTokens: 100, dailyRequests: 3, monthlyRequests: 10 }
    const reserveUsage = vi.fn(async () => ({ reserved: true }))
    expect(createInvestmentResearchRuntime({ approval: { ...approval, model: 'unapproved' }, provider, reserveUsage })).toBeNull()
    const runtime = createInvestmentResearchRuntime({ approval, provider, reserveUsage, clock: () => Date.parse(NOW) })
    const request = { tenantContext: { organizationId: 'fixture-org', userId: 'fixture-owner' }, requestCategory: 'investment_research', maxInputCharacters: 8000 }
    expect(await runtime.authorizeRequest({ ...request, tenantContext: { ...request.tenantContext, userId: 'different-owner' } })).toEqual({ allowed: false })
    expect(reserveUsage).not.toHaveBeenCalled()
    expect(await runtime.authorizeRequest(request)).toEqual({ allowed: true })
    expect(reserveUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ dailyRequests: 3, monthlyRequests: 10, maxOutputTokens: 100 }))
    await runtime.provider.generateStructured({ prompt: { system: 'Fixture', context: {}, outputSchema: {} }, requestCategory: request.requestCategory })
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body)
    expect(body).toMatchObject({ model: 'fixture-model', max_completion_tokens: 100 })
    expect(body.tools).toBeUndefined()
    reserveUsage.mockResolvedValue({ reserved: false })
    expect(await runtime.authorizeRequest(request)).toEqual({ allowed: false })
  })

  it('reserves both daily and monthly usage atomically and treats exhausted or unavailable storage as denied', async () => {
    const params = { approvalReference: 'fixture-approval', organizationId: 'fixture-org', userId: 'fixture-owner', dailyRequests: 2, monthlyRequests: 7 }
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: 'reserved' }] }).mockResolvedValueOnce({ rows: [] })
    const reserve = createInvestmentResearchUsageReservation({ database: { connected: true, query }, clock: () => NOW })
    expect(await reserve(params)).toEqual({ reserved: true })
    expect(await reserve(params)).toEqual({ reserved: false })
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT')
    expect(query.mock.calls[0][0]).toContain("payload->>'monthly')::int < $8")
    expect(query.mock.calls[0][0]).toContain("payload->>'daily')::int < $9")
    expect(query.mock.calls[0][1].slice(-2)).toEqual([7, 2])
    expect(await createInvestmentResearchUsageReservation({})(params)).toEqual({ reserved: false })
  })
})
