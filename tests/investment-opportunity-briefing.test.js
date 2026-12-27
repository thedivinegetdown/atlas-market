import { describe, expect, it } from 'vitest'
import { buildInvestmentOpportunityBriefing } from '../lib/discovery/investmentOpportunityBriefing.js'
import { compareFinancialChanges, compareQualificationChanges, mergeDiscoveryPage, emptyDiscoveryCycle } from '../lib/discovery/investmentDiscoveryCycle.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { broadMarketSnapshotAt, getBroadMarketIdentity } from '../lib/research/broadMarketUniverse.js'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const source = 'https://www.sec.gov/Archives/edgar/data/320193/2026/annual.htm'
const expiresAt = '2026-12-20T18:00:00Z'
const boundaries = { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }
const valuation = { range: { low: 100, base: 200, high: 300, unit: 'USD/share' }, sourceUrl: source, periodEnd: '2026-09-30', assumptionProfileVersion: getValuationAssumptions('AAPL').version, method: 'EQUITY_FREE_CASH_FLOW_APPROXIMATION' }

function company(symbol, score, overrides = {}) {
  const identity = getBroadMarketIdentity(symbol)
  return { symbol, issuer: identity.issuer, cik: identity.cik, sourceRank: identity.sourceRank, score, comparisonIndustry: '35', cashExpenditureBasis: 'PPE_CASH_PURCHASES',
    stage: 'RESEARCH_QUALIFIED', freshness: 'FRESH', retrievedAt: '2026-12-20T11:55:00Z', expiresAt, sourceUrl: source, asOf: '2026-09-30',
    valuationStatus: 'UNAVAILABLE', reasons: [], ...overrides }
}

function page(candidates, universe = 'top100') {
  return { universe, snapshot: broadMarketSnapshotAt(new Date(NOW).toISOString()), generatedAt: new Date(NOW).toISOString(), candidates, boundaries }
}

