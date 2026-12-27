import { describe, expect, it, vi } from 'vitest'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildLongTermFundamentalMonitor } from '../lib/research/longTermFundamentalMonitor.js'
import { createLongTermMonitoringProviderBudget } from '../lib/research/longTermMonitoringProviderBudget.js'
import { createLongTermMonitoringScheduleRepository } from '../lib/research/longTermMonitoringSchedule.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { issueCsrfToken } from '../lib/security/csrfProtection.js'
import { createInAppNotificationsHandler } from '../netlify/functions/in-app-notifications.js'
import { createLongTermFundamentalMonitorHandler, createLongTermHoldingMonitoringWorker } from '../netlify/functions/long-term-fundamental-monitor.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { microsoftEarningsPacket, MICROSOFT_RETRIEVED_AT } from './fixtures/secMicrosoftEarningsFixture.js'

function makePacket(revenue = 300_000) {
  const acquisition = appleAcquisitionFixture()
  const annual = acquisition.companyFacts.data.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD
    .find(({ fy, fp }) => fy === 2024 && fp === 'FY')
  annual.val = revenue
  return buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition, generatedAt: RETRIEVED_AT })
}

const user = { id: 'owner-a', status: 'active' }
const session = { id: 'session-a', userId: user.id, status: 'active', expiresAt: '2099-01-01T00:00:00.000Z' }
function event(overrides = {}) {
  const token = issueCsrfToken({ bearerToken: 'test-session', user, session }).token
  return { httpMethod: 'POST', headers: { authorization: 'Bearer test-session', 'x-csrf-token': token, 'content-type': 'application/json' },
    body: JSON.stringify({ organizationId: 'org-a', symbol: 'AAPL', checkConfirmed: true, ...overrides }) }
}

function options({ holdings = [{ symbol: 'AAPL', quantity: 1 }], role = 'owner' } = {}) {
  const persisted = new Map()
  return { clock: () => RETRIEVED_AT, authProvider: { authenticate: async () => ({ ok: true, user, session }) },
    authorizationService: { assert: () => ({ allowed: true }) }, organizationMembershipRepository: { getMembership: async () => ({ organizationId: 'org-a', userId: user.id, role, status: 'active' }) },
    repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() }, env: { NODE_ENV: 'test' },
    accountContextRepository: { getLatest: vi.fn(async () => ({ payload: { snapshot: { accountId: 'fidelity-roth-ira',
      decisionDomain: 'LONG_TERM_INVESTMENT', evidenceClassification: 'OWNER_REPORTED_UNVERIFIED', holdings } } })) },
    fundamentalService: { read: vi.fn(async () => makePacket()) }, thesisRepository: { listVersionHistory: vi.fn(async () => []) },
    preferenceRepository: { getPreferences: vi.fn(async () => ({})) }, notificationRepository: { create: vi.fn(async (notification) => {
      const saved = persisted.get(notification.id)
      if (saved) return { ok: true, duplicate: true, notification: saved }
      persisted.set(notification.id, notification)
      return { ok: true, notification }
    }) },
  }
}

const ALLOCATION_TIME = '2026-11-30T18:00:00.000Z'
function allocationOptions({ holdings = [{ symbol: 'VTI', quantity: 1 }], vtiTargetAllocationPercent = 60,
  asOfDate = '2026-11-30', cashUsd = 100, role = 'owner' } = {}) {
  const configured = options({ role })
  const snapshot = normalizeOwnerPortfolioInput({ decisionDomain: 'LONG_TERM_INVESTMENT', cashUsd, holdings, asOfDate,
    vtiTargetAllocationPercent }, { now: ALLOCATION_TIME }).data
  configured.clock = () => ALLOCATION_TIME
  configured.accountContextRepository.getLatest.mockResolvedValue({ id: 'reviewed-roth-snapshot', payload: { snapshot } })
  configured.marketDataService = { getQuote: vi.fn(async () => ({
    symbol: 'VTI', price: 400, instrumentIdentity: { mic: 'ARCX', currency: 'USD' },
    provenance: { provider: 'test-feed', observedAt: ALLOCATION_TIME, dataStatus: 'LIVE', fallbackUsed: false },
  })) }
  return configured
}

const companyQuote = {
  symbol: 'AAPL', price: 100, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
  provenance: { provider: 'test-feed', observedAt: ALLOCATION_TIME, dataStatus: 'LIVE', fallbackUsed: false },
}
const concentrationEvent = () => event({ checkType: 'concentration' })
function companyOptions(overrides = {}) {
  const configured = allocationOptions({ holdings: [{ symbol: 'AAPL', quantity: 1 }], ...overrides })
  configured.marketDataService.getQuote.mockResolvedValue(companyQuote)
  return configured
}

