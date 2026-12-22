import { describe, expect, it, vi } from 'vitest'
import { buildLongTermRecommendationEvidence } from '../lib/intelligence/longTermRecommendationEvidence.js'
import { createLongTermRecommendationRepository } from '../lib/intelligence/longTermRecommendationRepository.js'

const scope = { organizationId: 'org-a', teamWorkspaceId: 'team-a', userId: 'owner-a', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }
const accountRecord = { id: 'account-v1', payload: { contentFingerprint: 'account-fingerprint', snapshot: {
  evidenceClassification: 'OWNER_REPORTED_UNVERIFIED', asOfDate: '2026-11-29' } } }
function composed(overrides = {}) {
  return { generatedAt: '2026-11-29T20:00:00Z', fundamentalEvidence: { symbol: 'AAPL', issuer: { name: 'Apple Inc.', cik: '0000320193', exchange: 'Nasdaq', mic: 'XNAS' },
    retrievedAt: '2026-11-29T19:00:00Z', freshness: { status: 'FRESH' }, completeness: { ratio: 1 },
    filings: { latest10K: { accessionNumber: 'annual' }, latest10Q: { accessionNumber: 'quarterly' } }, sourceUrls: { companyFacts: 'https://www.sec.gov/facts' } },
  filingDocumentEvidence: { retrievedAt: '2026-11-29T19:01:00Z', filing: { accessionNumber: 'annual' }, documentSha256: 'document-hash', sourceUrl: 'https://www.sec.gov/filing' },
  thesisReview: { reviewFingerprint: 'thesis-review', reviewedAt: '2026-11-29T18:00:00Z' },
  intelligence: { symbol: 'AAPL', recommendation: 'BUY', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW',
    evidenceQuality: { completeness: '6/6', freshness: 'FRESH', consistency: 'CONSISTENT' }, price: { value: 140, source: 'provider', asOf: '2026-11-29T19:59:00Z', expiresAt:'2026-11-29T20:00:30Z',dataStatus: 'LIVE' },
    valuation: { intrinsicValueRange: { low: 180, base: 200, high: 240 }, assumptionProfileVersion: 'aapl-v1', modelFact: false }, marginOfSafetyPercent: 30,
    actionPolicy: { version: 'policy-v1', fingerprint: 'policy-fingerprint' }, actionReasons: ['threshold met'], missingEvidence: [],
    sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 50, proposedShareQuantity: 0.357143 }, nextAction: 'HUMAN_REVIEW_REQUIRED' }, ...overrides }
}

