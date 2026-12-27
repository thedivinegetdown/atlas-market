import { describe, expect, it, vi } from 'vitest'
import evidence from './fixtures/secReviewedFinancialStatements.json' with { type: 'json' }
import { BROAD_MARKET_SYMBOLS, getBroadMarketIdentity } from '../lib/research/broadMarketUniverse.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { getOperatingValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { assessOperatingValuationEvidence, compareResearchValuationToQuote } from '../lib/research/operatingBusinessValuation.js'
import { buildInvestmentResearchAdvisory } from '../lib/ai/investmentResearchAdvisory.js'
import { createBroadMarketScreen } from '../lib/discovery/investmentResearchScreen.js'
import { snapshotResearchCandidate } from '../lib/intelligence/researchObservationService.js'
import { modeledMarginOfSafetyReference } from '../lib/intelligence/longTermActionPolicyDefinition.js'

const build = (symbol, acquisition = evidence[symbol].acquisition, now = evidence[symbol].now) =>
  buildFundamentalEvidencePacket({ symbol, identity: getBroadMarketIdentity(symbol), acquisition, generatedAt: now, valuationResearchOnly: true })
const evaluate = packet => buildValuationAnalysis({ packet, assumptions: getOperatingValuationAssumptions(packet.symbol) })
const debt = packet => packet.metrics.debt.periods.instant

describe('reviewed filing reconciliations', () => {
  it('counts NVIDIA filed zero short-term debt without treating contingent exposure as borrowing', () => {
    const packet = build('NVDA')
    expect(debt(packet).value).toBe(32.371e9)
    expect(packet.metrics.debt.components.shortTermBorrowings).toMatchObject({ value: 0, taxonomy: 'filing-disclosure',
      accessionNumber: '0001045810-26-000101', provenance: { documentSha256: expect.stringMatching(/^[a-f0-9]{64}$/) } })
    expect(assessOperatingValuationEvidence({ packet })).toMatchObject({ classification: 'SPECIALIZED_METHODOLOGY_REQUIRED',
      obligations: { grossGuaranteeExposure: { value: 118e9 }, contingentCloudCommitments: { value: 32e9 } } })
  })

  it('does not use future or contradictory reviewed debt observations', () => {
    const acquisition = structuredClone(evidence.NVDA.acquisition)
    const beforeReview = '2026-12-22T02:54:04.612Z'
    expect(debt(build('NVDA', acquisition, beforeReview))).toBeNull()
    const currentDebt = acquisition.companyFacts.data.facts['us-gaap'].LongTermDebtCurrent.units.USD
      .find(point => point.end === '2026-10-25')
    acquisition.companyFacts.data.facts['us-gaap'].ShortTermBorrowings = { units: { USD: [{ ...currentDebt, val: 100e6 }] } }
    expect(debt(build('NVDA', acquisition))).toBeNull()
    expect(build('NVDA', acquisition).issues).toContain('reviewed_borrowing_components_conflict')
  })

  it('does not carry reviewed evidence across filing amendments', () => {
    const acquisition = structuredClone(evidence.NVDA.acquisition)
    const recent = acquisition.submissions.data.filings.recent
    recent.form[1] = '10-Q/A'
    const amendment = build('NVDA', acquisition)
    expect(amendment.metrics.debt.components.shortTermBorrowings).toBeNull()
    expect(amendment.metrics.grossGuaranteeExposure).toBeUndefined()
  })

  it('reconciles Amazon face-to-carrying debt and preserves leases separately', () => {
    const packet = build('AMZN')
    expect(packet.metrics.debt.faceToCarrying).toMatchObject({ faceValue: 180.887e9, netDiscountAndIssuanceCosts: 0.935e9, value: 179.952e9 })
    expect(debt(packet).value).toBe(180.332e9)
    expect(packet.metrics.debt.disclosures.financeLeaseLiability.value).toBe(14.495e9)
    expect(assessOperatingValuationEvidence({ packet }).classification).toBe('SPECIALIZED_METHODOLOGY_REQUIRED')
    const acquisition = structuredClone(evidence.AMZN.acquisition)
    acquisition.companyFacts.data.facts['us-gaap'].LongTermDebt.units.USD.find(fact => fact.end === '2026-09-30').val += 1e6
    expect(debt(build('AMZN', acquisition))).toBeNull()
  })

  it('does not add the Analog Devices face-value maturities to carrying value a second time', () => {
    const packet = build('ADI')
    expect(debt(packet).value).toBe(11427289000)
    expect(packet.metrics.debt.components.shortTermBorrowings).toMatchObject({ value: 340379000, concept: 'CommercialPaper' })
    const acquisition = structuredClone(evidence.ADI.acquisition)
    acquisition.companyFacts.data.facts['us-gaap'].ShortTermBorrowings.units.USD.find(fact => fact.end === '2026-10-31').val -= 1e6
    expect(debt(build('ADI', acquisition))).toBeNull()
  })

  it('uses the compatible consolidated revenue and equity scopes for Walmart while keeping common equity separate', () => {
    const packet = build('WMT')
    const { metrics } = packet
    expect(metrics.revenue.periods.annual).toMatchObject({ value: 713.163e9, derivation: { inputs: { netSales: { value: 706.413e9 }, other: 6.750e9 } } })
    expect(metrics.revenue.priorYearToDate.value).toBe(522.507e9)
    expect(metrics.shareholdersEquity.periods.instant.value).toBe(106.468e9)
    expect(metrics.parentEquity.periods.instant.value).toBe(100.223e9)
    expect(packet.ratios.debtToEquity.value).toBeCloseTo(57.460 / 106.468, 9)
    expect(assessOperatingValuationEvidence({ packet }).classification).toBe('SPECIALIZED_METHODOLOGY_REQUIRED')
    const acquisition = structuredClone(evidence.WMT.acquisition)
    const facts = acquisition.companyFacts.data.facts['us-gaap']
    facts.Revenues.units.USD.find(fact => fact.end === '2026-01-31').val += 1e6
    facts.MinorityInterest.units.USD.find(fact => fact.end === '2026-10-31').val += 1e6
    const inconsistent = build('WMT', acquisition)
    expect(inconsistent.metrics.revenue.periods.annual).toBeNull()
    expect(inconsistent.metrics.shareholdersEquity.periods.instant).toBeNull()
  })

  it('recognizes negative noncontrolling equity without treating it as common equity at Mastercard', () => {
    const packet = build('MA')
    expect(packet.metrics.shareholdersEquity.periods.instant.value).toBe(6.740e9)
    expect(packet.metrics.parentEquity.periods.instant.value).toBe(6.753e9)
    expect(assessOperatingValuationEvidence({ packet })).toMatchObject({ classification: 'SPECIALIZED_METHODOLOGY_REQUIRED',
      issues: expect.arrayContaining(['noncontrolling_interest_requires_separate_valuation']) })
  })
})

