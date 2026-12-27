import { describe, expect, it, vi } from 'vitest'
import { buildLongTermRecommendationEvidence } from '../lib/intelligence/longTermRecommendationEvidence.js'
import { createLongTermRecommendationRepository } from '../lib/intelligence/longTermRecommendationRepository.js'
import { createLongTermRecommendationRecordsHandler } from '../netlify/functions/long-term-recommendation-records.js'

const NOW = '2026-11-29T20:00:00Z'
const RECORD_ID = 'long-term-recommendation-0123456789abcdef0123456789abcdef'
const scopeSnapshot = { decisionDomain: 'LONG_TERM_INVESTMENT', accountId: 'fidelity-roth-ira', evidenceClassification: 'OWNER_REPORTED_UNVERIFIED',
  asOfDate: '2026-11-29', holdings: [], boundaries: { brokerageConnected: false, liveBrokerExecution: 'NEVER' } }
const accountRecord = { id: 'account-v1', payload: { contentFingerprint: 'account-fingerprint', snapshot: scopeSnapshot } }
function composed(recommendation = 'WAIT', eligibility = 'ELIGIBLE_FOR_HUMAN_REVIEW') {
  return { generatedAt: NOW, accountRecord, accountContext: scopeSnapshot,
    fundamentalEvidence: { symbol: 'AAPL', issuer: { name: 'Apple Inc.', cik: '0000320193', exchange: 'Nasdaq', mic: 'XNAS' },
      retrievedAt: NOW, freshness: { status: 'FRESH' }, completeness: { ratio: 1 }, filings: {}, sourceUrls: {} },
    filingDocumentEvidence: { retrievedAt: NOW, filing: { accessionNumber: 'annual' }, documentHash: 'document-hash' },
    thesisReview: { reviewFingerprint: 'thesis-review', reviewedAt: NOW },
    intelligence: { symbol: 'AAPL', recommendation, recommendationEligibility: eligibility,
      evidenceQuality: { completeness: '6/6', freshness: 'FRESH', consistency: 'CONSISTENT' },
      price: { value: 140, source: 'fixture-provider', asOf: NOW, expiresAt: '2026-11-29T20:01:30Z', dataStatus: 'LIVE', mic: 'XNAS', currency: 'USD' },
      valuation: { intrinsicValueRange: { low: 160, base: 180, high: 220 }, assumptionProfileVersion: 'aapl-v1', modelFact: false },
      marginOfSafetyPercent: 22.22, actionPolicy: { version: 'policy-v1', fingerprint: 'policy-fingerprint' },
      actionReasons: ['below buy threshold'], missingEvidence: [], sizing: { status: 'WITHHELD' }, nextAction: 'MONITOR_AND_REVIEW' } }
}

const membership = (role = 'owner') => ({ getMembership: async (_organizationId, userId) => ({ organizationId: 'org-a', userId, role, status: 'active' }) })
function event({ method = 'GET', query = {}, body } = {}) {
  return { httpMethod: method, headers: { authorization: 'Bearer token', ...(method === 'POST' ? { 'x-csrf-token': 'test-csrf', 'content-type': 'application/json' } : {}) },
    queryStringParameters: method === 'GET' ? { organizationId: 'org-a', symbol: 'AAPL', ...query } : {}, ...(body ? { body: JSON.stringify(body) } : {}) }
}
function options(overrides = {}) {
  return { decisionComposer: vi.fn(async () => composed()), accountContextRepository: { getLatest: vi.fn(async () => accountRecord) },
    marketDataService: { getQuote: vi.fn(async () => null) },
    recommendationRepository: { listHistory: vi.fn(async () => []), saveReviewed: vi.fn(async () => ({ ok: true, idempotent: false, record: { id: 'record-v1' } })) },
    clock: () => NOW, authorizationService: { assert: () => ({ allowed: true }) }, organizationMembershipRepository: membership(),
    repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() }, env: { NODE_ENV: 'test' }, ...overrides }
}