describe('investment opportunity briefing', () => {
  it('uses current peer-group leaders, preserves separate expenditure basis and deduplicates overlapping securities', () => {
    const apple = company('AAPL', 3, { valuationStatus: 'VALUATION_QUALIFIED', valuationSummary: valuation })
    const google = company('GOOGL', 4)
    const microsoft = company('MSFT', 2, { cashExpenditureBasis: 'PRODUCTIVE_ASSET_CASH_PURCHASES' })
    const result = buildInvestmentOpportunityBriefing({ now: NOW, results: { top100: page([apple, google, microsoft]),
      registered: page([{ ...apple, score: null }], 'registered') } })
    expect(result).toMatchObject({ screened: 3, total: 110, qualified: 3, valuationQualified: 1, needsEvidence: 0, peerGroupCount: 2, recommendationCount: 0 })
    expect(result.leaders.map(({ candidate }) => candidate.symbol)).toEqual(['GOOGL', 'MSFT'])
    expect(result.otherValuations[0]).toMatchObject({ candidate: { symbol: 'AAPL' }, valuation })
    expect(result.otherValuations[0].margin).toBeNull()
  })

  it('withholds stale, incompatible, unauthorized and unsupported evidence', () => {
    const stale = company('AAPL', 4, { expiresAt: new Date(NOW - 1).toISOString(), valuationStatus: 'VALUATION_QUALIFIED', valuationSummary: valuation })
    const missing = company('GOOGL', null, { stage: 'SCREENED' })
    const wrongRank = company('MSFT', 4, { sourceRank: 50 })
    const result = buildInvestmentOpportunityBriefing({ now: NOW, results: { top100: page([stale, missing, wrongRank]),
      registered: { ...page([company('AAPL', 4)], 'registered'), boundaries: { ...boundaries, recommendationAuthority: true } } } })
    expect(result).toMatchObject({ screened: 2, qualified: 0, valuationQualified: 0, needsEvidence: 2, expired: 1, leaders: [], recommendations: [] })
    expect(result.gaps.map(({ candidate }) => candidate.symbol)).toEqual(['AAPL', 'GOOGL'])
  })

  it('records changed research and valuation eligibility only with a newer issuer-bound fresh filing', () => {
    const old = company('AAPL', null, { stage: 'SCREENED', asOf: '2025-09-30', sourceUrl: source.replace('2026', '2025') })
    const current = company('AAPL', 4, { valuationStatus: 'VALUATION_QUALIFIED', evidenceReusableUntil: expiresAt })
    const changes = compareQualificationChanges(old, current, NOW)
    expect(changes).toMatchObject([{ field: 'stage', previous: { value: 'SCREENED' }, current: { value: 'RESEARCH_QUALIFIED' } },
      { field: 'valuationStatus', current: { value: 'VALUATION_QUALIFIED' } }])
    const cycle = { ...emptyDiscoveryCycle(), results: { top100: page([old]) } }
    const merged = mergeDiscoveryPage(cycle, { ...page([current]), providerBudget: { maxSecRequests: 2 } }, NOW)
    expect(merged.qualificationChanges).toEqual(changes)
    expect(mergeDiscoveryPage(merged, { ...page([current]), providerBudget: { maxSecRequests: 0 } }, NOW).qualificationChanges).toEqual(changes)
    expect(compareQualificationChanges(old, { ...current, cik: 'wrong' }, NOW)).toEqual([])
    expect(compareQualificationChanges(old, { ...current, freshness: 'STALE' }, NOW)).toEqual([])
    expect(compareQualificationChanges(old, { ...current, asOf: old.asOf }, NOW)).toEqual([])
  })

  it('compares only distinct aligned annual observations using the same industry, basis and units', () => {
    const prior = company('AAPL', 4, { metrics: { operatingMargin: { value: 10, unit: 'percent', start: '2024-10-01', end: '2025-09-30', sourceUrl: source.replace('2026', '2025') } } })
    const next = company('AAPL', 4, { metrics: { operatingMargin: { value: 16, unit: 'percent', start: '2025-10-01', end: '2026-09-30', sourceUrl: source } } })
    const changes = compareFinancialChanges(prior, next, NOW)
    expect(changes).toHaveLength(1)
    const results = { top100: page([next]) }
    expect(buildInvestmentOpportunityBriefing({ results, changes: [...changes, ...changes], now: NOW }).leaders[0].changes).toHaveLength(1)
    expect(compareFinancialChanges({ ...prior, cashExpenditureBasis: 'OTHER' }, next, NOW)).toEqual([])
    expect(compareFinancialChanges(prior, { ...next, metrics: { operatingMargin: { ...next.metrics.operatingMargin, start: '2026-07-01' } } }, NOW)).toEqual([])
    expect(compareFinancialChanges(next, next, NOW)).toEqual([])
    expect(buildInvestmentOpportunityBriefing({ results, changes: [{ ...changes[0], comparisonIndustry: '73' }], now: NOW }).leaders[0].changes).toEqual([])
  })

  it('shows only matching model and filing margin evidence, fails closed after the earliest quote deadline, and never turns research into a recommendation', () => {
    const candidate = company('AAPL', 4, { valuationStatus: 'VALUATION_QUALIFIED', valuationSummary: valuation })
    const results = { top100: page([candidate]) }
    const price = { value: 150, source: 'fixture-provider', asOf: '2026-12-20T11:59:30Z', expiresAt: '2026-12-20T12:01:00Z' }
    const proposal = { symbol: 'AAPL', classification: 'QUALIFIED', recommendation: 'BUY', stages: Array.from({ length: 8 }, () => ({ status: 'PASSED' })),
      boundaries: { humanReviewRequired: true, automaticExecution: false, liveBrokerExecution: 'NEVER' },
      summary: { price }, proposedPlan: { proposedAmountUsd: 100, proposedShareQuantity: 0.5, limitPriceUsd: 200, quoteExpiresAt: price.expiresAt } }
    const discovery = { decisionDomain: 'LONG_TERM_INVESTMENT', generatedAt: new Date(NOW).toISOString(), boundaries: { automaticExecution: false, liveBrokerExecution: 'NEVER' },
      qualified: [proposal], companyComparison: { companies: [{ symbol: 'AAPL', sourceUrl: source, periodEnd: candidate.asOf,
        marginOfSafety: { value: 25, model: valuation.assumptionProfileVersion, baseValue: 200, price, expiresAt: price.expiresAt } }] } }
    const good = buildInvestmentOpportunityBriefing({ results, discovery, now: NOW })
    expect(good.leaders[0].margin.value).toBe(25)
    expect(good.recommendations).toEqual([proposal])
    expect(buildInvestmentOpportunityBriefing({ results, discovery: { ...discovery, qualified: [{ ...proposal, proposedPlan: null }] }, now: NOW }).recommendations).toEqual([])
    const old = buildInvestmentOpportunityBriefing({ results, discovery, now: Date.parse(price.expiresAt) + 1 })
    expect(old.recommendations).toEqual([])
    expect(old.leaders[0]).toMatchObject({ valuation, margin: null })
    const invalid = buildInvestmentOpportunityBriefing({ results: { top100: page([{ ...candidate, valuationSummary: { ...valuation, periodEnd: '2025-09-30' } }]) }, discovery, now: NOW })
    expect(invalid.leaders[0]).toMatchObject({ valuation: null, margin: null })
  })
})
