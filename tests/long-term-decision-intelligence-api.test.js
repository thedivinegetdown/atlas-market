import { describe, expect, it, vi } from 'vitest'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'
import { buildStructuredInvestmentThesis } from '../lib/research/investmentThesisEngine.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'
import { createLongTermDecisionIntelligenceHandler } from '../netlify/functions/long-term-decision-intelligence.js'
import { createLongTermRecommendationRecordsHandler } from '../netlify/functions/long-term-recommendation-records.js'
import { issueCsrfToken } from '../lib/security/csrfProtection.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture, appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'

const fundamentalEvidence = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
const filingDocumentEvidence = buildFilingDocumentEvidence({ identity: { ...APPLE_IDENTITY, symbol: 'AAPL' },
  filing: { accessionNumber: '0000320193-24-000123', form: '10-K', filed: '2024-11-01', reportDate: '2024-09-28', primaryDocument: 'aapl-20240928.htm' },
  documentResult: { ok: true, text: appleAnnualFilingHtmlFixture(), sourceUrl: 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm', retrievedAt: RETRIEVED_AT } })
const priceEvidence = { symbol: 'AAPL', price: 180, provenance: { dataStatus: 'LIVE', provider: 'fixture-provider', asOf: RETRIEVED_AT } }
const valuation = buildValuationAnalysis({ packet: fundamentalEvidence, assumptions: getValuationAssumptions('AAPL'), priceEvidence })
const thesis = buildStructuredInvestmentThesis({ packet: fundamentalEvidence, valuation, filingEvidence: filingDocumentEvidence })
const snapshot = normalizeOwnerPortfolioInput({ decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2025-05-10', cashUsd: 200,
  totalContributionsUsd: 200, holdings: [] }, { now: RETRIEVED_AT }).data
const authentication = { authenticate: async () => ({ ok: true, user: { id: 'user-a', status: 'active' }, session: { id: 'session-a', userId: 'user-a', status: 'active', expiresAt: '2099-01-01T00:00:00.000Z' } }) }
const membership = { getMembership: async () => ({ organizationId: 'org-a', userId: 'user-a', role: 'viewer', status: 'active' }) }
const event = (query = {}) => ({ httpMethod: 'GET', headers: { authorization: 'Bearer token' }, queryStringParameters: { organizationId: 'org-a', symbol: 'AAPL', ...query } })
const options = (overrides = {}) => ({ fundamentalService: { readResearchEvidence: vi.fn(async () => ({ fundamentalEvidence, filingDocumentEvidence })) },
  marketDataService: { getQuote: vi.fn(async () => ({ symbol: 'AAPL', price: 180, provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt: RETRIEVED_AT } })) },
  thesisRepository: { listVersionHistory: vi.fn(async () => [{ id: 'review-v1', created_at: RETRIEVED_AT, payload: { thesis, reviewedAt: RETRIEVED_AT } }]) },
  accountContextRepository: { getLatest: vi.fn(async () => ({ id: 'account-v1', payload: { snapshot } })) }, clock: () => RETRIEVED_AT,
  authProvider: authentication, authorizationService: { assert: () => ({ allowed: true }) }, organizationMembershipRepository: membership,
  repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() }, env: { NODE_ENV: 'test' }, ...overrides })

describe('long-term Decision Intelligence API', () => {
  it('requires authentication and accepts only server-owned symbol input', async () => {
    const configured = options()
    const handler = createLongTermDecisionIntelligenceHandler(configured)
    expect((await handler({ ...event(), headers: {} })).statusCode).toBe(401)
    expect((await handler(event({ price: '1' }))).statusCode).toBe(400)
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
  })

  it('composes scoped evidence and returns policy-gated WAIT without sizing', async () => {
    const configured = options()
    const response = await createLongTermDecisionIntelligenceHandler(configured)(event())
    expect(response.statusCode).toBe(200)
    const data = JSON.parse(response.body).data
    expect(data).toMatchObject({ readOnly: true, serverOwnedEvidence: true, decisionDomain: 'LONG_TERM_INVESTMENT', accountId: 'fidelity-roth-ira',
      recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER',
      recommendationReview: { eligibility: 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW', reviewFingerprint: expect.any(String), observedAt: RETRIEVED_AT },
      longTermDecisionIntelligence: { recommendation: 'WAIT', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', sizing: { status: 'WITHHELD' },
        actionPolicy: { version: 'long-term-action-policy-v3' } } })
    expect(configured.thesisRepository.listVersionHistory).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'AAPL', scope: expect.objectContaining({ organizationId: 'org-a', userId: 'user-a', accountId: 'fidelity-roth-ira' }) }))
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledWith({ scope: expect.objectContaining({ decisionDomain: 'LONG_TERM_INVESTMENT', accountId: 'fidelity-roth-ira' }) })
  })

  it('reports exact blockers when matching reviewed thesis and account context are absent', async () => {
    const configured = options({ thesisRepository: { listVersionHistory: vi.fn(async () => []) }, accountContextRepository: { getLatest: vi.fn(async () => null) } })
    const response = await createLongTermDecisionIntelligenceHandler(configured)(event())
    const decision = JSON.parse(response.body).data.longTermDecisionIntelligence
    expect(decision.recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(decision.missingEvidence.map((item) => item.key)).toEqual(['reviewedThesis', 'ownerAccountContext'])
  })

  it('applies the fixed policy to an eligible discounted fixture without accepting client thresholds', async () => {
    const eligiblePrice = valuation.intrinsicValueRange.base * 0.7
    const configured = options({ marketDataService: { getQuote: vi.fn(async () => ({ symbol: 'AAPL', price: eligiblePrice,
      provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt: RETRIEVED_AT } })) } })
    const response = await createLongTermDecisionIntelligenceHandler(configured)(event())
    const decision = JSON.parse(response.body).data.longTermDecisionIntelligence
    expect(decision).toMatchObject({ recommendation: 'BUY', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', marginOfSafetyPercent: 30,
      price: { expiresAt: '2025-05-10T12:01:30.000Z' }, researchContext: { facts: expect.arrayContaining([
        expect.objectContaining({ label: 'Latest annual free cash flow', evidence: expect.objectContaining({ form: '10-K', sourceUrl: expect.stringContaining('sec.gov') }) }),
      ]), risks: expect.any(Array), invalidationCriteria: expect.any(Array), gaps: expect.arrayContaining(['Competitive position and counterarguments']) },
      sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 50, allocationImpactPercent: 25,
        classification: 'OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN' }, nextAction: 'HUMAN_REVIEW_REQUIRED',
      actionPolicy: { version: 'long-term-action-policy-v3' }, boundaries: { recommendationAuthority: false, liveBrokerExecution: 'NEVER' } })
  })

  it('confirms an eligible plan across both endpoints with fresh SEC retrieval times and a session-bound CSRF token', async () => {
    let now = RETRIEVED_AT
    const configured = options({ clock: () => now, organizationMembershipRepository: { getMembership: async () => ({
      organizationId: 'org-a', userId: 'user-a', role: 'owner', status: 'active',
    }) }, fundamentalService: { readResearchEvidence: async () => ({
      fundamentalEvidence: buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: now }),
      filingDocumentEvidence: { ...filingDocumentEvidence, retrievedAt: now },
    }) } })
    const evaluation = await createLongTermDecisionIntelligenceHandler(configured)(event())
    const { reviewFingerprint } = JSON.parse(evaluation.body).data.recommendationReview
    const recommendationRepository = { saveReviewed: vi.fn(async () => ({ ok: true, record: { id: 'saved-review' } })) }
    const save = createLongTermRecommendationRecordsHandler({ ...configured, recommendationRepository })
    const { user, session } = await authentication.authenticate()
    const csrf = issueCsrfToken({ bearerToken: 'token', user, session }).token
    const request = { httpMethod: 'POST', headers: { authorization: 'Bearer token', 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true, expectedReviewFingerprint: reviewFingerprint }) }
    now = new Date(Date.parse(RETRIEVED_AT) + 10_000).toISOString()
    expect((await save({ ...request, headers: { ...request.headers, 'x-csrf-token': 'invalid' } })).statusCode).toBe(403)
    expect(recommendationRepository.saveReviewed).not.toHaveBeenCalled()
    expect((await save(request)).statusCode).toBe(200)
    expect(recommendationRepository.saveReviewed).toHaveBeenCalledWith(expect.objectContaining({ expectedReviewFingerprint: reviewFingerprint,
      scope: expect.objectContaining({ userId: 'user-a', organizationId: 'org-a', accountId: 'fidelity-roth-ira' }) }))
    configured.marketDataService.getQuote.mockResolvedValueOnce({ symbol: 'AAPL', price: 181,
      provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt: now } })
    expect((await save(request)).statusCode).toBe(409)
    expect(recommendationRepository.saveReviewed).toHaveBeenCalledTimes(1)
  })

  it('never substitutes quote receipt time for a missing source observation', async () => {
    const configured = options({ marketDataService: { getQuote: async () => ({ symbol: 'AAPL', price: 150, updatedAt: RETRIEVED_AT,
      provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt: null } }) } })
    const response = await createLongTermDecisionIntelligenceHandler(configured)(event())
    expect(JSON.parse(response.body).data.longTermDecisionIntelligence).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', price: null })
  })
})
