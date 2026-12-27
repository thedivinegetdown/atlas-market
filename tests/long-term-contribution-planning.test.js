import { describe, expect, it } from 'vitest'
import { analyzeHypotheticalAllocation, planHypotheticalAllocation, projectContributionPlan } from '../lib/investment/contributionPlanning.js'
import { buildLongTermCapitalAlternatives, buildWeeklyContributionReview } from '../lib/discovery/longTermCapitalAlternatives.js'

const NOW = '2026-12-27T01:00:00.000Z'
const baseline = { initialUsd: 200, weeklyUsd: 25, annualReturnPercent: 7, annualExpensePercent: 0.1, inflationPercent: 2.5 }
const position = (symbol, targetPercent, priceUsd, valueUsd = 0, fractional = true) => ({ symbol, targetPercent, priceUsd, valueUsd, fractional })

describe('hypothetical contribution planning', () => {
  it('matches a separate geometric annuity calculation across every time horizon', () => {
    for (const annualReturnPercent of [-3, 0, 4, 7]) {
      const { projections } = projectContributionPlan({ ...baseline, annualReturnPercent })
      const annualFactor = (1 + annualReturnPercent / 100) * 0.999
      const weeklyRate = Math.expm1(Math.log(annualFactor) / 52)
      expect(projections.map(row => row.years)).toEqual([5, 10, 15, 20, 25])
      for (const row of projections) {
        const growthFactor = annualFactor ** row.years
        const expected = 200 * growthFactor + 25 * (growthFactor - 1) / weeklyRate
        expect(row.valueUsd).toBeCloseTo(expected, 6)
        expect(row.realValueUsd).toBeCloseTo(expected / 1.025 ** row.years, 6)
        expect(row.contributionsUsd).toBe(200 + 25 * row.years * 52)
        expect(row.growthUsd).toBeCloseTo(expected - row.contributionsUsd, 6)
        expect(row.expenseImpactUsd).toBeGreaterThan(0)
      }
    }
  })

  it('treats a skipped, changed and extra deposit as end-of-week cash flows', () => {
    const changes = [{ week: 1, mode: 'replace', usd: 0 }, { week: 2, mode: 'replace', usd: 20 },
      { week: 520, mode: 'extra', usd: 40 }, { week: 521, mode: 'extra', usd: 200 }]
    const { projections } = projectContributionPlan({ ...baseline, changes })
    const ten = projections.find(row => row.years === 10)
    const factor = (1.07 * 0.999) ** (1 / 52)
    expect(ten.depositDifferenceUsd).toBe(10)
    expect(ten.regularDepositValueDifferenceUsd).toBeCloseTo(-25 * factor ** 519 - 5 * factor ** 518 + 40, 8)
    expect(projectContributionPlan({ ...baseline, annualReturnPercent: 0, annualExpensePercent: 0, weeklyUsd: 0, changes: [] })
      .projections.at(-1)).toMatchObject({ valueUsd: 200, contributionsUsd: 200, growthUsd: 0, expenseImpactUsd: 0 })
    expect(projectContributionPlan({ ...baseline, annualReturnPercent: -3 }).projections.at(-1).growthUsd).toBeLessThan(0)
    expect(projectContributionPlan({ ...baseline, changes: [...changes, changes[0]] }).error).toContain('unique week')
    expect(projectContributionPlan({ ...baseline, annualReturnPercent: -100 }).error).toBeTruthy()
  })

  it('leaves cash unallocated without targets and models two explicit $200 strategies without overspending', () => {
    const allocation = (weights) => planHypotheticalAllocation({ cashUsd: 200, contributionUsd: 0,
      positions: [position('VTI', weights[0], 250), position('QQQ', weights[1], 500), position('AAPL', weights[2], 200)] })
    expect(allocation([0, 0, 0]).remainingCashUsd).toBe(200)
    expect(allocation([100, 0, 0]).positions.find(row => row.symbol === 'VTI')).toMatchObject({ quantity: 0.8, beforePercent: 0, afterPercent: 100, spentUsd: 200 })
    expect(allocation([70, 20, 10]).positions.map(row => [row.symbol, row.spentUsd, row.quantity])).toEqual([
      ['VTI', 140, 0.56], ['QQQ', 40, 0.08], ['AAPL', 20, 0.1],
    ])
    expect(allocation([100, 1, 0]).error).toBeTruthy()
  })

  it('prioritizes underweights, respects the cash target, and withholds missing and unworkable share estimates', () => {
    const plan = (price, fractional = true) => planHypotheticalAllocation({ cashUsd: 0, contributionUsd: 25,
      positions: [position('VTI', 70, 250, 140), position('QQQ', 20, 500, 40), position('AAPL', 5, price, 0, fractional)] })
    const rounded = plan(117.03)
    expect(rounded.positions.find(row => row.symbol === 'AAPL')).toMatchObject({ quantity: 0.087, spentUsd: 10.18 })
    expect(rounded.endingCashPercent).toBeGreaterThanOrEqual(5)
    expect(rounded.positions.reduce((sum, row) => sum + row.spentUsd, 0) + rounded.remainingCashUsd).toBeCloseTo(25, 8)
    expect(plan(117.03, false).positions.find(row => row.symbol === 'AAPL').status).toBe('SHARE_RULES')
    expect(plan(null).positions.find(row => row.symbol === 'AAPL').status).toBe('PRICE_REQUIRED')
    expect(planHypotheticalAllocation({ cashUsd: 0.99, contributionUsd: 0, positions: [position('VTI', 100, 60)] }).remainingCashUsd).toBe(0.99)
    expect(planHypotheticalAllocation({ cashUsd: 25, contributionUsd: 0, positions: [position('VTI', 40, 250), position('VTI', 40, 500)] }).error).toBeTruthy()
  })

  it('reconciles the available disclosed exposure and keeps stale fund weights out of stress calculations', () => {
    const allocation = planHypotheticalAllocation({ cashUsd: 200, contributionUsd: 0,
      positions: [position('VTI', 70, 250), position('QQQ', 20, 500), position('AAPL', 10, 200)] })
    const analysis = analyzeHypotheticalAllocation(allocation, { company: 'AAPL', sectorExposurePercent: 50, now: NOW })
    const apple = analysis.issuers.find(row => row.symbol === 'AAPL')
    const disclosedApple = 140 * 0.0664 + 40 * 0.0813
    expect(apple).toMatchObject({ directUsd: 20, funds: ['VTI', 'QQQ'] })
    expect(apple.throughFundsUsd).toBeCloseTo(disclosedApple, 8)
    expect(apple.knownPercent).toBeCloseTo((20 + disclosedApple) / 2, 8)
    expect(analysis.disclosedExpenseUsd).toBeCloseTo(0.114, 8)
    expect(analysis.declines.map(row => row.marketValueUsd)).toEqual([180, 160, 140, 120])
    expect(analysis.declines.at(-1).companyValueUsd).toBeCloseTo(200 - (20 + disclosedApple) * 0.4, 8)
    expect(analysis.declines.at(-1).sectorValueUsd).toBe(160)
    const stale = analyzeHypotheticalAllocation(allocation, { company: 'AAPL', now: '2027-06-01T00:00:00.000Z' })
    expect(stale.undisclosedUsd).toBe(180)
    expect(stale.disclosedExpenseUsd).toBeNull()
    expect(stale.issuers).toMatchObject([{ symbol: 'AAPL', knownPercent: 10, funds: [] }])
  })
})

