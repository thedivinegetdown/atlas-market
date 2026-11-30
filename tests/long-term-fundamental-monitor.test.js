import { describe, expect, it, vi } from 'vitest'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildLongTermFundamentalMonitor } from '../lib/research/longTermFundamentalMonitor.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'
import { issueCsrfToken } from '../lib/security/csrfProtection.js'
import { createInAppNotificationsHandler } from '../netlify/functions/in-app-notifications.js'
import { createLongTermFundamentalMonitorHandler } from '../netlify/functions/long-term-fundamental-monitor.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'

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
  asOfDate = '2026-11-30', role = 'owner' } = {}) {
  const configured = options({ role })
  const snapshot = normalizeOwnerPortfolioInput({ decisionDomain: 'LONG_TERM_INVESTMENT', cashUsd: 100, holdings, asOfDate,
    vtiTargetAllocationPercent }, { now: ALLOCATION_TIME }).data
  configured.clock = () => ALLOCATION_TIME
  configured.accountContextRepository.getLatest.mockResolvedValue({ id: 'reviewed-roth-snapshot', payload: { snapshot } })
  configured.marketDataService = { getQuote: vi.fn(async () => ({
    symbol: 'VTI', price: 400, instrumentIdentity: { mic: 'ARCX', currency: 'USD' },
    provenance: { provider: 'test-feed', observedAt: ALLOCATION_TIME, dataStatus: 'LIVE', fallbackUsed: false },
  })) }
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

  it('rejects viewer checks and unheld issuers before acquiring filing data', async () => {
    const denied = options({ role: 'viewer' })
    const noPosition = options({ holdings: [] })
    expect((await createLongTermFundamentalMonitorHandler(denied)(event())).statusCode).toBe(403)
    expect((await createLongTermFundamentalMonitorHandler(noPosition)(event())).statusCode).toBe(422)
    expect(denied.fundamentalService.read).not.toHaveBeenCalled()
    expect(noPosition.fundamentalService.read).not.toHaveBeenCalled()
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
    { holdings: [{ symbol: 'VTI', quantity: 1 }, { symbol: 'AAPL', quantity: 1 }] },
  ])('withholds the alert and skips acquisition when the allocation evidence is incomplete (%j)', async (input) => {
    const configured = allocationOptions(input)
    const response = await createLongTermFundamentalMonitorHandler(configured)(event({ symbol: 'VTI' }))
    expect(JSON.parse(response.body).data).toMatchObject({ notificationStatus: 'NO_NOTIFICATION',
      monitoring: { status: 'EVIDENCE_UNAVAILABLE', allocation: null, event: null } })
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
    expect(configured.notificationRepository.create).not.toHaveBeenCalled()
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
})