describe('long-term recommendation-time evidence', () => {
  it('builds a deterministic immutable review artifact without claiming actual investment performance', () => {
    const first = buildLongTermRecommendationEvidence({ composed: composed(), accountRecord })
    const second = buildLongTermRecommendationEvidence({ composed: composed({ generatedAt: '2026-11-29T20:01:00Z' }), accountRecord })
    expect(first).toMatchObject({ version: 'long-term-recommendation-evidence-v3', symbol: 'AAPL', eligibility: 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW',
      decision: { recommendation: 'BUY', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW' },
      sources: { ownerAccount: { recordId: 'account-v1', contentFingerprint: 'account-fingerprint' }, price: { value: 140 },
        reviewedThesis: { reviewFingerprint: 'thesis-review' } },
      benchmark: { symbol: 'VTI', status: 'NOT_CAPTURED' }, boundaries: { simulatedPerformanceOnly: true, actualOwnerInvestment: false,
        recommendationAuthority: false, liveBrokerExecution: 'NEVER' } })
    expect(first.reviewFingerprint).toBe(second.reviewFingerprint)
    expect(first.observedAt).not.toBe(second.observedAt)
    expect(Object.isFrozen(first)).toBe(true)
  })

  it('binds material evidence and preserves retrieval provenance across repeated acquisition', () => {
    const input = composed()
    const build = (value) => buildLongTermRecommendationEvidence({ composed: value, accountRecord })
    const first = build(input)
    const refreshed = build({ ...input, fundamentalEvidence: { ...input.fundamentalEvidence, retrievedAt: '2026-11-29T19:02:00Z' },
      filingDocumentEvidence: { ...input.filingDocumentEvidence, retrievedAt: '2026-11-29T19:03:00Z' } })
    expect(refreshed.reviewFingerprint).toBe(first.reviewFingerprint)
    expect(refreshed.sources.filing.retrievedAt).toBe('2026-11-29T19:03:00Z')
    expect(first.sources.filing.documentHash).toBe('document-hash')
    expect(build({ ...input, filingDocumentEvidence: { ...input.filingDocumentEvidence, documentSha256: 'changed' } }).reviewFingerprint).not.toBe(first.reviewFingerprint)
    expect(build({ ...input, fundamentalEvidence: { ...input.fundamentalEvidence, metrics: { revenue: 100 } } }).reviewFingerprint).not.toBe(first.reviewFingerprint)
    expect(build({ ...input, intelligence: { ...input.intelligence, price: { ...input.intelligence.price, value: 141 } } }).reviewFingerprint).not.toBe(first.reviewFingerprint)
  })

  it('marks blocked decisions ineligible for persistence', () => {
    const evidence = buildLongTermRecommendationEvidence({ composed: composed({ intelligence: { symbol: 'AAPL', recommendation: 'INSUFFICIENT_EVIDENCE', recommendationEligibility: 'BLOCKED' } }), accountRecord })
    expect(evidence.eligibility).toBe('INELIGIBLE')
  })

  it('requires Human Save Review and exact eligible evidence before append-only persistence', async () => {
    const evidence = buildLongTermRecommendationEvidence({ composed: composed(), accountRecord })
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: 'record-v1', payload: { kind: 'long-term-recommendation-record-v1' }, persisted_at:'2026-11-29T20:00:11Z' }] })
    const repository = createLongTermRecommendationRepository({ database: { connected: true, query,transaction:fn=>fn({query}) } })
    await expect(repository.saveReviewed({ evidence, scope, reviewedByUserId: 'owner-a', reviewedAt: '2026-11-29T20:02:00Z', reviewConfirmed: false,
      expectedReviewFingerprint: evidence.reviewFingerprint })).resolves.toEqual({ ok: false, code: 'human_save_review_required' })
    expect(query).not.toHaveBeenCalled()
    const result = await repository.saveReviewed({ evidence, scope, reviewedByUserId: 'owner-a', reviewedAt: '2026-11-29T20:00:10Z', reviewConfirmed: true,
      expectedReviewFingerprint: evidence.reviewFingerprint })
    expect(result).toMatchObject({ ok: true, idempotent: false })
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT (id) DO NOTHING')
    expect(query.mock.calls[0][0]).not.toContain('DO UPDATE')
    expect(query.mock.calls[0][0]).toContain('clock_timestamp() <= $7::timestamptz')
    expect(query.mock.calls[0][1][1]).toMatchObject({ symbol: 'AAPL', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' })
  })

  it('rejects ineligible or stale evidence and physically scopes history', async () => {
    const eligible = buildLongTermRecommendationEvidence({ composed: composed(), accountRecord })
    const query = vi.fn(async () => ({ rows: [{ id: 'record-v1' }] }))
    const repository = createLongTermRecommendationRepository({ database: { connected: true, query } })
    await expect(repository.saveReviewed({ evidence: { ...eligible, eligibility: 'INELIGIBLE' }, scope, reviewedByUserId: 'owner-a',
      reviewedAt: '2026-11-29T20:02:00Z', reviewConfirmed: true, expectedReviewFingerprint: eligible.reviewFingerprint }))
      .resolves.toEqual({ ok: false, code: 'long_term_recommendation_record_invalid' })
    expect(query).not.toHaveBeenCalled()
    await repository.listHistory({ symbol: 'aapl', scope, limit: 500 })
    expect(query.mock.calls[0][0]).toContain("payload->>'symbol' = $7")
    expect(query.mock.calls[0][1]).toEqual(['org-a', 'team-a', 'owner-a', 'long-term-recommendation-record-v1', 'fidelity-roth-ira', 'LONG_TERM_INVESTMENT', 'AAPL', 100])
  })
})