describe('weekly review of reported cash', () => {
  const asOfDate = '2026-12-27'
  const expiresAt = '2026-12-27T01:01:00.000Z'
  const overview = { accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', status: 'MARKED', ownerReported: true,
    asOfDate, cashUsd: 25, snapshotExpiresAt: expiresAt }
  const sizing = { status: 'OWNER_REPORTED_CONTEXT', side: 'BUY', proposedAmountUsd: 6.25, proposedShareQuantity: 0.025,
    limitPriceUsd: 250, beforeIssuerAllocationPercent: 40, afterIssuerAllocationPercent: 43.125, quoteExpiresAt: expiresAt }
  const fundDecision = { symbol: 'VTI', recommendation: 'ADD', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW',
    price: { expiresAt }, sizing, fundAllocation: { targetPercent: 60, currentPercent: 40 },
    researchContext: { risks: ['Broad US market risk'] } }
  const qualified = [{ symbol: 'AAPL', recommendation: 'ADD', classification: 'QUALIFIED', proposedPlan: sizing,
    summary: { risks: ['Product concentration'] } }]
  const discovery = { qualified, watch: [], blocked: [{ symbol: 'MSFT', blockers: [{ reason: 'Reviewed thesis is required' }] }], holdingReviews: [] }
  const review = ({ reported = overview, fund = fundDecision, candidates = discovery, generatedAt = NOW } = {}) => buildWeeklyContributionReview({
    overview: reported, plans: buildLongTermCapitalAlternatives({ overview: reported, qualified: candidates.qualified, fundDecision: fund, generatedAt },
      { includeSingle: true }), discovery: candidates, fundDecision: fund })

  it('uses an eligible underweight reviewed VTI target and preserves company exclusions', () => {
    expect(review()).toMatchObject({
      selection: { symbol: 'VTI', proposedAmountUsd: 6.25, proposedShareQuantity: 0.025, cashRemainingUsd: 18.75, beforePercent: 40, afterPercent: 43.125 },
      alternatives: [{ symbol: 'AAPL', risk: 'Product concentration' }],
      exclusions: [{ symbol: 'MSFT', reason: 'Reviewed thesis is required' }],
    })
    expect(review({ candidates: { ...discovery, qualified: [] } }).selection.symbol).toBe('VTI')
  })

  it('withholds favorite and amounts for expired or partial context, wrong account, and duplicates', () => {
    for (const result of [review({ generatedAt: '2026-12-27T01:01:00.001Z' }), review({ reported: { ...overview, status: 'PARTIAL' } }),
      review({ reported: { ...overview, accountId: 'fidelity-individual' } }), review({ reported: { ...overview, cashUsd: 1 } }),
      review({ candidates: { ...discovery, qualified: [...qualified, ...qualified] } })]) {
      expect(result).toMatchObject({ selection: null, alternatives: [] })
    }
    const missingTarget = review({ fund: { ...fundDecision, sizing: null, fundAllocation: null } })
    expect(missingTarget.selection).toBeNull()
    expect(missingTarget.alternatives).toMatchObject([{ symbol: 'AAPL' }])
    expect(missingTarget.reason).toContain('No eligible proposal matches a reviewed allocation target')
  })
})
