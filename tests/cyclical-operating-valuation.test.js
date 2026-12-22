import { describe, expect, it } from 'vitest'
import acquisition from './fixtures/secCyclicalValuationFixture.json' with { type: 'json' }
import { BROAD_MARKET_SYMBOLS, getBroadMarketIdentity } from '../lib/research/broadMarketUniverse.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { getOperatingValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { createBroadMarketScreen } from '../lib/discovery/investmentResearchScreen.js'
import { snapshotResearchCandidate } from '../lib/intelligence/researchObservationService.js'
import { modeledMarginOfSafetyReference } from '../lib/intelligence/longTermActionPolicyDefinition.js'

const NOW = '2026-12-22T03:00:00.000Z'
const packet = symbol => structuredClone(buildFundamentalEvidencePacket({
  symbol, identity: getBroadMarketIdentity(symbol), acquisition: structuredClone(acquisition[symbol]), generatedAt: NOW, valuationResearchOnly: true,
}))
const evaluate = (symbol, evidence = packet(symbol), profile = getOperatingValuationAssumptions(symbol), now = NOW) =>
  buildValuationAnalysis({ packet: evidence, assumptions: profile, now })

// Numeric inputs transcribed from the source-shaped SEC observations and the
// exact reviewed 10-K/10-Q cash-flow disclosures, independently of the model.
const cases = [
  { symbol: 'AMAT', annualRevenue: 34.446e9, annualOCF: 8.868e9, annualCapex: 2.672e9,
    trailingRevenue: 34.446e9, trailingOCF: 8.868e9, trailingCapex: 2.672e9, shares: 799e6,
    cash: 7.239e9, debt: 7.732e9, initial: [8.868 / 34.446, 2.672 / 34.446, .577 / 27.176],
    range: [46.720817, 98.178128, 173.150275] },
  { symbol: 'TXN', annualRevenue: 17.682e9, annualOCF: 7.153e9, annualCapex: 4.55e9,
    trailingRevenue: 20.766e9, trailingOCF: 9.427e9, trailingCapex: 2.578e9, shares: 921e6,
    cash: 4.211e9, debt: 13.555e9, initial: [6.420 / 17.519, 5.071 / 17.519, .419 / 17.682],
    range: [7.130706, 55.265733, 108.831516] },
]
function independentDcf(revenue, shares, initial, assumptions) {
  const { explicitGrowthRate: growth, operatingCashMargin: operating, capitalExpenditureMargin: capital,
    compensationMargin: compensation, discountRate: discount, terminalGrowthRate: terminal } = assumptions
  const target = operating - capital - compensation
  const start = initial[0] - initial[1] - initial[2]
  const explicit = [1, 2, 3, 4, 5].reduce((pv, year) => pv +
    revenue * (1 + growth) ** year * (start + (target - start) * year / 5) / (1 + discount) ** year, 0)
  const terminalPV = revenue * (1 + growth) ** 5 * (1 + terminal) * target / (discount - terminal) / (1 + discount) ** 5
  return { value: (explicit + terminalPV) / shares, terminalPercent: terminalPV / (explicit + terminalPV) * 100 }
}