describe('Costco lease-aware normalized common earnings', () => {
  it('independently reconciles total membership revenue, interest, finance lease movements and model arithmetic', async () => {
    const packet = build('COST')
    const valuation = evaluate(packet)
    // Filing USD millions. Principal and newly leased assets are alternative
    // cash-cap adjustments, not additive financing costs.
    const cash = [
      15817 - 6435 - 924 - Math.max(89, 122),
      13335 - 5498 - 860 - Math.max(147, 131),
      11339 - 4710 - 818 - Math.max(136, 200),
    ]
    const cashCap = [...cash].sort((a, b) => a - b)[1]
    const anchor = cashCap / 444.176
    expect(valuation.status).toBe('AVAILABLE')
    expect(packet.metrics.revenue.periods.annual.value).toBe(303.154e9)
    expect(packet.metrics.operatingIncome.periods.yearToDate.value).toBe(2.920e9)
    expect(valuation.basis.debt.value).toBe(6.161e9)
    expect(valuation.basis.cash.value).toBe(packet.metrics.cashAndCashEquivalents.periods.instant.value)
    expect(valuation.basis.leaseCashBasis.trailing).toEqual({ principal: 98e6, additions: 106e6 })
    expect(valuation.basis.distribution).toMatchObject({ payable: 13.314e9, paid: '2026-12-04', perShare: 30, nonrecurringTaxBenefit: 153e6 })
    expect(valuation.basis.interimRefund).toEqual({ operatingBenefit: 289e6, cashReceipt: 305e6 })
    // Trailing recurring pretax: (annual pretax – other) plus the latest
    // less prior quarter, after removing the disclosed merchandise benefit.
    const recurringPretax = (12251 - 711) + (3078 - 191 - 289) - (2583 - 155)
    const gaapPretax = 12251 + 3078 - 2583
    const netAfterRemovingSpecialTaxBenefit = 9226 + 2514 - 2001 - 153
    expect(valuation.basis.trailingNormalizedEarnings / 1e6).toBeCloseTo(recurringPretax * netAfterRemovingSpecialTaxBenefit / gaapPretax, 7)
    expect(valuation.basis.cashProxy).toBe(cashCap * 1e6)
    expect(valuation.intrinsicValueRange.low).toBeCloseTo(anchor * 0.85 * 18, 5)
    expect(valuation.intrinsicValueRange.base).toBeCloseTo(anchor * 24, 5)
    expect(valuation.intrinsicValueRange.high).toBeCloseTo(anchor * 1.15 * 30, 5)
    expect(valuation.stress.valuePerShare).toBeCloseTo(anchor * 0.6 * 14.4, 5)
    expect(modeledMarginOfSafetyReference(valuation.intrinsicValueRange).value).toBeCloseTo(anchor * 18, 5)
    const clock = () => evidence.COST.now
    const fundamentalService = createFundamentalEvidenceService({ clock, secClient: { readIssuer: async () => evidence.COST.acquisition } })
    const { candidates } = await createBroadMarketScreen({ fundamentalService, clock })(BROAD_MARKET_SYMBOLS.indexOf('COST'), 1)
    expect(candidates[0]).toMatchObject({ stage: 'RESEARCH_QUALIFIED', valuationStatus: 'VALUATION_QUALIFIED',
      valuationSummary: { researchOnly: true, normalizedEarningsModel: { trailingLeasePrincipal: 98e6 } } })
  })

  it('withholds valuation when a comparative lease flow is missing or has the wrong unit', () => {
    const packet = structuredClone(build('COST'))
    packet.metrics.newFinanceLeaseAssets.priorYearToDate.unit = 'shares'
    expect(evaluate(packet)).toMatchObject({ status: 'INSUFFICIENT_EVIDENCE',
      eligibility: { classification: 'SPECIALIZED_METHODOLOGY_REQUIRED', issues: ['aligned_finance_lease_principal_and_additions_required'] } })
  })

  it('withholds the post-distribution basis when the current payable cannot be reconciled', () => {
    const packet = structuredClone(build('COST'))
    packet.metrics.dividendPayable.periods.instant.value += 250e6
    expect(evaluate(packet)).toMatchObject({ status: 'INSUFFICIENT_EVIDENCE',
      issues: ['declared_distribution_and_equity_value_reconciliation_required'] })
    packet.metrics.dividendPayable.periods.instant = null
    expect(evaluate(packet).issues).toContain('declared_distribution_and_equity_value_reconciliation_required')
  })
})

