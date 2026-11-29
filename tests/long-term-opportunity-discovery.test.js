import { describe, expect, it } from 'vitest'
import { buildLongTermOpportunityDiscovery } from '../lib/discovery/longTermOpportunityDiscovery.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'

function candidate(symbol, recommendation = 'BUY', overrides = {}) {
  const identities = { AAPL: ['0000320193', 'Apple Inc.'], MSFT: ['0000789019', 'MICROSOFT CORP'], NVDA: ['0001045810', 'NVIDIA CORP'] }
  const [cik, name] = identities[symbol] ?? ['0000000000', 'Unknown']
  const thesis = { reviewFingerprint: `${symbol}-review` }
  return { symbol, fundamentalEvidence: { symbol, status: 'AVAILABLE', freshness: { status: 'FRESH' }, issuer: { symbol, cik, name },
    ratios: { operatingMargin: { value: 30 }, netMargin: { value: 24 }, freeCashFlowMargin: { value: 26 }, debtToEquity: { value: 1.2 } },
    growth: { revenue: { value: 8 } } }, filingDocumentEvidence: { status: 'AVAILABLE' },
    valuation: { status: 'AVAILABLE', intrinsicValueRange: { base: 200 } }, priceEvidence: { price: 140, provenance: { dataStatus: 'LIVE' } },
    liquidityEvidence: { status: 'AVAILABLE', eligible: true }, portfolioCompatibility: { status: 'AVAILABLE', compatible: true }, thesis,
    thesisReview: { status: 'REVIEWED', reviewFingerprint: thesis.reviewFingerprint }, decision: { recommendation, recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW' }, ...overrides }
}

describe('bounded long-term opportunity discovery', () => {
  it('ranks only fully evidenced BUY/ADD opportunities using transparent components', () => {
    const result = buildLongTermOpportunityDiscovery({ candidates: [candidate('MSFT', 'ADD'), candidate('AAPL', 'BUY')], generatedAt: '2026-11-29T12:00:00Z' })
    expect(result.qualified.map((item) => item.symbol)).toEqual(['AAPL', 'MSFT'])
    expect(result.qualified[0]).toMatchObject({ classification: 'QUALIFIED', recommendation: 'BUY', rankingScore: 100,
      scoreComponents: { financialQuality: 50, valuation: 30, decision: 20, marginOfSafetyPercent: 30 }, blockers: [] })
    expect(result.boundaries).toMatchObject({ boundedCandidateLimit: 25, providerAcquisitionPerformed: false, unrestrictedScanning: false,
      missingEvidenceRankedFavorably: false, recommendationAuthority: false, liveBrokerExecution: 'NEVER' })
  })

  it('classifies complete HOLD/WAIT decisions as watch rather than qualified', () => {
    const result = buildLongTermOpportunityDiscovery({ candidates: [candidate('AAPL', 'WAIT'), candidate('NVDA', 'HOLD')] })
    expect(result.qualified).toEqual([])
    expect(result.watch.map((item) => item.symbol)).toEqual(['NVDA', 'AAPL'])
    expect(result.watch.every((item) => item.rankingScore !== null)).toBe(true)
  })

  it('blocks missing evidence and never assigns it a ranking score', () => {
    const missing = candidate('MSFT', 'BUY', { valuation: { status: 'INSUFFICIENT_EVIDENCE' }, liquidityEvidence: null })
    const result = buildLongTermOpportunityDiscovery({ candidates: [missing, candidate('SPCX', 'BUY')] })
    expect(result.qualified).toEqual([])
    expect(result.blocked).toHaveLength(2)
    expect(result.blocked[0].rankingScore).toBeNull()
    expect(result.blocked[0].blockers.map((item) => item.stage)).toEqual(['valuation', 'riskLiquidity'])
    expect(result.blocked[1].blockers.map((item) => item.stage)).toContain('securityIdentity')
  })

  it('fails closed for non-positive valuation inputs', () => {
    const result = buildLongTermOpportunityDiscovery({
      candidates: [
        candidate('AAPL', 'BUY', { priceEvidence: { price: -1, provenance: { dataStatus: 'LIVE' } } }),
        candidate('MSFT', 'BUY', { valuation: { status: 'AVAILABLE', intrinsicValueRange: { base: 0 } } }),
      ],
    })
    expect(result.blocked).toHaveLength(2)
    expect(result.blocked.every((item) => item.rankingScore === null)).toBe(true)
    expect(result.blocked.every((item) => item.blockers.some((blocker) => blocker.stage === 'valuation'))).toBe(true)
  })

  it('uses the real Fundamental Evidence Packet growth contract', () => {
    const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY,
      acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
    const result = buildLongTermOpportunityDiscovery({ candidates: [candidate('AAPL', 'BUY', { fundamentalEvidence: packet })] })
    expect(packet.growth.revenue).toBeDefined()
    expect(result.blocked).toEqual([])
    expect(result.qualified[0]).toMatchObject({ symbol: 'AAPL', scoreComponents: { financialQuality: 50 } })
  })

  it('bounds supplied candidates without performing acquisition or mutating inputs', () => {
    const candidates = Array.from({ length: 30 }, (_item, index) => candidate(index % 2 ? 'AAPL' : 'MSFT'))
    const before = JSON.stringify(candidates)
    const result = buildLongTermOpportunityDiscovery({ candidates })
    expect(result.evaluatedCount).toBe(25)
    expect(JSON.stringify(candidates)).toBe(before)
    expect(Object.isFrozen(result)).toBe(true)
  })
})