describe('reviewed cyclical semiconductor valuation', () => {
  it.each(cases)('reconciles real $symbol filed evidence, modeled scenarios and stress', c => {
    const model = evaluate(c.symbol)
    expect(model.status).toBe('AVAILABLE')
    expect(model.boundaries).toMatchObject({ researchOnly: true, decisionEligible: false })
    expect(model.basis.history[0]).toMatchObject({ revenue: c.annualRevenue, reportedOperatingCashFlow: c.annualOCF, capitalExpenditure: c.annualCapex })
    expect(model.basis.trailing).toMatchObject({ revenue: c.trailingRevenue, operatingCashFlow: c.trailingOCF, capitalExpenditure: c.trailingCapex })
    expect(model.basis.dilutedShares.value).toBe(c.shares)
    expect(model.basis.cash.value).toBe(c.cash)
    expect(model.basis.debt.value).toBe(c.debt)
    expect(model.basis.balanceResidual).toBe(0)
    expect(model.intrinsicValueRange).toMatchObject({ low: c.range[0], base: c.range[1], high: c.range[2] })
    for (const [name, scenario] of Object.entries(model.scenarios)) {
      const expected = independentDcf(c.trailingRevenue, c.shares, c.initial, scenario.assumptions)
      expect(scenario.projection.valuePerShare, name).toBeCloseTo(expected.value, 5)
      expect(scenario.projection.terminalContributionPercent).toBeCloseTo(expected.terminalPercent, 5)
      for (const row of scenario.projection.forecast) {
        expect((row.operatingCashFlow - row.capitalExpenditure - row.shareBasedCompensation) / row.revenue).toBeCloseTo(row.margin, 10)
      }
    }
    expect(model.stress.valuePerShare).toBeLessThan(model.intrinsicValueRange.base)
    expect(model.stress.valuePerShare).toBeCloseTo(independentDcf(c.trailingRevenue, c.shares, c.initial, model.stress.assumptions).value, 5)
    for (const factor of model.sensitivity) {
      expect(factor.cells[1].valuePerShare).toBe(model.intrinsicValueRange.base)
      expect(factor.cells[2].valuePerShare > factor.cells[0].valuePerShare).toBe(!['discountRate', 'capitalExpenditureMargin'].includes(factor.key))
    }
    expect(modeledMarginOfSafetyReference(model.intrinsicValueRange).value).toBeCloseTo(c.range[1] * .75, 5)
  })

  it.each([
    ['missing borrowing', p => { delete p.metrics.debt }],
    ['nonzero outside equity', p => { p.metrics.parentEquity.periods.instant.value -= 1e6 }],
    ['positive preferred shares', p => { p.metrics.preferredSharesIssued.periods.instant.value = 1e6 }],
    ['incorrect units', p => { p.metrics.revenue.history.annual[0].unit = 'EUR' }],
    ['incompatible annual comparative period', p => { p.metrics.operatingCashFlow.history.annual[1].start = '2024-02-01' }],
    ['contradictory current disclosure', p => { p.issues.push('conflicting_values:debt:2026-09-30') }],
    ['misaligned current cover shares', p => { p.metrics.sharesOutstanding.periods.instant.end = '2027-01-01' }],
    ['incompatible interim comparative', p => { p.metrics.revenue.priorYearToDate.end = '2025-09-29' }],
    ['contradictory earnings', p => { p.metrics.dilutedEps.history.annual[0].value = 99 }],
  ])('withholds valuation with %s', (_name, mutate) => {
    const p = packet('TXN')
    mutate(p)
    expect(evaluate('TXN', p)).toMatchObject({ status: 'INSUFFICIENT_EVIDENCE', intrinsicValueRange: null })
  })

  it('requires reviewed filing identity, timing, adjusted cash amounts and supported assumptions', () => {
    const revised = structuredClone(getOperatingValuationAssumptions('TXN'))
    revised.disclosureReview.annual.accessionNumber = '0000097476-26-000000'
    expect(evaluate('TXN', packet('TXN'), revised).status).toBe('INSUFFICIENT_EVIDENCE')
    revised.disclosureReview = structuredClone(getOperatingValuationAssumptions('TXN').disclosureReview)
    revised.disclosureReview.cashAdjustments.pop()
    expect(evaluate('TXN', packet('TXN'), revised).status).toBe('INSUFFICIENT_EVIDENCE')
    revised.disclosureReview = structuredClone(getOperatingValuationAssumptions('TXN').disclosureReview)
    revised.disclosureReview.current.retrievedAt = '2026-12-23T00:00:00.000Z'
    expect(evaluate('TXN', packet('TXN'), revised).status).toBe('INSUFFICIENT_EVIDENCE')
    revised.disclosureReview = structuredClone(getOperatingValuationAssumptions('TXN').disclosureReview)
    revised.scenarios.base.capitalExpenditureMargin = 0
    expect(evaluate('TXN', packet('TXN'), revised).status).toBe('INSUFFICIENT_EVIDENCE')
    expect(evaluate('TXN', packet('TXN'), getOperatingValuationAssumptions('TXN'), '2026-12-23T00:00:00.000Z').status).toBe('INSUFFICIENT_EVIDENCE')
  })

  it.each(cases)('qualifies $symbol in existing screen and immutable research snapshot without recommendation authority', async c => {
    const clock = () => NOW
    const fundamentalService = createFundamentalEvidenceService({ clock, secClient: { readIssuer: async () => acquisition[c.symbol] } })
    const screen = createBroadMarketScreen({ fundamentalService, clock })
    const result = await screen(BROAD_MARKET_SYMBOLS.indexOf(c.symbol), 1)
    const candidate = result.candidates[0]
    expect(candidate).toMatchObject({ symbol: c.symbol, stage: 'RESEARCH_QUALIFIED', score: 4, valuationStatus: 'VALUATION_QUALIFIED',
      valuationSummary: { researchOnly: true, cyclicalModel: { shareCount: c.shares } } })
    expect(result.boundaries).toMatchObject({ researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false })
    expect(result.providerBudget.quoteRequests).toBe(0)
    const observation = snapshotResearchCandidate(candidate, NOW)
    expect(observation.valuationSummary.assumptionProfileVersion).toBe(candidate.valuationSummary.assumptionProfileVersion)
    expect(snapshotResearchCandidate(candidate, '2026-12-23T00:00:00.000Z').valuationSummary).toBeNull()
  })
})
