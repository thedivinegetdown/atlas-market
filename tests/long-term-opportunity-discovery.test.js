import { describe, expect, it } from 'vitest'
import { buildLongTermOpportunityDiscovery } from '../lib/discovery/longTermOpportunityDiscovery.js'
import { buildLongTermCapitalAlternatives } from '../lib/discovery/longTermCapitalAlternatives.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { microsoftEarningsPacket } from './fixtures/secMicrosoftEarningsFixture.js'

const NOW = '2026-11-29T12:00:00Z'
const screen = (input) => buildLongTermOpportunityDiscovery({ generatedAt: NOW, ...input })

describe('comparisons of the same reported capital', () => {
  it('requires a complete portfolio, two distinct eligible proposals and matching quantities at the limit', () => {
    const overview = { accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', status: 'MARKED', ownerReported: true,
      snapshotExpiresAt: '2026-11-29T12:00:15Z', asOfDate: '2026-11-29', cashUsd: 101.23 }
    const apple = { symbol: 'AAPL', classification: 'QUALIFIED', recommendation: 'BUY', proposedPlan: { quoteExpiresAt: '2026-11-29T12:01:30Z',
      proposedAmountUsd: 14.01, proposedShareQuantity: 0.1, limitPriceUsd: 140.1 } }
    const microsoft = { ...apple, symbol: 'MSFT', recommendation: 'ADD', proposedPlan: { ...apple.proposedPlan,
      quoteExpiresAt: '2026-11-29T12:00:59Z', proposedAmountUsd: 20.05, limitPriceUsd: 200.5 } }
    const compare = (qualified = [apple, microsoft], portfolio = overview) => buildLongTermCapitalAlternatives({
      overview: portfolio, qualified, generatedAt: NOW,
    })
    expect(compare()).toMatchObject({ availableCashUsd: 101.23, expiresAt: '2026-11-29T12:00:15.000Z',
      alternatives: [{ symbol: 'AAPL', cashRemainingUsd: 87.22 }, { symbol: 'MSFT', cashRemainingUsd: 81.18 }] })
    expect(compare([apple, microsoft], { ...overview, status: 'PARTIAL' })).toBeNull()
    expect(compare([apple, microsoft], { ...overview, accountId: 'fidelity-individual' })).toBeNull()
    expect(compare([apple, apple])).toBeNull()
    expect(compare([apple, { ...microsoft, classification: 'WATCH' }])).toBeNull()
    expect(compare([apple, { ...microsoft, proposedPlan: { ...microsoft.proposedPlan, proposedAmountUsd: 20.06 } }])).toBeNull()
    expect(compare([apple, { ...microsoft, proposedPlan: { ...microsoft.proposedPlan, quoteExpiresAt: '2026-11-29T11:59:59.000Z' } }])).toBeNull()
  })
})

function candidate(symbol, recommendation = 'BUY', overrides = {}) {
  const identities = { AAPL: ['0000320193', 'Apple Inc.'], MSFT: ['0000789019', 'MICROSOFT CORP'], NVDA: ['0001045810', 'NVIDIA CORP'] }
  const [cik, name] = identities[symbol] ?? ['0000000000', 'Unknown']
  const thesis = { reviewFingerprint: `${symbol}-review` }
  const price = { value: 140, source: 'fixture-feed', asOf: NOW, expiresAt: '2026-11-29T12:01:30Z', mic: 'XNAS', currency: 'USD', dataStatus: 'LIVE' }
  const fundamentalEvidence = symbol === 'AAPL' ? buildFundamentalEvidencePacket({ symbol, identity: APPLE_IDENTITY,
    acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT }) : symbol === 'MSFT' ? microsoftEarningsPacket({ complete: true })
      : { symbol, status: 'AVAILABLE', identity: { valid: true }, freshness: { status: 'FRESH' }, issuer: { symbol, cik, name } }
  return { symbol, fundamentalEvidence, filingDocumentEvidence: { status: 'AVAILABLE' },
    valuation: { status: 'AVAILABLE', symbol, assumptionProfileVersion: getValuationAssumptions(symbol)?.version,
      intrinsicValueRange: { base: 200 } }, priceEvidence: { symbol, price: price.value, instrumentIdentity: { mic: price.mic, currency: price.currency },
      provenance: { dataStatus: 'LIVE', provider: price.source, asOf: price.asOf, fallbackUsed: false } },
    liquidityEvidence: { status: 'AVAILABLE', eligible: true }, portfolioCompatibility: { status: 'AVAILABLE', compatible: true }, thesis,
    thesisReview: { status: 'REVIEWED', reviewFingerprint: thesis.reviewFingerprint }, decision: { symbol, recommendation, recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW',
      price }, ...overrides }
}

