import { describe, expect, it, vi } from 'vitest'
import acquisition from './fixtures/secAlphabetValuationFixture.json' with { type: 'json' }
import { simplifiedCapitalStructureFixture, simplifiedValuationProfile } from './fixtures/simplifiedCapitalStructureFixture.js'
import { getBroadMarketIdentity } from '../lib/research/broadMarketUniverse.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { getOperatingValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { compareResearchValuationToQuote, assessOperatingValuationEvidence } from '../lib/research/operatingBusinessValuation.js'
import { createBroadMarketScreen } from '../lib/discovery/investmentResearchScreen.js'
import { buildLongTermDecisionIntelligence } from '../lib/intelligence/longTermDecisionIntelligence.js'
import { getInvestmentResearchSuitability, hasQualifiedCompanyValuation } from '../lib/research/investmentResearchSuitability.js'

const NOW = '2026-12-20T17:00:00.000Z'
const assumptions = simplifiedValuationProfile()
const packet = (source = simplifiedCapitalStructureFixture()) => structuredClone(buildFundamentalEvidencePacket({ symbol: 'GOOGL', identity: getBroadMarketIdentity('GOOGL'),
  acquisition: structuredClone(source), generatedAt: NOW, valuationResearchOnly: true }))
const evaluate = (evidence = packet(), profile = assumptions) => buildValuationAnalysis({ packet: evidence, assumptions: profile })