describe('long-term recommendation records API', () => {
  it('reports review follow-up counts without provider access or writes and rejects unscoped requests', async () => {
    const query = vi.fn(async () => ({ rows: [{ action: 'WAIT', saved: 3, observed: 2 }, { action: 'BUY', saved: 1, observed: 0 },
      { action: null, saved: 1, observed: 0 }] }))
    const configured = options({ recommendationRepository: createLongTermRecommendationRepository({ database: { connected: true, query } }) })
    const handler = createLongTermRecommendationRecordsHandler(configured)
    const request = { ...event(), queryStringParameters: { organizationId: 'org-a', view: 'coverage' } }
    expect((await handler({ ...request, headers: {} })).statusCode).toBe(401)
    expect((await handler({ ...request, queryStringParameters: { organizationId: 'other-org', view: 'coverage' } })).statusCode).toBe(403)
    for (const input of [{ asOf: NOW }, { symbol: 'AAPL' }, { accountId: 'paper-portfolio' }, { userId: 'other-user' }, { teamWorkspaceId: 'other-team' }]) {
      expect((await handler({ ...request, queryStringParameters: { ...request.queryStringParameters, ...input } })).statusCode).toBe(400)
    }
    expect((await handler(event({ method: 'POST', body: { organizationId: 'org-a', view: 'coverage' } }))).statusCode).toBe(400)
    expect(query).not.toHaveBeenCalled()

    const response = await handler(request)
    expect(response.statusCode).toBe(200)
    const data = JSON.parse(response.body).data
    expect(data).toMatchObject({ accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', readOnly: true,
      actualOwnerInvestment: false, reviewCoverage: { from: '2026-08-31T20:00:00.000Z', through: '2026-11-29T20:00:00.000Z',
        windowDays: 90, unclassified: 1, counts: expect.arrayContaining([{ action: 'WAIT', saved: 3, observed: 2 },
          { action: 'BUY', saved: 1, observed: 0 }, { action: 'HOLD', saved: 0, observed: 0 }]) } })
    expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^WITH scoped_records AS/), ['org-a', null,
      'local-development:local-operator', 'fidelity-roth-ira', 'LONG_TERM_INVESTMENT', 'long-term-recommendation-record-v1',
      'long-term-recommendation-observation-v1', '2026-08-31T20:00:00.000Z', '2026-11-29T20:00:00.000Z'])
    expect(configured.decisionComposer).not.toHaveBeenCalled()
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
  })

  it('distinguishes unavailable review persistence from an empty account', async () => {
    const query = vi.fn()
    const handler = createLongTermRecommendationRecordsHandler(options({
      recommendationRepository: createLongTermRecommendationRepository({ database: { connected: false, query } }),
    }))
    const result = await handler({ ...event(), queryStringParameters: { organizationId: 'org-a', view: 'coverage' } })
    expect(result.statusCode).toBe(503)
    expect(query).not.toHaveBeenCalled()
  })

  it('lists only authenticated tenant/user/Roth-scoped immutable history', async () => {
    const configured = options()
    const handler = createLongTermRecommendationRecordsHandler(configured)
    expect((await handler({ ...event(), headers: {} })).statusCode).toBe(401)
    expect((await handler(event({ query: { organizationId: 'other-org' } }))).statusCode).toBe(403)
    const response = await handler(event())
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data).toMatchObject({ symbol: 'AAPL', accountId: 'fidelity-roth-ira', readOnly: true,
      simulatedPerformanceOnly: true, actualOwnerInvestment: false, records: [] })
    expect(configured.recommendationRepository.listHistory).toHaveBeenCalledExactlyOnceWith({ symbol: 'AAPL', scope: expect.objectContaining({
      organizationId: 'org-a', userId: 'local-development:local-operator', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }), limit: undefined })
    expect(configured.decisionComposer).not.toHaveBeenCalled()
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(configured.recommendationRepository.saveReviewed).not.toHaveBeenCalled()
  })

  it('regenerates eligible evidence server-side and appends only after exact Save Review', async () => {
    const configured = options()
    configured.marketDataService.getQuote.mockResolvedValue({ symbol: 'VTI', price: 200, instrumentIdentity: { mic: 'ARCX', currency: 'USD' },
      provenance: { provider: 'twelvedata', dataStatus: 'LIVE', observedAt: NOW, fallbackUsed: false } })
    const expected = buildLongTermRecommendationEvidence({ composed: composed(), accountRecord }).reviewFingerprint
    const response = await createLongTermRecommendationRecordsHandler(configured)(event({ method: 'POST', body: {
      organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true, expectedReviewFingerprint: expected } }))
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data).toMatchObject({ humanSaveReview: true, simulatedPerformanceOnly: true,
      actualOwnerInvestment: false, recommendationAuthority: false, liveBrokerExecution: 'NEVER' })
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledWith({ scope: expect.objectContaining({ organizationId: 'org-a', userId: 'local-development:local-operator' }) })
    expect(configured.decisionComposer).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'AAPL', accountRecord }))
    expect(configured.recommendationRepository.saveReviewed).toHaveBeenCalledWith(expect.objectContaining({ reviewConfirmed: true,
      expectedReviewFingerprint: expected, scope: expect.objectContaining({ accountId: 'fidelity-roth-ira' }),
      evidence: expect.objectContaining({ executionCostAssumptions: null,
        benchmark: expect.objectContaining({ status: 'CAPTURED_AT_SAVE_REVIEW', mark: expect.objectContaining({ value: 200 }) }) }) }))
  })

  it('rejects missing confirmation, custom evidence and stale fingerprints before persistence', async () => {
    const configured = options()
    const handler = createLongTermRecommendationRecordsHandler(configured)
    expect((await handler(event({ method: 'POST', body: { organizationId: 'org-a', symbol: 'AAPL' } }))).statusCode).toBe(400)
    expect((await handler(event({ method: 'POST', body: { organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true,
      expectedReviewFingerprint: 'fake', recommendation: 'BUY' } }))).statusCode).toBe(400)
    const stale = await handler(event({ method: 'POST', body: { organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true,
      expectedReviewFingerprint: 'fake' } }))
    expect(stale.statusCode).toBe(409)
    expect(configured.recommendationRepository.saveReviewed).not.toHaveBeenCalled()
  })

  it.each([null, '2026-11-29T19:59:59Z'])('refuses a portfolio quote deadline of %s before persistence', async (expiresAt) => {
    const decision = composed()
    decision.intelligence.portfolioPricing = { expiresAt, mark: { symbol: 'VTI' } }
    const expected = buildLongTermRecommendationEvidence({ composed: decision, accountRecord }).reviewFingerprint
    const configured = options({ decisionComposer: vi.fn(async () => decision) })
    const response = await createLongTermRecommendationRecordsHandler(configured)(event({ method: 'POST', body: {
      organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true, expectedReviewFingerprint: expected,
    } }))
    expect(response.statusCode).toBe(409)
    expect(configured.recommendationRepository.saveReviewed).not.toHaveBeenCalled()
  })

  it('withholds optional benchmark acquisition if the primary quote lacks a valid deadline', async () => {
    const decision = composed()
    decision.intelligence.price.expiresAt = undefined
    const expected = buildLongTermRecommendationEvidence({ composed: decision, accountRecord }).reviewFingerprint
    const configured = options({ decisionComposer: vi.fn(async () => decision) })
    const response = await createLongTermRecommendationRecordsHandler(configured)(event({ method: 'POST', body: {
      organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true, expectedReviewFingerprint: expected,
    } }))
    expect(response.statusCode).toBe(409)
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
    expect(configured.recommendationRepository.saveReviewed).not.toHaveBeenCalled()
  })

  it.each([
    { benchmarkReturnsAt: '2026-11-29T20:01:31Z' },
    { researchExpiresAt: '2026-11-29T20:00:04Z', benchmarkReturnsAt: '2026-11-29T20:00:05Z' },
  ])('rechecks the evidence deadline after benchmark acquisition (%j)', async ({ researchExpiresAt, benchmarkReturnsAt }) => {
    const decision = composed()
    decision.intelligence.researchExpiresAt = researchExpiresAt
    const expected = buildLongTermRecommendationEvidence({ composed: decision, accountRecord }).reviewFingerprint
    let reviewedAt = NOW
    const configured = options({ clock: () => reviewedAt, decisionComposer: vi.fn(async () => decision) })
    configured.marketDataService.getQuote.mockImplementationOnce(async () => {
      reviewedAt = benchmarkReturnsAt
      return { symbol: 'VTI', price: 200, instrumentIdentity: { mic: 'ARCX', currency: 'USD' },
        provenance: { provider: 'twelvedata', dataStatus: 'LIVE', observedAt: NOW, fallbackUsed: false } }
    })
    const response = await createLongTermRecommendationRecordsHandler(configured)(event({ method: 'POST', body: {
      organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true, expectedReviewFingerprint: expected,
    } }))
    expect(configured.marketDataService.getQuote).toHaveBeenCalledOnce()
    expect(response.statusCode).toBe(409)
    expect(configured.recommendationRepository.saveReviewed).not.toHaveBeenCalled()
  })

  it('refuses ineligible decisions, non-owner saves and unsupported issuers', async () => {
    const ineligible = options({ decisionComposer: vi.fn(async () => composed('INSUFFICIENT_EVIDENCE', 'BLOCKED')) })
    const ineligibleResponse = await createLongTermRecommendationRecordsHandler(ineligible)(event({ method: 'POST', body: {
      organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true, expectedReviewFingerprint: 'any' } }))
    expect(ineligibleResponse.statusCode).toBe(422)
    const viewer = options({ organizationMembershipRepository: membership('viewer') })
    expect((await createLongTermRecommendationRecordsHandler(viewer)(event({ method: 'POST', body: {
      organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true, expectedReviewFingerprint: 'any' } }))).statusCode).toBe(403)
    const unsupported = options()
    expect((await createLongTermRecommendationRecordsHandler(unsupported)(event({ query: { symbol: 'SPCX' } }))).statusCode).toBe(400)
    expect(unsupported.recommendationRepository.listHistory).not.toHaveBeenCalled()
  })

  it('rejects unsupported methods', async () => {
    expect((await createLongTermRecommendationRecordsHandler(options())(event({ method: 'DELETE' }))).statusCode).toBe(405)
  })

  it.each(['XNAS', 'XNGS'])('captures a later %s quote only after a scoped, explicit Owner request', async (mic) => {
    const observedAt = '2026-11-30T20:00:10Z'
    const originalDecision = composed()
    originalDecision.intelligence.price.mic = mic
    const record = { id: RECORD_ID, payload: { evidence: buildLongTermRecommendationEvidence({ composed: originalDecision, accountRecord }) } }
    const configured = options({ clock: () => observedAt, recommendationRepository: {
      findReviewed: vi.fn(async () => record), listObservations: vi.fn(async () => []),
      saveObservation: vi.fn(async ({ observation }) => ({ record: { id: 'observation-1', payload: { observation } } })),
    } })
    const laterQuote = { symbol: 'AAPL', price: 147, instrumentIdentity: { mic, currency: 'USD' },
      provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt, fallbackUsed: false } }
    configured.marketDataService.getQuote.mockResolvedValue(laterQuote)
    const handler = createLongTermRecommendationRecordsHandler(configured)
    const body = { organizationId: 'org-a', operation: 'observe', symbol: 'AAPL', recordId: RECORD_ID, observationConfirmed: true }
    const read = await handler(event({ query: { recordId: RECORD_ID } }))
    expect(JSON.parse(read.body).data).toMatchObject({ readOnly: true, observations: [] })
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
    const response = await handler(event({ method: 'POST', body }))
    expect(response.statusCode).toBe(200)
    const { observation } = JSON.parse(response.body).data
    expect(observation.status).toBe('TARGET_ONLY')
    expect(observation).toMatchObject({ targetReturnPercent: null, priceComparability: 'TARGET_BASIS_UNVERIFIED', marks: { target: { value: laterQuote.price } } })
    expect(configured.marketDataService.getQuote).toHaveBeenCalledExactlyOnceWith('AAPL', { providerIdentity: { exchange: 'NASDAQ', compatibleMics: [mic] }, strictResearchQuote: true })
    expect(configured.recommendationRepository.findReviewed).toHaveBeenLastCalledWith({ recordId: RECORD_ID, symbol: 'AAPL',
      scope: expect.objectContaining({ organizationId: 'org-a', userId: 'local-development:local-operator', accountId: 'fidelity-roth-ira' }) })
    expect(configured.recommendationRepository.saveObservation).toHaveBeenCalledOnce()

    configured.recommendationRepository.findReviewed.mockResolvedValueOnce(null)
    expect((await handler(event({ method: 'POST', body }))).statusCode).toBe(404)
    expect((await handler(event({ method: 'POST', body: { ...body, price: 999 } }))).statusCode).toBe(400)
    const viewer = createLongTermRecommendationRecordsHandler({ ...configured, organizationMembershipRepository: membership('viewer') })
    expect((await viewer(event({ method: 'POST', body }))).statusCode).toBe(403)
    expect(configured.marketDataService.getQuote).toHaveBeenCalledTimes(1)
    expect(configured.recommendationRepository.saveObservation).toHaveBeenCalledTimes(1)

    const { evidence } = record.payload
    configured.recommendationRepository.findReviewed.mockResolvedValueOnce({ ...record, payload: { evidence: { ...evidence,
      sources: { ...evidence.sources, price: { ...evidence.sources.price, mic: undefined } } } } })
    const legacy = await handler(event({ method: 'POST', body }))
    expect(JSON.parse(legacy.body).data).toMatchObject({ savedObservation: null, observation: { reason: 'decision_time_quote_identity_required' } })
    expect(configured.marketDataService.getQuote).toHaveBeenCalledTimes(1)

    configured.marketDataService.getQuote.mockResolvedValueOnce({ ...laterQuote,
      instrumentIdentity: { ...laterQuote.instrumentIdentity, mic: mic === 'XNAS' ? 'XNGS' : 'XNAS' } })
    const mismatched = await handler(event({ method: 'POST', body }))
    expect(JSON.parse(mismatched.body).data).toMatchObject({ savedObservation: null, observation: { reason: 'qualified_forward_target_quote_required' } })
    expect(configured.recommendationRepository.saveObservation).toHaveBeenCalledTimes(1)
  })
})
