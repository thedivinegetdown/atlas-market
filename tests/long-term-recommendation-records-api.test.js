import { describe, expect, it, vi } from 'vitest'
import { buildLongTermRecommendationEvidence } from '../lib/intelligence/longTermRecommendationEvidence.js'
import { createLongTermRecommendationRecordsHandler } from '../netlify/functions/long-term-recommendation-records.js'

const NOW = '2026-11-29T20:00:00Z'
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
      price: { value: 140, source: 'fixture-provider', asOf: NOW, dataStatus: 'LIVE' },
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
    recommendationRepository: { listHistory: vi.fn(async () => []), saveReviewed: vi.fn(async () => ({ ok: true, idempotent: false, record: { id: 'record-v1' } })) },
    clock: () => NOW, authorizationService: { assert: () => ({ allowed: true }) }, organizationMembershipRepository: membership(),
    repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() }, env: { NODE_ENV: 'test' }, ...overrides }
}

describe('long-term recommendation records API', () => {
  it('lists only authenticated tenant/user/Roth-scoped immutable history', async () => {
    const configured = options()
    const handler = createLongTermRecommendationRecordsHandler(configured)
    expect((await handler({ ...event(), headers: {} })).statusCode).toBe(401)
    const response = await handler(event())
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data).toMatchObject({ symbol: 'AAPL', accountId: 'fidelity-roth-ira', readOnly: true,
      simulatedPerformanceOnly: true, actualOwnerInvestment: false, records: [] })
    expect(configured.recommendationRepository.listHistory).toHaveBeenCalledWith({ symbol: 'AAPL', scope: expect.objectContaining({
      organizationId: 'org-a', userId: 'local-development:local-operator', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }), limit: undefined })
    expect(configured.decisionComposer).not.toHaveBeenCalled()
  })

  it('regenerates eligible evidence server-side and appends only after exact Save Review', async () => {
    const configured = options()
    const expected = buildLongTermRecommendationEvidence({ composed: composed(), accountRecord }).reviewFingerprint
    const response = await createLongTermRecommendationRecordsHandler(configured)(event({ method: 'POST', body: {
      organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true, expectedReviewFingerprint: expected } }))
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data).toMatchObject({ humanSaveReview: true, simulatedPerformanceOnly: true,
      actualOwnerInvestment: false, recommendationAuthority: false, liveBrokerExecution: 'NEVER' })
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledWith({ scope: expect.objectContaining({ organizationId: 'org-a', userId: 'local-development:local-operator' }) })
    expect(configured.decisionComposer).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'AAPL', accountRecord }))
    expect(configured.recommendationRepository.saveReviewed).toHaveBeenCalledWith(expect.objectContaining({ reviewConfirmed: true,
      expectedReviewFingerprint: expected, scope: expect.objectContaining({ accountId: 'fidelity-roth-ira' }) }))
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
})