describe('scalable operating business valuation', () => {
  it('withholds the actual Alphabet common-share valuation and exposes filed capital claims', () => {
    const result = evaluate(packet(acquisition), getOperatingValuationAssumptions('GOOGL'))
    expect(result).toMatchObject({ status: 'INSUFFICIENT_EVIDENCE', intrinsicValueRange: null, scenarios: {}, issues: expect.arrayContaining(['preferred_equity_claim_requires_separate_valuation', 'noncontrolling_interest_requires_separate_valuation']), capitalClaims: {
      preferredShares: { value: 19000000, unit: 'shares', accessionNumber: '0001652044-26-000084' },
      convertiblePreferredEquity: { value: 18023000000, unit: 'USD' },
      noncontrollingInterest: null, noncontrollingInterestInVIE: { value: 6900000000, unit: 'USD' },
    } })
    expect(compareResearchValuationToQuote({ valuation: result, symbol: 'GOOGL', compatibleMics: ['XNAS'], now: NOW }).classification).toBe('INSUFFICIENT_EVIDENCE')
  })

  it.each([
    ['preferred shares missing', evidence => { delete evidence.metrics.preferredShares; delete evidence.metrics.preferredSharesIssued }],
    ['outside ownership missing', evidence => { delete evidence.metrics.noncontrollingInterest }],
    ['prior filing zeros', evidence => { evidence.metrics.preferredShares.periods.instant.accessionNumber = '0001652044-26-000018'; evidence.metrics.preferredSharesIssued.periods.instant.accessionNumber = '0001652044-26-000018' }],
    ['preferred value despite zero shares', evidence => { evidence.metrics.convertiblePreferredEquity.periods.instant.value = 1000000 }],
    ['noncontrolling negative carrying amount', evidence => { evidence.metrics.noncontrollingInterest.periods.instant.value = -1000000 }],
    ['conflicting ownership evidence', evidence => { evidence.metrics.noncontrollingInterestInVIE.periods.instant.value = 1000000 }],
  ])('withholds common-share valuation when %s', (_name, mutate) => {
    const evidence = packet(); mutate(evidence)
    expect(evaluate(evidence)).toMatchObject({ status: 'INSUFFICIENT_EVIDENCE', intrinsicValueRange: null })
  })

  it('reconciles retained cash flows under a hypothetical simple capital structure and independently discounts them', () => {
    const result = evaluate()
    expect(result.status).toBe('AVAILABLE')
    const basis = result.basis
    expect(basis.trailing).toMatchObject({ start: '2025-10-01', end: '2026-09-30', revenue: 471098000000, operatingIncome: 156976000000,
      netIncome: 235694000000, operatingCashFlow: 179551000000, capitalExpenditure: 159804000000, shareBasedCompensation: 30409000000,
      freeCashFlow: 19747000000, equityCashFlowProxy: -10662000000 })
    expect(basis.annual.facts.revenue.accessionNumber).toBe('0001652044-26-000018')
    expect(basis.priorYearToDate.facts.revenue.accessionNumber).toBe('0001652044-26-000084')
    expect(basis.dilutedShares.value).toBe(12368000000)
    expect(basis.cash.value).toBe(56334000000)
    expect(basis.debt.value).toBe(126118000000)
    expect(basis.startingMargin).toBeCloseTo(-0.0787697785)
    expect(result.intrinsicValueRange).toMatchObject({ low: 7.968102, base: 49.20838, high: 107.662724, unit: 'USD/share' })
    const { forecast, presentValueTerminal, valuePerShare } = result.scenarios.base.projection
    const independentlyDiscounted = forecast.reduce((total, year) => total + year.cashFlow / (1.1 ** year.year), 0)
      + forecast[4].cashFlow * 1.02 / (0.1 - 0.02) / 1.1 ** 5
    expect(independentlyDiscounted / basis.dilutedShares.value).toBeCloseTo(valuePerShare, 5)
    expect(presentValueTerminal).toBeGreaterThan(0)
    expect(forecast[0].cashFlow).toBeLessThan(0)
    expect(result.sensitivity).toHaveLength(4)
    for (const { key, cells } of result.sensitivity) {
      expect(cells[1].valuePerShare).toBe(result.intrinsicValueRange.base)
      expect(Math.sign(cells[2].valuePerShare - cells[0].valuePerShare)).toBe(key === 'discountRate' ? -1 : 1)
    }
    expect(result.boundaries).toMatchObject({ researchOnly: true, decisionEligible: false, recommendationAuthority: false, governedTradingAuthority: false, automaticExecution: false })
    expect(hasQualifiedCompanyValuation(getInvestmentResearchSuitability('GOOGL'), result)).toBe(false)
    const decision = buildLongTermDecisionIntelligence({ fundamentalEvidence: packet(), valuation: result, generatedAt: NOW })
    expect(decision).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', sizing: { proposedAmountUsd: null, proposedShareQuantity: null } })
    expect(decision.checks.find(({ key }) => key === 'fundamentalEvidence').available).toBe(false)
  })

  it.each([
    ['units', evidence => { evidence.metrics.revenue.priorYearToDate.unit = 'EUR' }],
    ['missing compensation', evidence => { delete evidence.metrics.shareBasedCompensation }],
    ['misaligned comparative', evidence => { evidence.metrics.revenue.priorYearToDate.end = '2025-06-30' }],
    ['mixed accession', evidence => { evidence.metrics.operatingCashFlow.priorYearToDate.accessionNumber = 'unrelated' }],
    ['missing debt', evidence => { delete evidence.metrics.debt }],
    ['issuer mismatch', evidence => { evidence.issuer.cik = '0000000001' }],
    ['specialized industry', evidence => { evidence.valuationIndustryCode = '6021' }],
    ['screening evidence', evidence => { evidence.screeningOnly = true }],
    ['stale source', evidence => { evidence.generatedAt = '2026-12-21T17:00:00Z' }],
  ])('abstains for %s', (_name, mutate) => {
    const evidence = packet(); mutate(evidence)
    expect(evaluate(evidence)).toMatchObject({ status: 'INSUFFICIENT_EVIDENCE', intrinsicValueRange: null })
  })

  it('requires current reviewed disclosure coverage separately from numeric facts', () => {
    const evidence = packet()
    const withoutReview = assessOperatingValuationEvidence({ packet: evidence })
    expect(withoutReview).toMatchObject({ classification: 'INSUFFICIENT_EVIDENCE', issues: expect.arrayContaining(['current_filing_share_rights_financing_and_commitments_review_required']) })
    const review = assumptions.disclosureReview
    expect(assessOperatingValuationEvidence({ packet: evidence, disclosureReview: review }).classification).toBe('ELIGIBLE_FOR_MODEL_REVIEW')
    expect(assessOperatingValuationEvidence({ packet: evidence, disclosureReview: { ...review, accessionNumber: 'old' } }).classification).toBe('INSUFFICIENT_EVIDENCE')
    for (const key of ['shareRights', 'convertibleSecurities', 'reinvestmentCommitments', 'operatingLeases', 'financing']) {
      expect(assessOperatingValuationEvidence({ packet: evidence, disclosureReview: { ...review, [key]: null } }).classification).toBe('INSUFFICIENT_EVIDENCE')
    }
  })

  it.each([
    ['finance lease', evidence => { evidence.metrics.debt.disclosures.financeLeaseLiability.value = 1 }],
    ['lease component', evidence => { evidence.metrics.financeLeaseNoncurrent.periods.instant.value = 1 }],
    ['convertible preferred', evidence => { evidence.metrics.incrementalConvertiblePreferredShares.periods.quarterly.value = 1 }],
    ['contractual commitment', evidence => { evidence.metrics.otherCommitments.periods.instant = { ...evidence.metrics.cashAndCashEquivalents.periods.instant, value: 1000000 } }],
  ])('requires specialized treatment for %s even with a reviewed profile', (_name, mutate) => {
    const evidence = packet(); mutate(evidence)
    expect(assessOperatingValuationEvidence({ packet: evidence, disclosureReview: assumptions.disclosureReview }).classification).toBe('SPECIALIZED_METHODOLOGY_REQUIRED')
    expect(evaluate(evidence).intrinsicValueRange).toBeNull()
  })

  it.each(['6021', '6798', '4911', '1311'])('withholds the generic model for specialized SIC %s', code => {
    const evidence = packet(); evidence.valuationIndustryCode = code
    expect(assessOperatingValuationEvidence({ packet: evidence, disclosureReview: assumptions.disclosureReview }).classification).toBe('SPECIALIZED_METHODOLOGY_REQUIRED')
  })

  it('requires a full lease total or both aligned components without assuming missing amounts are zero', () => {
    const evidence = packet()
    evidence.metrics.debt.disclosures.financeLeaseLiability = null
    delete evidence.metrics.financeLeaseCurrent
    const result = assessOperatingValuationEvidence({ packet: evidence, disclosureReview: assumptions.disclosureReview })
    expect(result.issues).toContain('current_finance_lease_balance_evidence_required')
  })

  it('does not allow a reviewed profile to override contradictory current filing obligations', () => {
    const evidence = packet()
    evidence.issues.push('conflicting_values:purchaseCommitments:instant:2026-09-30')
    expect(assessOperatingValuationEvidence({ packet: evidence, disclosureReview: assumptions.disclosureReview }).issues).toContain('conflicting_or_incompatible_current_filing_evidence')
    const leases = packet()
    leases.metrics.operatingLeaseCurrent.periods.instant.value = leases.metrics.debt.disclosures.operatingLeaseLiability.value + 1
    delete leases.metrics.operatingLeaseNoncurrent
    expect(assessOperatingValuationEvidence({ packet: leases, disclosureReview: assumptions.disclosureReview }).issues).toContain('lease_balance_evidence_conflict')
  })

  it('withholds scenarios with invalid terminal spreads or unordered outcomes', () => {
    const invalid = structuredClone(assumptions)
    invalid.scenarios.base.discountRate = invalid.scenarios.base.terminalGrowthRate
    expect(evaluate(packet(), invalid).status).toBe('INSUFFICIENT_EVIDENCE')
    const reversed = structuredClone(assumptions)
    reversed.scenarios.bear = reversed.scenarios.bull
    expect(evaluate(packet(), reversed).status).toBe('INSUFFICIENT_EVIDENCE')
  })

  it('requires a current listing-bound quote and the earliest expiry for price-relative research', () => {
    const valuation = evaluate()
    const evidenceExpiresAt = '2026-12-20T17:00:10Z'
    const quote = { symbol: 'GOOGL', price: 30, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
      provenance: { provider: 'twelvedata', dataStatus: 'LIVE', fallbackUsed: false, asOf: '2026-12-20T16:59:50Z' } }
    const compare = (priceEvidence = quote, now = NOW) => compareResearchValuationToQuote({ valuation, symbol: 'GOOGL', compatibleMics: ['XNAS'], priceEvidence, now, evidenceExpiresAt })
    expect(compare()).toMatchObject({ classification: 'POTENTIALLY_UNDERVALUED', expiresAt: '2026-12-20T17:00:10.000Z' })
    expect(compare({ ...quote, price: 45 }).classification).toBe('FAIRLY_VALUED')
    expect(compare({ ...quote, price: 120 }).classification).toBe('POTENTIALLY_OVERVALUED')
    for (const unsuitable of [null, { ...quote, symbol: 'GOOG' }, { ...quote, instrumentIdentity: { mic: 'XNYS', currency: 'USD' } },
      { ...quote, provenance: { ...quote.provenance, fallbackUsed: true } }, { ...quote, provenance: { ...quote.provenance, asOf: '2026-12-20T16:00:00Z' } }]) {
      expect(compare(unsuitable).classification).toBe('INSUFFICIENT_EVIDENCE')
    }
    expect(compare(quote, evidenceExpiresAt).classification).toBe('INSUFFICIENT_EVIDENCE')
  })

  it('reuses one actual issuer acquisition and keeps screening and recommendation authority separate', async () => {
    const readIssuer = vi.fn(async () => acquisition)
    const service = createFundamentalEvidenceService({ secClient: { readIssuer }, clock: () => NOW })
    const screen = createBroadMarketScreen({ fundamentalService: service, clock: () => NOW })
    const first = await screen(1, 1)
    const cached = await screen(1, 1)
    expect(first.candidates[0]).toMatchObject({ symbol: 'GOOGL', stage: 'RESEARCH_QUALIFIED', valuationStatus: 'SPECIALIZED_METHODOLOGY_REQUIRED',
      valuationSummary: null, valuationIssues: expect.arrayContaining(['preferred_equity_claim_requires_separate_valuation']) })
    expect(cached.candidates).toEqual(first.candidates)
    expect(readIssuer).toHaveBeenCalledOnce()
    expect(first.candidates[0]).not.toHaveProperty('recommendation')
    expect(first.candidates[0]).not.toHaveProperty('sizing')
  })
})
