import { describe, expect, it } from 'vitest'
import { buildOpportunityShortlist, compareEntryPrice } from '../lib/discovery/opportunityShortlist.js'
import { analyzeHypotheticalAllocation, planHypotheticalAllocation } from '../lib/investment/contributionPlanning.js'

const range = { low: 100, base: 200, high: 300, unit: 'USD/share' }
const marked = value => ({ price: { value, asOf: '2026-12-24T17:00:00Z', source: 'fixture-feed' } })
function item(symbol, price, classifications = [], overrides = {}) {
  return { candidate: { symbol, stage: 'RESEARCH_QUALIFIED' }, current: true, classifications,
    valuation: { range }, margin: price == null ? null : marked(price), ...overrides }
}

describe('long-term opportunity shortlist', () => {
  it.each([
    [150, 'AT_OR_BELOW_ENTRY'], [150.01, 'ENTRY_TO_BASE'], [200, 'ENTRY_TO_BASE'], [200.01, 'ABOVE_BASE'],
    [300, 'ABOVE_BASE'], [300.01, 'ABOVE_BULL'],
  ])('uses unrounded policy inputs and separate base and bull bands for %s', (price, position) => {
    const entry = compareEntryPrice(range, marked(price))
    expect(entry.position).toBe(position)
    expect(entry.reference).toEqual({ marginPercent: 25, value: 150, unit: 'USD/share' })
    expect(entry.marginPercent).toBeCloseTo(100 * (200 - price) / 200)
    expect(entry.declineToEntryPercent).toBeCloseTo(100 * Math.max(0, price - 150) / price)
    expect(entry.requiredBasePerShare).toBeCloseTo(price * 4 / 3)
  })

  it('groups by evidence, prioritizes a deteriorating thesis, and uses no cross-industry ranking', () => {
    const fund = item('VTI', null, [], { candidate: { symbol: 'VTI', stage: 'RESEARCH_QUALIFIED', fund: { expensePercent: .03 },
      suitability: { profile: 'FUND' } }, valuation: null })
    const result = buildOpportunityShortlist([item('Z', 140), item('C', 320, ['HIGH_QUALITY_COMPOUNDER']), item('A', 130),
      item('Q', 155), item('B', 145), item('D', 130, ['FINANCIAL_DETERIORATION']), item('S', 160, ['EMERGING_GROWTH_OPPORTUNITY']),
      item('G', null, [], { valuation: null }), item('P', 100, [], { current: false, margin: null, valuation: null }), fund])
    const summary = Object.fromEntries(result.groups.map(group => [group.key, { count: group.count, visible: group.items.map(i => i.candidate.symbol) }]))
    expect(summary).toEqual({
      DETERIORATING: { count: 1, visible: ['D'] }, ATTRACTIVE: { count: 3, visible: ['A', 'B', 'Z'] },
      APPROACHING: { count: 1, visible: ['Q'] }, QUALITY_WAIT: { count: 1, visible: ['C'] }, EMERGING: { count: 1, visible: ['S'] },
      FUND: { count: 1, visible: ['VTI'] }, INCOMPLETE: { count: 2, visible: ['G', 'P'] },
    })
    expect(result.groups[0].items[0].entry.position).toBe('AT_OR_BELOW_ENTRY')
    expect(result.currentEntryCount).toBe(3)
    expect(result.nearEntryCount).toBe(1)
  })

  it('keeps an expired observation separate and reports no current attractive opportunity', () => {
    const previous = { mark: marked(130), valuation: { range } }
    const shortlist = buildOpportunityShortlist([item('AAPL', null, [], { current: false, valuation: null, datedValuation: previous })])
    expect(shortlist).toMatchObject({ currentEntryCount: 0, nearEntryCount: 0, groups: [{ key: 'INCOMPLETE' }],
      dated: [{ entry: { position: 'AT_OR_BELOW_ENTRY' } }] })
    expect(compareEntryPrice(range, null)).toMatchObject({ position: 'PRICE_UNAVAILABLE', mark: null })
    expect(compareEntryPrice(null, marked(1))).toBeNull()
  })

  it('uses the existing contribution planner to surface an ETF and direct-stock concentration conflict', () => {
    const holdings = [
      { symbol: 'VTI', valueUsd: 140, targetPercent: 70, priceUsd: 250, fractional: true },
      { symbol: 'QQQ', valueUsd: 40, targetPercent: 20, priceUsd: 500, fractional: true },
      { symbol: 'AAPL', valueUsd: 20, targetPercent: 10, priceUsd: 200, fractional: true },
    ]
    const plan = planHypotheticalAllocation({ cashUsd: 0, contributionUsd: 25, positions: holdings })
    expect(plan.positions.map(position => position.spentUsd)).toEqual([17.5, 5, 2.4])
    expect(plan.remainingCashUsd).toBe(.1)
    const exposure = analyzeHypotheticalAllocation(plan, { company: 'AAPL', now: '2026-12-27T01:00:00Z' }).issuers.find(row => row.symbol === 'AAPL')
    expect(exposure).toMatchObject({ directUsd: 22.4, funds: ['VTI', 'QQQ'] })
    expect(exposure.knownPercent).toBeCloseTo((22.4 + 157.5 * .0664 + 45 * .0813) / 225 * 100)
    expect(exposure.knownPercent).toBeGreaterThan(10)
  })
})