describe('KLA reviewed normalized earnings', () => {
  it('reconciles statement subtotals, split-adjusted shares, cash cap and all scenario values independently', () => {
    const packet = build('KLAC')
    const valuation = evaluate(packet)
    expect(valuation.status).toBe('AVAILABLE')
    // USD millions from the income statement and cash-flow statement, not model output.
    expect(packet.metrics.operatingIncome.periods.annual.value / 1e6).toBeCloseTo(13579.476 - 5255.060 - 1532.118 - 1131.518)
    const fy2025Normalized = (4644.448 - 171.487) * 4061.643 / 4644.448
    const fy2026Cash = 4143.079 - 375.945 - 310.171
    const cashMedian = [fy2026Cash, 4081.903 - 335.259 - 265.011, 3308.575 - 277.384 - 212.695].sort((a, b) => a - b)[1]
    const trailingCash = fy2026Cash + (1530.939 - 194.756 - 84.073) - (1161.591 - 95.894 - 70.182)
    const anchor = Math.min(fy2025Normalized, cashMedian, trailingCash) / 1311.064
    expect(valuation.basis.referenceEarningsPerShare).toBeCloseTo(anchor, 8)
    expect(valuation.basis.debt.value).toBe(5723289000)
    expect(valuation.basis.cash.value).toBe(1531950000)
    expect(valuation.basis.financeLease.value).toBeNull()
    expect(valuation.intrinsicValueRange.low).toBeCloseTo(anchor * 0.75 * 15, 5)
    expect(valuation.intrinsicValueRange.base).toBeCloseTo(anchor * 20, 5)
    expect(valuation.intrinsicValueRange.high).toBeCloseTo(anchor * 1.15 * 25, 5)
    expect(valuation.stress.valuePerShare).toBeCloseTo(anchor * 0.6 * 12, 5)
    expect(modeledMarginOfSafetyReference(valuation.intrinsicValueRange).value).toBeCloseTo(anchor * 15, 5)
    expect(valuation.sensitivity[1].cells.map(cell => cell.valuePerShare)).toEqual([44.824944, 52.735229, 60.645513])
  })

  it.each([
    packet => { packet.metrics.parentEquity.periods.instant.value += 1e6 },
    packet => { packet.metrics.preferredShares.periods.instant = { ...packet.metrics.debt.periods.instant, value: 1000, unit: 'shares' } },
    packet => { packet.metrics.financeLeaseCurrent.periods.instant = { ...packet.metrics.debt.periods.instant, value: 1e6 } },
    packet => { packet.metrics.operatingIncome.history.annual[0].start = '2025-07-02' },
    packet => { packet.generatedAt = '2026-12-27T12:00:00.000Z' },
  ])('withholds normalized earnings if capital structure, filing alignment or freshness fails', mutate => {
    const packet = structuredClone(build('KLAC'))
    mutate(packet)
    expect(evaluate(packet).status).toBe('INSUFFICIENT_EVIDENCE')
  })

  it('wires actual evidence into discovery, snapshots and the dossier without price or execution authority', async () => {
    const { acquisition, now } = evidence.KLAC
    const clock = () => now
    const fundamentalService = createFundamentalEvidenceService({ clock, secClient: { readIssuer: async () => acquisition } })
    const result = await createBroadMarketScreen({ fundamentalService, clock })(BROAD_MARKET_SYMBOLS.indexOf('KLAC'), 1)
    const [candidate] = result.candidates
    expect(candidate).toMatchObject({ symbol: 'KLAC', stage: 'RESEARCH_QUALIFIED', score: 4, valuationStatus: 'VALUATION_QUALIFIED',
      valuationSummary: { researchOnly: true, normalizedEarningsModel: { referenceEarningsPerShare: expect.any(Number) } } })
    expect(snapshotResearchCandidate(candidate, now).valuationSummary).toMatchObject({ researchOnly: true })
    expect(snapshotResearchCandidate(candidate, '2026-12-27T20:00:00.000Z').valuationSummary).toBeNull()
    expect(result.providerBudget.quoteRequests).toBe(0)
    expect(compareResearchValuationToQuote({ valuation: evaluate(build('KLAC')), symbol: 'KLAC', now })).toMatchObject({ classification: 'INSUFFICIENT_EVIDENCE' })
    const generateStructured = vi.fn(async ({ prompt }) => Object.fromEntries(
      Object.entries(prompt.outputSchema.properties).map(([key, property]) => [key, property.enum[0]])))
    const outcome = await buildInvestmentResearchAdvisory({ symbol: 'KLAC', focus: 'dossier', fundamentalService,
      tenantContext: { organizationId: 'test-valuation-org', userId: 'test-valuation-owner' },
      runtime: { enabled: true, authorizeRequest: async () => ({ allowed: true }),
        provider: { provider: 'explicit-offline-test-fixture', model: 'selection-fixture', generateStructured } } })
    expect(outcome).toMatchObject({ status: 'AVAILABLE', boundaries: { recommendationAuthority: false, liveBrokerExecution: 'NEVER' } })
    expect(outcome.dossier.arguments.valuation.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'normalized-earnings-anchor', classification: 'ANALYST_MODEL_ESTIMATE' }),
      expect.objectContaining({ id: 'adverse-value', value: 18.984682 }),
    ]))
    expect(outcome.dossier.sections.flatMap(section => section.sources).some(fact => fact.id === 'terminal-dependency')).toBe(false)
  })
})