describe('long-term fundamental monitoring', () => {
  it('compares aligned years and reports material declines with their actual filing references', () => {
    const packet = makePacket()
    const result = buildLongTermFundamentalMonitor({ packet, generatedAt: RETRIEVED_AT })
    expect(result).toMatchObject({ status: 'MATERIAL_CHANGE', event: { kind: 'ANNUAL_FINANCIAL_DECLINE',
      sourceUrl: packet.filings.latest10K.sourceUrl, evidence: [expect.objectContaining({ key: 'revenue',
        current: expect.objectContaining({ unit: 'USD', periodEnd: '2024-09-28' }), previous: expect.objectContaining({ unit: 'USD', periodEnd: '2023-09-30' }) })] },
    boundaries: { continuousMonitoring: false, liveBrokerExecution: 'NEVER' } })
    expect(buildLongTermFundamentalMonitor({ packet: makePacket(391_000), generatedAt: RETRIEVED_AT }).status).toBe('NO_MATERIAL_CHANGE')
    expect(buildLongTermFundamentalMonitor({ packet: { ...packet, freshness: { status: 'STALE' } }, generatedAt: RETRIEVED_AT }))
      .toMatchObject({ status: 'EVIDENCE_UNAVAILABLE', event: null })
  })

  it('reports material aligned annual improvements at the same magnitude thresholds and deduplicates informational alerts', async () => {
    const configured = options()
    const packet = makePacket(500_000)
    configured.fundamentalService.read.mockResolvedValue(packet)
    configured.preferenceRepository.getPreferences.mockResolvedValue({ categories: { 'strategy research': { severityThreshold: 'low' } } })
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const first = JSON.parse((await handler(event())).body).data
    expect(first).toMatchObject({ notificationStatus: 'created', monitoring: { event: { kind: 'ANNUAL_FINANCIAL_IMPROVEMENT', severity: 'informational',
      sourceUrl: packet.filings.latest10K.sourceUrl, evidence: [expect.objectContaining({ key: 'revenue', materialImprovement: true })] } } })
    expect(JSON.parse((await handler(event())).body).data.notificationStatus).toBe('duplicate')
    expect(configured.notificationRepository.create.mock.calls[0][0]).toMatchObject({ severity: 'informational', externalDelivery: false, brokerExecution: false })
    expect(buildLongTermFundamentalMonitor({ packet: makePacket(), generatedAt: RETRIEVED_AT }).event.kind).toBe('ANNUAL_FINANCIAL_DECLINE')
  })

  it('checks only an authorized saved holding after CSRF and emits a deduplicated in-app alert', async () => {
    const configured = options()
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const badCsrf = event()
    badCsrf.headers['x-csrf-token'] = 'invalid'
    expect((await handler(badCsrf)).statusCode).toBe(403)
    expect((await handler(event({ organizationId: 'org-b' }))).statusCode).toBe(403)
    expect((await handler(event({ checkConfirmed: false }))).statusCode).toBe(400)
    expect((await handler(event({ revenue: 123 }))).statusCode).toBe(400)
    expect(configured.fundamentalService.read).not.toHaveBeenCalled()
    const first = await handler(event())
    const repeat = await handler(event())
    expect(JSON.parse(first.body).data).toMatchObject({ manualCheck: true, notificationStatus: 'created' })
    expect(JSON.parse(repeat.body).data).toMatchObject({ notificationStatus: 'duplicate' })
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledWith({ scope: expect.objectContaining({ organizationId: 'org-a', userId: user.id,
      accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }) })
    const alerts = configured.notificationRepository.create.mock.calls.map(([alert]) => alert)
    expect(alerts[0]).toMatchObject({ id: expect.stringMatching(/^long-term-fundamental-/), tenantScope: { organizationId: 'org-a', userId: user.id },
      severity: 'caution', category: 'strategy research', externalDelivery: false, brokerExecution: false })
    expect(alerts[0].id).toBe(alerts[1].id)
  })

  it('flags a material share-count increase only from the same annual filing and deduplicates the alert', async () => {
    const original = makePacket(391_000)
    const acquisition = appleAcquisitionFixture()
    const shares = acquisition.companyFacts.data.facts['us-gaap'].WeightedAverageNumberOfDilutedSharesOutstanding.units.shares
    const [current, prior] = shares
    current.val = 16_590
    shares.push({ ...prior, accn: current.accn, filed: current.filed, fy: current.fy })
    const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition, generatedAt: RETRIEVED_AT })
    expect(buildLongTermFundamentalMonitor({ packet: original, generatedAt: RETRIEVED_AT }).shareCountReview).toBeNull()
    const configured = options()
    configured.fundamentalService.read.mockResolvedValue(packet)
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const first = JSON.parse((await handler(event())).body).data
    const repeat = JSON.parse((await handler(event())).body).data
    expect(first).toMatchObject({ manualCheck: true, notificationStatus: 'created',
      monitoring: { shareCountReview: { thresholdPercent: 5, reviewSuggested: true, current: { unit: 'shares' }, previous: { unit: 'shares' } },
        event: { kind: 'ANNUAL_DILUTED_SHARE_COUNT_INCREASE', sourceUrl: packet.filings.latest10K.sourceUrl } } })
    expect(first.monitoring.shareCountReview.changePercent).toBeCloseTo(5)
    expect(repeat.notificationStatus).toBe('duplicate')
    expect(configured.notificationRepository.create.mock.calls[0][0].title).toBe('AAPL diluted share count needs review')
  })

  it('rejects viewer checks and unheld issuers before acquiring filing data', async () => {
    const denied = options({ role: 'viewer' })
    const noPosition = options({ holdings: [] })
    expect((await createLongTermFundamentalMonitorHandler(denied)(event())).statusCode).toBe(403)
    expect((await createLongTermFundamentalMonitorHandler(noPosition)(event())).statusCode).toBe(422)
    expect(denied.fundamentalService.read).not.toHaveBeenCalled()
    expect(noPosition.fundamentalService.read).not.toHaveBeenCalled()
  })

  it('does not acquire evidence for a holding valuation alert on a research-only model', async () => {
    const configured = companyOptions({ holdings: [{ symbol: 'NVDA', quantity: 1 }] })
    const response = await createLongTermFundamentalMonitorHandler(configured)(event({ symbol: 'NVDA', checkType: 'valuation' }))
    expect(response.statusCode).toBe(400)
    expect(configured.fundamentalService.read).not.toHaveBeenCalled()
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
  })

  it('distinguishes SEC outages and stale filings from investment deterioration and deduplicates by snapshot', async () => {
    const configured = companyOptions()
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const request = event()
    const unavailable = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, generatedAt: ALLOCATION_TIME,
      acquisition: { submissions: { ok: false, code: 'sec_rate_limited' }, companyFacts: { ok: false, code: 'sec_rate_limited_without_retry' } } })
    const stale = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, generatedAt: ALLOCATION_TIME, acquisition: appleAcquisitionFixture() })
    configured.fundamentalService.read.mockResolvedValue(unavailable)
    const first = JSON.parse((await handler(request)).body).data
    expect(first).toMatchObject({ notificationStatus: 'created', monitoring: { status: 'EVIDENCE_UNAVAILABLE', event: null,
      evidenceGap: { kind: 'SEC_FUNDAMENTAL_EVIDENCE_GAP', status: 'UNAVAILABLE', source: 'SEC EDGAR' } } })
    configured.fundamentalService.read.mockResolvedValue(stale)
    expect(JSON.parse((await handler(request)).body).data).toMatchObject({ notificationStatus: 'duplicate',
      monitoring: { status: 'EVIDENCE_UNAVAILABLE', event: null, evidenceGap: { status: 'STALE', filingAgeDays: stale.freshness.ageDays } } })
    const oldRecord = await configured.accountContextRepository.getLatest.mock.results[0].value
    configured.accountContextRepository.getLatest.mockResolvedValue({ ...oldRecord, id: 'new-roth-snapshot' })
    expect(JSON.parse((await handler(request)).body).data.notificationStatus).toBe('created')
    const alerts = configured.notificationRepository.create.mock.calls.map(([alert]) => alert)
    expect(alerts[0]).toMatchObject({ title: 'AAPL SEC evidence gap', sourceEventReference: {
      eventType: 'SEC_FUNDAMENTAL_EVIDENCE_GAP', id: 'reviewed-roth-snapshot',
    }, tenantScope: { organizationId: 'org-a', userId: user.id }, brokerExecution: false, externalDelivery: false })
    expect(alerts[1].id).toBe(alerts[0].id)
    expect(alerts[2].id).not.toBe(alerts[0].id)
    expect(configured.fundamentalService.read).toHaveBeenCalledTimes(3)
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
  })

  it('withholds SEC gap notifications for another issuer, incomplete metrics alone and disabled preferences', async () => {
    const configured = companyOptions()
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const packet = makePacket()
    const unavailable = { ...packet, status: 'UNAVAILABLE', identity: { valid: false } }
    configured.fundamentalService.read.mockResolvedValue({ ...unavailable, issuer: { cik: '0000789019' } })
    expect(JSON.parse((await handler(event())).body).data.notificationStatus).toBe('NO_NOTIFICATION')
    configured.fundamentalService.read.mockResolvedValue({ ...packet, status: 'DEGRADED', issues: ['missing_revenue'] })
    expect(JSON.parse((await handler(event())).body).data.notificationStatus).toBe('NO_NOTIFICATION')
    configured.fundamentalService.read.mockResolvedValue(unavailable)
    configured.preferenceRepository.getPreferences.mockResolvedValue({ categories: { 'strategy research': { enabled: false } } })
    expect(JSON.parse((await handler(event())).body).data).toMatchObject({ notificationStatus: 'suppressed',
      monitoring: { event: null, evidenceGap: { status: 'UNAVAILABLE' } } })
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
  })

  it('uses the scoped snapshot and one identity-bound quote per VTI check, deduplicating across quotes', async () => {
    const configured = allocationOptions()
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const check = () => handler(event({ symbol: 'VTI' }))
    expect(JSON.parse((await check()).body).data).toMatchObject({ manualCheck: true, notificationStatus: 'created',
      monitoring: { status: 'ABOVE_TARGET', allocation: { currentPercent: 80, targetPercent: 60 },
        price: { source: 'test-feed', asOf: ALLOCATION_TIME }, boundaries: { continuousMonitoring: false, liveBrokerExecution: 'NEVER' } } })
    const quote = await configured.marketDataService.getQuote.mock.results[0].value
    configured.marketDataService.getQuote.mockResolvedValue({ ...quote, price: 500 })
    expect(JSON.parse((await check()).body).data.notificationStatus).toBe('duplicate')
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledTimes(2)
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledWith({ scope: expect.objectContaining({ organizationId: 'org-a',
      userId: user.id, accountId: 'fidelity-roth-ira' }) })
    expect(configured.marketDataService.getQuote).toHaveBeenCalledTimes(2)
    expect(configured.marketDataService.getQuote).toHaveBeenCalledWith('VTI', expect.objectContaining({
      providerIdentity: expect.objectContaining({ compatibleMics: ['ARCX'] }),
    }))
    expect(configured.fundamentalService.read).not.toHaveBeenCalled()
    expect(configured.thesisRepository.listVersionHistory).not.toHaveBeenCalled()
    const [first, repeat] = configured.notificationRepository.create.mock.calls.map(([alert]) => alert)
    expect(first).toMatchObject({ id: expect.stringMatching(/^long-term-allocation-/),
      sourceEventReference: { eventType: 'VTI_ALLOCATION_ABOVE_TARGET', id: 'reviewed-roth-snapshot' }, externalDelivery: false })
    expect(repeat.id).toBe(first.id)
  })

  it('rejects allocation checks before accessing data when authorization or CSRF fails', async () => {
    const configured = allocationOptions()
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const check = event({ symbol: 'VTI' })
    expect((await handler({ ...check, headers: { 'content-type': 'application/json' } })).statusCode).toBe(401)
    expect((await handler({ ...check, headers: { ...check.headers, 'x-csrf-token': 'invalid' } })).statusCode).toBe(403)
    expect((await handler(event({ symbol: 'VTI', organizationId: 'org-b' }))).statusCode).toBe(403)
    expect((await handler(event({ symbol: 'VTI', price: 500 }))).statusCode).toBe(400)
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
    const viewer = allocationOptions({ role: 'viewer' })
    expect((await createLongTermFundamentalMonitorHandler(viewer)(check)).statusCode).toBe(403)
    expect(viewer.accountContextRepository.getLatest).not.toHaveBeenCalled()
    const unheld = allocationOptions({ holdings: [] })
    expect((await createLongTermFundamentalMonitorHandler(unheld)(check)).statusCode).toBe(422)
    expect(unheld.marketDataService.getQuote).not.toHaveBeenCalled()
  })

  it.each([{ asOfDate: '2026-11-15' }, { vtiTargetAllocationPercent: null },
    { holdings: [{ symbol: 'VTI', quantity: 1 }, { symbol: 'QQQ', quantity: 1 }] },
  ])('withholds the alert and skips acquisition when the allocation evidence is incomplete (%j)', async (input) => {
    const configured = allocationOptions(input)
    const response = await createLongTermFundamentalMonitorHandler(configured)(event({ symbol: 'VTI' }))
    expect(JSON.parse(response.body).data).toMatchObject({ notificationStatus: 'NO_NOTIFICATION',
      monitoring: { status: 'EVIDENCE_UNAVAILABLE', allocation: null, event: null } })
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
  })

  it('uses a mixed portfolio denominator for an allocation alert and identifies the supporting quote', async () => {
    const configured = allocationOptions({ holdings: [{ symbol: 'VTI', quantity: 1 }, { symbol: 'AAPL', quantity: 1 }],
      vtiTargetAllocationPercent: 60 })
    const fundQuote = await configured.marketDataService.getQuote('VTI')
    configured.marketDataService.getQuote.mockClear().mockImplementation(async (symbol) => symbol === 'VTI' ? fundQuote : companyQuote)
    const response = await createLongTermFundamentalMonitorHandler(configured)(event({ symbol: 'VTI' }))
    expect(JSON.parse(response.body).data).toMatchObject({ notificationStatus: 'created', monitoring: {
      allocation: { currentPercent: 66.67, targetPercent: 60 }, portfolioPricing: { positions: [{ symbol: 'AAPL' }] },
    } })
    expect(configured.marketDataService.getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['VTI', 'AAPL'])
    expect(configured.notificationRepository.create.mock.calls[0][0].message).toContain('AAPL quote USD 100')
  })

  it('requires approval, authenticated Owner scope and explicit confirmation for schedule enrollment', async () => {
    const configured = options()
    const scheduleId = 'long-term-monitor-1234567890abcdef1234567890abcdef'
    const schedules = { enroll: vi.fn(async () => ({ id: scheduleId })), withdraw: vi.fn(async () => true) }
    const enrollment = event({ checkConfirmed: undefined, scheduleOperation: 'enroll', checkType: 'fundamentals', scheduleConfirmed: true })
    expect((await createLongTermFundamentalMonitorHandler({ ...configured, monitoringSchedules: schedules })(enrollment)).statusCode).toBe(503)
    const handler = createLongTermFundamentalMonitorHandler({ ...configured, schedulingEnabled: true, monitoringSchedules: schedules })
    expect((await handler({ ...enrollment, headers: { ...enrollment.headers, 'x-csrf-token': 'invalid' } })).statusCode).toBe(403)
    expect((await handler(event({ checkConfirmed: undefined, organizationId: 'other-org', scheduleOperation: 'enroll', scheduleConfirmed: true }))).statusCode).toBe(403)
    expect((await handler(event({ checkConfirmed: undefined, scheduleOperation: 'enroll', scheduleConfirmed: false }))).statusCode).toBe(400)
    expect(schedules.enroll).not.toHaveBeenCalled()
    expect(JSON.parse((await handler(enrollment)).body).data).toMatchObject({ scheduleId, cadence: 'DAILY', pendingFirstRun: true })
    expect(schedules.enroll).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scope: expect.objectContaining({
      organizationId: 'org-a', userId: user.id, accountId: 'fidelity-roth-ira',
    }), ownerConfirmed: true, checkType: 'fundamentals', symbol: 'AAPL' }))
    expect(JSON.parse((await handler(event({ checkConfirmed: undefined, symbol: undefined, scheduleOperation: 'withdraw', scheduleId }))).body).data)
      .toMatchObject({ withdrawn: true })
    expect(configured.fundamentalService.read).not.toHaveBeenCalled()
  })

  it('lists only scoped monitoring metadata while paused without provider acquisition or claim disclosure', async () => {
    const configured = options()
    const scheduleId = 'long-term-monitor-1234567890abcdef1234567890abcdef'
    const query = vi.fn(async () => ({ rows: [{ id: scheduleId, status: 'running', symbol: 'AAPL', checkType: 'fundamentals',
      nextRunAt: RETRIEVED_AT, lastOutcome: 'created', leaseToken: 'synthetic-internal-claim' }] }))
    const schedules = createLongTermMonitoringScheduleRepository({ database: { connected: true, query } })
    const handler = createLongTermFundamentalMonitorHandler({ ...configured, monitoringSchedules: schedules })
    const request = { httpMethod: 'GET', headers: { authorization: 'Bearer test-session' }, queryStringParameters: { organizationId: 'org-a' } }
    expect((await handler({ ...request, headers: {} })).statusCode).toBe(401)
    expect((await handler({ ...request, queryStringParameters: { organizationId: 'other-org' } })).statusCode).toBe(403)
    expect((await handler({ ...request, queryStringParameters: { organizationId: 'org-a', accountId: 'paper-portfolio' } })).statusCode).toBe(400)
    expect((await createLongTermFundamentalMonitorHandler({ ...options({ role: 'viewer' }), monitoringSchedules: schedules })(request)).statusCode).toBe(403)
    expect(query).not.toHaveBeenCalled()
    const response = await handler(request)
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data).toMatchObject({ enrollmentEnabled: false, cadence: 'DAILY', readOnly: true,
      accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', schedules: [{ id: scheduleId, status: 'running', symbol: 'AAPL' }] })
    expect(response.body).not.toContain('synthetic-internal-claim')
    expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^SELECT id, status/), ['long-term-owner-monitor-schedule-v1',
      'org-a', null, user.id, 'fidelity-roth-ira', 'LONG_TERM_INVESTMENT'])
    expect(configured.fundamentalService.read).not.toHaveBeenCalled()
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
    const offline = createLongTermFundamentalMonitorHandler({ ...configured,
      monitoringSchedules: createLongTermMonitoringScheduleRepository({ database: { connected: false, query } }) })
    expect((await offline(request)).statusCode).toBe(503)
  })

  it('honors scoped withdrawal and CSRF even with new enrollment disabled', async () => {
    const configured = options()
    const scheduleId = 'long-term-monitor-1234567890abcdef1234567890abcdef'
    const query = vi.fn(async () => ({ rows: [{ id: scheduleId }] }))
    const schedules = createLongTermMonitoringScheduleRepository({ database: { connected: true, query } })
    const handler = createLongTermFundamentalMonitorHandler({ ...configured, monitoringSchedules: schedules })
    const withdrawal = event({ checkConfirmed: undefined, symbol: undefined, scheduleOperation: 'withdraw', scheduleId })
    expect((await handler({ ...withdrawal, headers: { ...withdrawal.headers, 'x-csrf-token': 'invalid' } })).statusCode).toBe(403)
    expect(query).not.toHaveBeenCalled()
    const response = await handler(withdrawal)
    expect(JSON.parse(response.body).data).toMatchObject({ withdrawn: true })
    expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("payload - 'leaseToken' - 'leaseUntil'"), [scheduleId,
      'long-term-owner-monitor-schedule-v1', 'org-a', null, user.id, RETRIEVED_AT, 'fidelity-roth-ira', 'LONG_TERM_INVESTMENT'])
    expect(configured.fundamentalService.read).not.toHaveBeenCalled()
  })

  it('offers daily checks only within the explicitly approved provider capacity', async () => {
    const configured = options()
    const env = { ...configured.env, LIVE_BROKER_EXECUTION: 'NEVER', SEC_USER_AGENT: 'fixture only',
      ATLAS_LONG_TERM_MONITOR_APPROVAL: JSON.stringify({ enabled: true, reference: 'approved-fixture', expiresAt: '2099-01-01T00:00:00Z',
        providerAllowance: { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 3, secPerDay: 9 } }) }
    const schedules = { list: vi.fn(async () => []), enroll: vi.fn(async () => ({ id: 'scheduled-fixture' })) }
    const handler = createLongTermFundamentalMonitorHandler({ ...configured, env, monitoringSchedules: schedules })
    const get = { httpMethod: 'GET', headers: { authorization: 'Bearer test-session' }, queryStringParameters: { organizationId: 'org-a' } }
    expect(JSON.parse((await handler(get)).body).data).toMatchObject({ enrollmentEnabled: true, enrollableCheckTypes: ['fundamentals'] })
    const enrollment = { checkConfirmed: undefined, scheduleOperation: 'enroll', scheduleConfirmed: true }
    expect((await handler(event({ ...enrollment, checkType: 'valuation' }))).statusCode).toBe(422)
    expect(schedules.enroll).not.toHaveBeenCalled()
    expect((await handler(event({ ...enrollment, checkType: 'fundamentals' }))).statusCode).toBe(200)
    expect(schedules.enroll).toHaveBeenCalledOnce()
    expect(configured.fundamentalService.read).not.toHaveBeenCalled()
  })

  it('routes scheduled results to the same scoped in-app preference and deduplication path as manual checks', async () => {
    const configured = options()
    const scope = { organizationId: 'org-a', teamWorkspaceId: null, userId: user.id, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }
    const monitoringSchedules = { claimDue: vi.fn(async () => [{ id: 'fixture-schedule', scope, symbol: 'AAPL', checkType: 'fundamentals', ownerConfirmed: true }]),
      isCurrent: vi.fn(async () => true), finish: vi.fn(async () => true) }
    const worker = createLongTermHoldingMonitoringWorker({ ...configured, monitoringSchedules, schedulingEnabled: true,
      resolveAuthority: async () => ({ tenantContext: scope, user, role: 'owner' }), reserveProviderCapacity: async () => ({ allowed: true }) })
    expect(await worker()).toMatchObject({ status: 'COMPLETED', checked: 1, delivered: 1 })
    expect(await worker()).toMatchObject({ status: 'COMPLETED', checked: 1, delivered: 0 })
    expect(monitoringSchedules.finish.mock.calls.map(([{ outcome }]) => outcome)).toEqual(['created', 'duplicate'])
    const first = configured.notificationRepository.create.mock.calls[0][0]
    expect(first).toMatchObject({ tenantScope: { organizationId: 'org-a', userId: user.id }, externalDelivery: false, brokerExecution: false })
  })

  it('persists the provider retry window and stops further SEC work if shared cooldown persistence fails', async () => {
    const configured = options()
    const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, generatedAt: RETRIEVED_AT,
      acquisition: { submissions: { ok: false, code: 'sec_rate_limited', retryAfterSeconds: 180 }, companyFacts: { ok: false, code: 'sec_rate_limited_without_retry' } } })
    configured.fundamentalService.read.mockResolvedValue(packet)
    const scope = { organizationId: 'org-a', teamWorkspaceId: null, userId: user.id, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }
    const claims = ['first', 'second'].map(id => ({ id, scope, symbol: 'AAPL', checkType: 'fundamentals', ownerConfirmed: true }))
    const monitoringSchedules = { claimDue: vi.fn(async () => claims), isCurrent: vi.fn(async () => true), finish: vi.fn(async () => true) }
    const repository = { connected: true, query: vi.fn() }
    const recordSecCooldown = vi.fn(async () => false)
    const worker = createLongTermHoldingMonitoringWorker({ ...configured, repository, monitoringSchedules, schedulingEnabled: true,
      resolveAuthority: async () => ({ tenantContext: scope, user, role: 'owner' }), reserveProviderCapacity: async () => ({ allowed: true }), recordSecCooldown })
    expect(await worker()).toMatchObject({ checked: 0, failed: 1, skipped: 1 })
    expect(recordSecCooldown).toHaveBeenCalledExactlyOnceWith(repository, 180)
    expect(configured.fundamentalService.read).toHaveBeenCalledOnce()
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
    monitoringSchedules.claimDue.mockResolvedValueOnce([claims[0]])
    recordSecCooldown.mockResolvedValueOnce(true)
    expect(await worker()).toMatchObject({ checked: 1, failed: 0 })
    expect(recordSecCooldown).toHaveBeenCalledTimes(2)
  })

  it('requires an approved durable allowance and skips acquisition when its shared reservation is denied', async () => {
    const configured = options()
    const scope = { organizationId: 'org-a', teamWorkspaceId: null, userId: user.id, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }
    const claim = { id: 'fixture-schedule', scope, symbol: 'AAPL', checkType: 'fundamentals', ownerConfirmed: true }
    const monitoringSchedules = { claimDue: vi.fn(async () => [claim]), isCurrent: vi.fn(async () => true), finish: vi.fn(async () => true) }
    const budgetId = 'long-term-monitor-provider-budget-v1'
    const query = vi.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ id: budgetId }] })
    const workerOptions = { ...configured, monitoringSchedules, schedulingEnabled: true, repository: { connected: true, query },
      resolveAuthority: async () => ({ tenantContext: scope, user, role: 'owner' }) }
    const providerAllowance = { approved: true, quotesPerMinute: 3, secPerMinute: 3, quotesPerDay: 12, secPerDay: 9 }

    expect(await createLongTermHoldingMonitoringWorker(workerOptions)()).toMatchObject({ status: 'DISABLED' })
    expect(await createLongTermHoldingMonitoringWorker({ ...workerOptions, providerAllowance, schedulingEnabled: false })())
      .toMatchObject({ status: 'DISABLED' })
    expect(monitoringSchedules.claimDue).not.toHaveBeenCalled()
    const worker = createLongTermHoldingMonitoringWorker({ ...workerOptions, providerAllowance })
    expect(await worker()).toMatchObject({ checked: 0, skipped: 1, delivered: 0 })
    expect(configured.fundamentalService.read).not.toHaveBeenCalled()
    expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('ON CONFLICT (id) DO UPDATE'), [budgetId, 0, 3, 3, 3, 12, 9])
    expect(await worker()).toMatchObject({ checked: 1, delivered: 1 })
  })

  it('refuses malformed, oversized or unmetered reservations before querying persistence', async () => {
    const database = { connected: true, query: vi.fn() }
    const allowance = { quotesPerMinute: 2, secPerMinute: 0, quotesPerDay: 3, secPerDay: 0 }
    expect(createLongTermMonitoringProviderBudget({ database, allowance })).toBeNull()
    const reserve = createLongTermMonitoringProviderBudget({ database, allowance: { ...allowance, approved: true } })
    for (const [maxQuoteRequests, maxSecRequests] of [[3, 0], [0, 0], [0, 1], [1.5, 0], [1, -1], [undefined, 1]]) {
      expect(await reserve({ maxQuoteRequests, maxSecRequests })).toEqual({ allowed: false })
    }
    expect(database.query).not.toHaveBeenCalled()
  })

  it('skips acquisition if Owner authority is withdrawn while the budget is reserved', async () => {
    const configured = options()
    const scope = { organizationId: 'org-a', userId: user.id, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }
    const claim = { id: 'fixture-schedule', scope, symbol: 'AAPL', checkType: 'fundamentals', ownerConfirmed: true }
    const monitoringSchedules = { claimDue: vi.fn(async () => [claim]), isCurrent: vi.fn(async () => true), finish: vi.fn(async () => true) }
    let membershipRevoked = false
    const worker = createLongTermHoldingMonitoringWorker({ ...configured, monitoringSchedules, schedulingEnabled: true,
      resolveAuthority: async () => ({ tenantContext: scope, user, role: membershipRevoked ? 'viewer' : 'owner' }),
      reserveProviderCapacity: async () => { membershipRevoked = true; return { allowed: true } } })
    expect(await worker()).toMatchObject({ checked: 0, skipped: 1, delivered: 0 })
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(configured.fundamentalService.read).not.toHaveBeenCalled()
    expect(monitoringSchedules.finish).toHaveBeenCalledWith(expect.objectContaining({ claim, disabled: true, outcome: 'SKIPPED' }))
  })

  it.each(['membership', 'lease'])('suppresses scheduled in-app delivery when %s is lost during acquisition', async (revoked) => {
    const configured = options()
    const scope = { organizationId: 'org-a', teamWorkspaceId: null, userId: user.id, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }
    let acquired = false
    configured.fundamentalService.read.mockImplementation(async () => {
      acquired = true
      return makePacket()
    })
    const claim = { id: 'fixture-schedule', scope, symbol: 'AAPL', checkType: 'fundamentals', ownerConfirmed: true }
    const monitoringSchedules = { claimDue: vi.fn(async () => [claim]), isCurrent: vi.fn(async () => !(acquired && revoked === 'lease')),
      finish: vi.fn(async () => true) }
    const worker = createLongTermHoldingMonitoringWorker({ ...configured, monitoringSchedules, schedulingEnabled: true,
      resolveAuthority: async () => ({ tenantContext: scope, user, role: acquired && revoked === 'membership' ? 'viewer' : 'owner' }),
      reserveProviderCapacity: async () => ({ allowed: true }) })
    expect(await worker()).toMatchObject({ status: 'COMPLETED', checked: 1, delivered: 0 })
    expect(configured.fundamentalService.read).toHaveBeenCalledOnce()
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
    expect(monitoringSchedules.finish).toHaveBeenCalledWith(expect.objectContaining({ claim, outcome: 'suppressed' }))
  })

  it('deduplicates below-target VTI drift and preserves the separate above-target alert', async () => {
    const configured = allocationOptions({ vtiTargetAllocationPercent: 85 })
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const check = () => handler(event({ symbol: 'VTI' }))
    expect(JSON.parse((await check()).body).data).toMatchObject({ notificationStatus: 'created', monitoring: {
      status: 'BELOW_TARGET', allocation: { currentPercent: 80, targetPercent: 85 },
      boundaries: { humanReviewRequired: true, liveBrokerExecution: 'NEVER' },
    } })
    expect(JSON.parse((await check()).body).data.notificationStatus).toBe('duplicate')
    const mark = await configured.marketDataService.getQuote.mock.results[0].value
    configured.marketDataService.getQuote.mockResolvedValueOnce({ ...mark, price: 650 })
    expect(JSON.parse((await check()).body).data).toMatchObject({ notificationStatus: 'created', monitoring: { status: 'ABOVE_TARGET' } })
    const [first, second, third] = configured.notificationRepository.create.mock.calls.map(([alert]) => alert)
    expect(first).toMatchObject({ title: 'VTI allocation below target', sourceEventReference: {
      eventType: 'VTI_ALLOCATION_BELOW_TARGET', id: 'reviewed-roth-snapshot',
    }, externalDelivery: false })
    expect(first.id).toBe(second.id)
    expect(third.id).not.toBe(first.id)
  })

  it('withholds stale prices and at-target notices, and honors notification preferences', async () => {
    const configured = allocationOptions({ vtiTargetAllocationPercent: 80 })
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const check = () => handler(event({ symbol: 'VTI' }))
    expect(JSON.parse((await check()).body).data).toMatchObject({ notificationStatus: 'NO_NOTIFICATION', monitoring: { status: 'WITHIN_TARGET' } })
    const quote = await configured.marketDataService.getQuote.mock.results[0].value
    configured.marketDataService.getQuote.mockResolvedValueOnce({ ...quote, provenance: { ...quote.provenance, observedAt: '2026-11-30T17:58:00Z' } })
    expect(JSON.parse((await check()).body).data.monitoring.status).toBe('EVIDENCE_UNAVAILABLE')
    configured.marketDataService.getQuote.mockResolvedValueOnce({ ...quote, price: 500 })
    configured.preferenceRepository.getPreferences.mockResolvedValueOnce({ categories: { 'strategy research': { enabled: false } } })
    expect(JSON.parse((await check()).body).data).toMatchObject({ notificationStatus: 'suppressed', monitoring: { status: 'ABOVE_TARGET' } })
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
  })

  it('reserves both server alert namespaces against generic client notification creation', async () => {
    const configured = allocationOptions()
    const handler = createInAppNotificationsHandler(configured)
    for (const id of ['long-term-allocation-fixture', 'long-term-fundamental-fixture']) {
      const response = await handler(event({ notification: { id, title: 'Client message' } }))
      expect(response.statusCode).toBe(400)
      expect(JSON.parse(response.body).error.code).toBe('notification_id_reserved')
    }
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
  })

  it('checks company concentration without filing or thesis requests and deduplicates the alert', async () => {
    const configured = companyOptions()
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const initial = await handler(concentrationEvent())
    expect(JSON.parse(initial.body).data).toMatchObject({ notificationStatus: 'created', monitoring: { status: 'ABOVE_LIMIT',
      allocation: { currentPercent: 50, limitPercent: 25 }, price: { source: 'test-feed', asOf: ALLOCATION_TIME },
      boundaries: { humanReviewRequired: true, automaticExecution: false, liveBrokerExecution: 'NEVER' } } })
    expect(configured.marketDataService.getQuote).toHaveBeenCalledExactlyOnceWith('AAPL', { providerIdentity: { exchange: 'NASDAQ', compatibleMics: ['XNGS', 'XNAS'] }, strictResearchQuote: true })
    expect(JSON.parse((await handler(concentrationEvent())).body).data.notificationStatus).toBe('duplicate')
    expect(configured.notificationRepository.create).toHaveBeenCalledWith(expect.objectContaining({
      title: 'AAPL concentration above limit', sourceEventReference: { eventType: 'COMPANY_CONCENTRATION_ABOVE_LIMIT', id: 'reviewed-roth-snapshot' },
    }))
    expect(configured.fundamentalService.read).not.toHaveBeenCalled()
    expect(configured.thesisRepository.listVersionHistory).not.toHaveBeenCalled()
  })

  it('skips quotes with incomplete portfolio evidence and withholds alerts at the limit', async () => {
    for (const override of [{ asOfDate: '2026-11-15' }, { cashUsd: null }, { holdings: [{ symbol: 'AAPL', quantity: 1 }, { symbol: 'QQQ', quantity: 1 }] }]) {
      const configured = companyOptions(override)
      const response = await createLongTermFundamentalMonitorHandler(configured)(concentrationEvent())
      expect(JSON.parse(response.body).data).toMatchObject({ notificationStatus: 'NO_NOTIFICATION', monitoring: { status: 'EVIDENCE_UNAVAILABLE' } })
      expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
      expect(configured.notificationRepository.create).not.toHaveBeenCalled()
    }
    const atLimit = companyOptions({ cashUsd: 300 })
    const response = await createLongTermFundamentalMonitorHandler(atLimit)(concentrationEvent())
    expect(JSON.parse(response.body).data).toMatchObject({ notificationStatus: 'NO_NOTIFICATION', monitoring: { status: 'WITHIN_LIMIT',
      allocation: { currentPercent: 25, limitPercent: 25 } } })
    expect(atLimit.notificationRepository.create).not.toHaveBeenCalled()
  })

  it('adds only an aligned VTI mark to the direct portfolio value', async () => {
    const configured = companyOptions({ holdings: [{ symbol: 'AAPL', quantity: 1 }, { symbol: 'VTI', quantity: 0.5 }] })
    const vtiQuote = { ...companyQuote, symbol: 'VTI', price: 400, instrumentIdentity: { mic: 'ARCX', currency: 'USD' } }
    const getQuote = configured.marketDataService.getQuote
    getQuote.mockResolvedValueOnce(companyQuote).mockResolvedValueOnce(vtiQuote)
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const response = await handler(concentrationEvent())
    expect(JSON.parse(response.body).data).toMatchObject({ notificationStatus: 'NO_NOTIFICATION',
      monitoring: { status: 'WITHIN_LIMIT', allocation: { currentPercent: 25, limitPercent: 25 },
        companion: { marketValueUsd: 200, fundLookthroughIncluded: false } } })
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'VTI'])
    getQuote.mockClear()
    getQuote.mockResolvedValueOnce(companyQuote).mockResolvedValueOnce({ ...vtiQuote,
      provenance: { ...vtiQuote.provenance, observedAt: '2026-11-30T17:58:00Z' } })
    expect(JSON.parse((await handler(concentrationEvent())).body).data).toMatchObject({ notificationStatus: 'NO_NOTIFICATION',
      monitoring: { status: 'EVIDENCE_UNAVAILABLE', allocation: null }, })
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'VTI'])
    getQuote.mockClear()
    getQuote.mockResolvedValueOnce({ ...companyQuote, provenance: { ...companyQuote.provenance, fallbackUsed: true } })
    expect(JSON.parse((await handler(concentrationEvent())).body).data.monitoring.status).toBe('EVIDENCE_UNAVAILABLE')
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL'])
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
  })

  it('rejects unsafe quote responses and unsupported check types', async () => {
    const configured = companyOptions()
    const handler = createLongTermFundamentalMonitorHandler(configured)
    expect((await handler(event({ checkType: 'unsupported' }))).statusCode).toBe(400)
    expect((await handler(event({ symbol: 'VTI', checkType: 'concentration' }))).statusCode).toBe(400)
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    for (const invalidQuote of [{ symbol: 'MSFT' }, { instrumentIdentity: { mic: 'XNAS', currency: 'CAD' } },
      { instrumentIdentity: { mic: 'XNYS', currency: 'USD' } },
      { provenance: { ...companyQuote.provenance, fallbackUsed: true } },
      { provenance: { ...companyQuote.provenance, observedAt: '2026-11-30T17:58:00Z' } }]) {
      configured.marketDataService.getQuote.mockResolvedValueOnce({ ...companyQuote, ...invalidQuote })
      const response = await handler(concentrationEvent())
      expect(JSON.parse(response.body).data).toMatchObject({ notificationStatus: 'NO_NOTIFICATION',
        monitoring: { status: 'EVIDENCE_UNAVAILABLE', price: null } })
    }
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
  })

  it('checks a held issuer against the shared modeled entry limit and records one review alert', async () => {
    const packet = makePacket()
    const valuation = buildValuationAnalysis({ packet, assumptions: getValuationAssumptions('AAPL') })
    expect(valuation.status).toBe('AVAILABLE')
    const baseUsd = valuation.intrinsicValueRange.base
    const entryLimitUsd = Math.floor(baseUsd * 75) / 100
    const configured = companyOptions({ asOfDate: RETRIEVED_AT.slice(0, 10) })
    configured.clock = () => RETRIEVED_AT
    const priceAtLimit = { ...companyQuote, price: entryLimitUsd, provenance: { ...companyQuote.provenance, observedAt: RETRIEVED_AT } }
    configured.marketDataService.getQuote.mockResolvedValue(priceAtLimit)
    const handler = createLongTermFundamentalMonitorHandler(configured)
    const request = event({ checkType: 'valuation' })
    expect(JSON.parse((await handler(request)).body).data).toMatchObject({
      notificationStatus: 'created', monitoring: { status: 'IN_REVIEW_RANGE', price: { value: entryLimitUsd },
        valuationReview: { baseUsd, entryLimitUsd, minimumMarginOfSafetyPercent: 25, sourceUrl: packet.filings.latest10K.sourceUrl },
        boundaries: { automaticExecution: false, governedTradingAuthority: false, humanReviewRequired: true } },
    })
    expect(configured.fundamentalService.read).toHaveBeenCalledExactlyOnceWith('AAPL')
    expect(configured.marketDataService.getQuote).toHaveBeenCalledExactlyOnceWith('AAPL', expect.objectContaining({
      providerIdentity: { exchange: 'NASDAQ', compatibleMics: ['XNGS', 'XNAS'] },
    }))
    expect(JSON.parse((await handler(request)).body).data.notificationStatus).toBe('duplicate')
    const alerts = configured.notificationRepository.create.mock.calls.map(([alert]) => alert)
    expect(alerts[0].id).toBe(alerts[1].id)
    expect(alerts[0].sourceEventReference).toEqual({ eventType: 'COMPANY_VALUATION_IN_REVIEW_RANGE', id: packet.filings.latest10K.accessionNumber })
    configured.marketDataService.getQuote.mockResolvedValueOnce({ ...priceAtLimit, price: entryLimitUsd + 0.01 })
    expect(JSON.parse((await handler(request)).body).data).toMatchObject({ notificationStatus: 'NO_NOTIFICATION',
      monitoring: { status: 'ABOVE_REVIEW_RANGE' } })
    configured.marketDataService.getQuote.mockResolvedValueOnce({ ...priceAtLimit,
      provenance: { ...priceAtLimit.provenance, observedAt: new Date(Date.parse(RETRIEVED_AT) - 120_000).toISOString() } })
    expect(JSON.parse((await handler(request)).body).data.monitoring.status).toBe('EVIDENCE_UNAVAILABLE')
    expect(configured.notificationRepository.create).toHaveBeenCalledTimes(2)
    expect(configured.thesisRepository.listVersionHistory).not.toHaveBeenCalled()
  })

  it('checks valuation eligibility and current evidence before acquiring a price', async () => {
    const stale = companyOptions({ asOfDate: '2026-11-15' })
    const staleHandler = createLongTermFundamentalMonitorHandler(stale)
    const request = event({ checkType: 'valuation' })
    expect(JSON.parse((await staleHandler(request)).body).data.monitoring.status).toBe('EVIDENCE_UNAVAILABLE')
    expect(stale.fundamentalService.read).not.toHaveBeenCalled()
    expect(stale.marketDataService.getQuote).not.toHaveBeenCalled()
    const configured = companyOptions({ holdings: [{ symbol: 'MSFT', quantity: 1 }], asOfDate: MICROSOFT_RETRIEVED_AT.slice(0, 10) })
    configured.clock = () => MICROSOFT_RETRIEVED_AT
    configured.fundamentalService.read.mockResolvedValue(microsoftEarningsPacket())
    const handler = createLongTermFundamentalMonitorHandler(configured)
    expect((await handler(event({ symbol: 'NVDA', checkType: 'valuation' }))).statusCode).toBe(400)
    expect((await handler(event({ symbol: 'AAPL', checkType: 'valuation' }))).statusCode).toBe(422)
    expect(JSON.parse((await handler(event({ symbol: 'MSFT', checkType: 'valuation' }))).body).data.monitoring.status).toBe('EVIDENCE_UNAVAILABLE')
    expect(configured.fundamentalService.read).toHaveBeenCalledExactlyOnceWith('MSFT')
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
  })

  it('uses the qualified lease-aware model for a held Microsoft position', async () => {
    const configured = companyOptions({ holdings: [{ symbol: 'MSFT', quantity: 1 }], asOfDate: MICROSOFT_RETRIEVED_AT.slice(0, 10) })
    configured.clock = () => MICROSOFT_RETRIEVED_AT
    configured.fundamentalService.read.mockResolvedValue(microsoftEarningsPacket({ complete: true }))
    configured.marketDataService.getQuote.mockResolvedValue({ ...companyQuote, symbol: 'MSFT', price: 70,
      provenance: { ...companyQuote.provenance, observedAt: MICROSOFT_RETRIEVED_AT } })
    const response = await createLongTermFundamentalMonitorHandler(configured)(event({ symbol: 'MSFT', checkType: 'valuation' }))
    expect(JSON.parse(response.body).data).toMatchObject({ notificationStatus: 'created', monitoring: { status: 'IN_REVIEW_RANGE',
      valuationReview: { baseUsd: 101.7096, entryLimitUsd: 76.28 } } })
  })
})