describe('bounded long-term opportunity discovery', () => {
  it('ranks only fully evidenced BUY/ADD opportunities using transparent components', () => {
    const result = screen({ candidates: [candidate('MSFT', 'ADD'), candidate('AAPL', 'BUY')] })
    expect(result.qualified.map((item) => item.symbol)).toEqual(['AAPL', 'MSFT'])
    expect(result.qualified[0]).toMatchObject({ classification: 'QUALIFIED', recommendation: 'BUY', rankingScore: 100,
      scoreComponents: { financialQuality: 50, valuation: 30, decision: 20, marginOfSafetyPercent: 30 }, blockers: [] })
    expect(result.boundaries).toMatchObject({ boundedCandidateLimit: 25, providerAcquisitionPerformed: false, unrestrictedScanning: false,
      missingEvidenceRankedFavorably: false, recommendationAuthority: false, liveBrokerExecution: 'NEVER' })
  })

  it('classifies complete HOLD/WAIT decisions as watch rather than qualified', () => {
    const result = screen({ candidates: [candidate('AAPL', 'WAIT'), candidate('MSFT', 'HOLD')] })
    expect(result.qualified).toEqual([])
    expect(result.watch.map((item) => item.symbol)).toEqual(['MSFT', 'AAPL'])
    expect(result.watch.every((item) => item.rankingScore !== null)).toBe(true)
  })

  it('includes decision reasons and visible price provenance only after the discovery gates pass', () => {
    const candidateWithExplanation = candidate('AAPL')
    const filingSourceUrl = 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm'
    candidateWithExplanation.filingDocumentEvidence.filing = { sourceUrl: filingSourceUrl }
    candidateWithExplanation.decision.actionReasons = ['The valuation policy supports review.']
    candidateWithExplanation.decision.researchContext = { risks: ['Report dates precede current conditions.'] }
    Object.assign(candidateWithExplanation.decision.price, { value: 140, currency: 'USD', source: 'fixture-feed', dataStatus: 'LIVE' })
    expect(screen({ candidates: [candidateWithExplanation] }).qualified[0].summary).toMatchObject({ filingSourceUrl,
      reasons: ['The valuation policy supports review.'], risks: ['Report dates precede current conditions.'],
      price: { value: 140, source: 'fixture-feed', asOf: NOW, expiresAt: '2026-11-29T12:01:30.000Z' } })
    expect(screen({ candidates: [{ ...candidateWithExplanation, liquidityEvidence: null }] }).blocked[0].summary).toBeNull()
  })

  it('keeps verified held-company HOLD and REDUCE reviews outside the purchase ranking', () => {
    function holding(symbol, action, sizing) {
      const entry = candidate(symbol, action)
      return { ...entry, ownerHoldingPresent: true, fundamentalEvidence: { ...entry.fundamentalEvidence, identity: { valid: true } },
        priceEvidence: { ...entry.priceEvidence, price: 400, provenance: { ...entry.priceEvidence.provenance, provider: 'fixture-provider' } },
        decision: { ...entry.decision, sizing,
          price: { ...entry.decision.price, value: 400, mic: 'XNAS', currency: 'USD', source: 'fixture-provider', dataStatus: 'LIVE' } } }
    }
    const hold = holding('AAPL', 'HOLD', { status: 'WITHHELD', reason: 'No current trim or add aligns with the policy.' })
    const reduce = holding('MSFT', 'REDUCE', { status: 'OWNER_REPORTED_CONTEXT', side: 'SELL', limitPriceUsd: 375,
      proposedAmountUsd: 100, proposedShareQuantity: 0.25, afterIssuerAllocationPercent: 23 })
    const result = screen({ candidates: [hold, reduce] })
    expect(result.qualified).toEqual([])
    expect(result.watch).toEqual([])
    expect(result.holdingReviews).toMatchObject([
      { symbol: 'AAPL', recommendation: 'HOLD', plannedSale: null, sizingLimitation: 'No current trim or add aligns with the policy.' },
      { symbol: 'MSFT', recommendation: 'REDUCE', plannedSale: { proposedShareQuantity: 0.25, estimatedGrossProceedsUsd: 100,
        minimumPriceUsd: 375, afterIssuerAllocationPercent: 23 } },
    ])
    const unauthorized = screen({ candidates: [{ ...reduce, ownerHoldingPresent: false },
      { ...hold, fundamentalEvidence: { ...hold.fundamentalEvidence, identity: { valid: false } } }] })
    expect(unauthorized.holdingReviews).toEqual([])
  })

  it('withholds actions, scores, and holding-sale proposals from a research-only model', () => {
    const entry = candidate('NVDA', 'BUY')
    const held = { ...entry, ownerHoldingPresent: true, fundamentalEvidence: { ...entry.fundamentalEvidence, identity: { valid: true } },
      decision: { ...entry.decision, symbol: 'NVDA', recommendation: 'SELL',
        price: { ...entry.decision.price, value: 140, mic: 'XNAS', currency: 'USD', source: 'fixture-provider', dataStatus: 'LIVE' } } }
    for (const result of [screen({ candidates: [entry] }), screen({ candidates: [held] })]) {
      expect(result.holdingReviews).toEqual([])
      expect(result.qualified).toEqual([])
      expect(result.blocked[0]).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', rankingScore: null, proposedPlan: null })
    }
  })

  it('blocks missing evidence and never assigns it a ranking score', () => {
    const missing = candidate('MSFT', 'BUY', { valuation: { status: 'INSUFFICIENT_EVIDENCE' }, liquidityEvidence: null })
    const result = screen({ candidates: [missing, candidate('SPCX', 'BUY')] })
    expect(result.qualified).toEqual([])
    expect(result.blocked).toHaveLength(2)
    expect(result.blocked[0].rankingScore).toBeNull()
    expect(result.blocked[0]).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', proposedPlan: null })
    expect(result.blocked[0].blockers.map((item) => item.stage)).toEqual(['valuation', 'riskLiquidity'])
    expect(result.blocked[1].blockers.map((item) => item.stage)).toContain('securityIdentity')
  })

  it('blocks a proposal if the portfolio quote expires before the scan completes', () => {
    const entry = candidate('AAPL', 'BUY')
    entry.decision.portfolioPricing = { expiresAt: '2026-11-29T11:59:59Z' }
    const result = screen({ candidates: [entry] })
    expect(result.qualified).toEqual([])
    expect(result.blocked[0]).toMatchObject({ symbol: 'AAPL', proposedPlan: null,
      scoreComponents: { marginOfSafetyPercent: null },
      blockers: [expect.objectContaining({ stage: 'dataFreshness' }), expect.objectContaining({ stage: 'valuation' })] })
  })

  it('withholds ranking and proposal terms when the quote differs from the reviewed decision or lacks verified provenance', () => {
    const candidateWithQuote = candidate('AAPL')
    const { priceEvidence } = candidateWithQuote
    for (const incompatible of [
      { ...priceEvidence, price: 139 },
      { ...priceEvidence, instrumentIdentity: { ...priceEvidence.instrumentIdentity, currency: 'CAD' } },
      { ...priceEvidence, provenance: { ...priceEvidence.provenance, asOf: '2026-11-29T11:59:50Z' } },
      { ...priceEvidence, provenance: { ...priceEvidence.provenance, provider: 'alternate-feed' } },
      { ...priceEvidence, provenance: { ...priceEvidence.provenance, fallbackUsed: true } },
    ]) {
      const result = screen({ candidates: [{ ...candidateWithQuote, priceEvidence: incompatible }] })
      expect(result.qualified).toEqual([])
      expect(result.blocked).toMatchObject([{ rankingScore: null, proposedPlan: null, summary: null,
        blockers: expect.arrayContaining([expect.objectContaining({ stage: 'dataFreshness' })]) }])
    }
  })

  it('fails closed for non-positive valuation inputs', () => {
    const result = screen({
      candidates: [
        candidate('AAPL', 'BUY', { priceEvidence: { price: -1, provenance: { dataStatus: 'LIVE' } } }),
        candidate('MSFT', 'BUY', { valuation: { ...candidate('MSFT').valuation, intrinsicValueRange: { base: 0 } } }),
      ],
    })
    expect(result.blocked).toHaveLength(2)
    expect(result.blocked.every((item) => item.rankingScore === null)).toBe(true)
    expect(result.blocked.every((item) => item.blockers.some((blocker) => blocker.stage === 'valuation'))).toBe(true)
  })

  it('uses the real Fundamental Evidence Packet growth contract', () => {
    const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY,
      acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
    const result = screen({ candidates: [candidate('AAPL', 'BUY', { fundamentalEvidence: packet })] })
    expect(packet.growth.revenue).toBeDefined()
    expect(result.blocked).toEqual([])
    expect(result.qualified[0]).toMatchObject({ symbol: 'AAPL', scoreComponents: { financialQuality: 50 } })
  })

  it.each([
    ['operatingMargin', (packet) => { packet.ratios.operatingMargin.accessionNumber = 'other-accession' }],
    ['netMargin', (packet) => { packet.ratios.netMargin.sourceUrl = 'https://example.test/unverified' }],
    ['freeCashFlowMargin', (packet) => { packet.ratios.freeCashFlowMargin.start = '2024-06-30' }],
    ['revenueGrowth', (packet) => { packet.growth.revenue.derivation.inputs.prior.unit = 'CAD' }],
    ['debtToEquity', (packet) => { packet.ratios.debtToEquity.derivation.inputs.denominator.end = '2024-12-31' }],
  ])('withholds ranking when %s has incompatible financial evidence', (key, alter) => {
    const entry = candidate('AAPL')
    entry.fundamentalEvidence = structuredClone(entry.fundamentalEvidence)
    alter(entry.fundamentalEvidence)
    const result = screen({ candidates: [entry] })
    expect(result.qualified).toEqual([])
    expect(result.blocked[0]).toMatchObject({ rankingScore: null, proposedPlan: null, scoreComponents: {
      financialQuality: null, financialMetrics: expect.arrayContaining([expect.objectContaining({ key, value: null })]),
    }, blockers: [expect.objectContaining({ stage: 'financialQuality' })] })
  })

  it('bounds supplied candidates without performing acquisition or mutating inputs', () => {
    const candidates = Array.from({ length: 30 }, (_item, index) => candidate(index % 2 ? 'AAPL' : 'MSFT'))
    const before = JSON.stringify(candidates)
    const result = screen({ candidates })
    expect(result.evaluatedCount).toBe(25)
    expect(JSON.stringify(candidates)).toBe(before)
    expect(Object.isFrozen(result)).toBe(true)
  })
})
