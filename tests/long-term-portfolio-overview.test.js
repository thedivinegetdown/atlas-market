import { describe, expect, it } from 'vitest'
import { buildLongTermPortfolioOverview } from '../lib/discovery/longTermPortfolioOverview.js'

const generatedAt = '2026-11-30T12:00:00Z'
const expiresAt = '2026-11-30T12:01:00Z'
const snapshot = { decisionDomain: 'LONG_TERM_INVESTMENT', accountId: 'fidelity-roth-ira', asOfDate: '2026-11-29',
  cashUsd: 100, evidenceClassification: 'OWNER_REPORTED_UNVERIFIED', boundaries: { brokerageConnected: false, liveBrokerExecution: 'NEVER' },
  holdings: [{ symbol: 'AAPL', quantity: 1 }, { symbol: 'VTI', quantity: 0.5 }] }
const candidates = [{ symbol: 'AAPL', priceEvidence: { symbol: 'AAPL', price: 100,
  instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
  provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', fallbackUsed: false, asOf: generatedAt } },
decision: { price: { expiresAt } } }]
const fundDecision = { price: { symbol: 'VTI', mic: 'ARCX', currency: 'USD', value: 400, source: 'fixture-provider',
  dataStatus: 'LIVE', asOf: generatedAt, expiresAt } }

describe('read-only long-term portfolio overview', () => {
  it('shows direct allocation and source-dated lower bounds from partial disclosed fund holdings', () => {
    const summary = buildLongTermPortfolioOverview({ snapshot, candidates, fundDecision, generatedAt })
    expect(summary).toMatchObject({ status: 'MARKED', cashUsd: 100, totalMarkedValueUsd: 400,
      holdings: [{ symbol: 'AAPL', valueUsd: 100, directAllocationPercent: 25 }, { symbol: 'VTI', valueUsd: 200, directAllocationPercent: 50 }],
      vtiLookThrough: { lowerBound: true, coverage: 'DISCLOSED_TOP_HOLDINGS', asOfDate: '2026-08-31' } })
    const apple = summary.vtiLookThrough.exposure.find(({ symbol }) => symbol === 'AAPL')
    expect(apple.throughVtiPercent).toBeCloseTo(3.15)
    expect(apple.minimumCombinedPercent).toBeCloseTo(28.15)
    expect(summary.downsideScenarios).toEqual([
      { holdingsDeclinePercent: 10, lossUsd: 30, accountDeclinePercent: 7.5, scenarioValueUsd: 370 },
      { holdingsDeclinePercent: 20, lossUsd: 60, accountDeclinePercent: 15, scenarioValueUsd: 340 },
      { holdingsDeclinePercent: 30, lossUsd: 90, accountDeclinePercent: 22.5, scenarioValueUsd: 310 },
      { holdingsDeclinePercent: 40, lossUsd: 120, accountDeclinePercent: 30, scenarioValueUsd: 280 },
    ])
  })

  it('shows the disclosed issuer exposures when the account holds only VTI', () => {
    const vtiOnly = { ...snapshot, holdings: [{ symbol: 'VTI', quantity: 0.5 }] }
    const overview = buildLongTermPortfolioOverview({ snapshot: vtiOnly, candidates: [], fundDecision, generatedAt })
    expect(overview.totalMarkedValueUsd).toBe(300)
    expect(overview.vtiLookThrough.exposure.map(({ symbol }) => symbol)).toEqual(['NVDA', 'AAPL', 'MSFT', 'AMZN'])
    const apple = overview.vtiLookThrough.exposure.find(({ symbol }) => symbol === 'AAPL')
    expect(apple.directHoldingPresent).toBe(false)
    expect(apple.throughVtiPercent).toBeCloseTo(4.2)
    expect(apple.minimumCombinedPercent).toBe(apple.throughVtiPercent)
  })

  it('withholds denominators for incomplete marks, stale snapshot dates and other accounts', () => {
    const expired = { price: { ...fundDecision.price, expiresAt: '2026-11-30T11:59:59Z' } }
    const result = buildLongTermPortfolioOverview({ snapshot, candidates, fundDecision: expired, generatedAt })
    expect(result).toMatchObject({ status: 'PARTIAL', totalMarkedValueUsd: null, cashUsd: 100, downsideScenarios: [],
      holdings: [{ valueUsd: 100, directAllocationPercent: null }, { valueUsd: null, directAllocationPercent: null }], vtiLookThrough: null })
    expect(buildLongTermPortfolioOverview({ snapshot: { ...snapshot, cashUsd: null }, candidates, fundDecision, generatedAt }).downsideScenarios).toEqual([])
    expect(buildLongTermPortfolioOverview({ snapshot: { ...snapshot, holdings: [] }, candidates, fundDecision, generatedAt }).downsideScenarios).toEqual([])
    for (const invalid of [{ ...snapshot, accountId: 'fidelity-individual' }, { ...snapshot, asOfDate: '2025-11-30' }]) {
      expect(buildLongTermPortfolioOverview({ snapshot: invalid, candidates, fundDecision, generatedAt })).toMatchObject({
        status: 'UNAVAILABLE', cashUsd: null, holdings: [],
      })
    }
  })
})
