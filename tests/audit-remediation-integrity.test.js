import { describe, expect, it, vi } from 'vitest'
import { buildInvestmentOpportunityBriefing, retainedValuationEvidence, selectPriceableResearch } from '../lib/discovery/investmentOpportunityBriefing.js'
import { applyComparableForwardPerformance, buildLongTermForwardObservation } from '../lib/intelligence/longTermRecommendationBenchmark.js'
import { evaluateLongTermTotalReturn } from '../lib/intelligence/longTermTotalReturn.js'
import { evaluateLongTermActionPolicy } from '../lib/intelligence/longTermActionPolicy.js'
import { buildCombinedIssuerExposure } from '../lib/intelligence/longTermPortfolioPricing.js'
import { createTwelveDataClient } from '../lib/market/twelveDataClient.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'
import { createWatchlistRefreshHandler } from '../netlify/functions/watchlist-refresh.js'
import { retainedScreenFixture, QUOTE_TIME } from './fixtures/opportunityQuoteFixtures.js'

describe('market data audit regressions', () => {
  it('requires last_quote_at for company and benchmark evidence even with a recent bar opening', async () => {
    const providerIdentity = { exchange: 'NASDAQ', compatibleMics: ['XNAS'] }
    const quote = { symbol: 'AAPL', close: '150', exchange: 'NASDAQ', mic_code: 'XNAS', currency: 'USD',
      is_market_open: true, timestamp: 1798470300 }
    const fetchImpl = vi.fn().mockResolvedValueOnce(Response.json(quote))
      .mockResolvedValueOnce(Response.json({ ...quote, last_quote_at: quote.timestamp + 10 }))
      .mockResolvedValueOnce(Response.json(quote))
    const client = createTwelveDataClient({ apiKey: 'fixture', fetchImpl })
    const options = { providerIdentity, strictResearchQuote: true }
    expect((await client.getQuote('AAPL', options)).data).toMatchObject({ sourceTimestampStatus: 'MISSING', sourceObservedAt: null })
    expect((await client.getQuote('AAPL', options)).data).toMatchObject({ sourceTimestampStatus: 'VALID',
      sourceObservedAt: new Date((quote.timestamp + 10) * 1000).toISOString(), priceBasis: 'AS_TRADED_AT_OBSERVATION' })
    expect(new URL(fetchImpl.mock.calls[0][0]).searchParams.get('interval')).toBe('1min')
    expect((await client.getQuote('AAPL')).data).toMatchObject({ sourceTimestampStatus: 'MISSING', sourceObservedAt: null })
  })

  it('rejects anonymous and cross-organization Watchlist refreshes before provider work', async () => {
    const getWatchlist = vi.fn(async group => ({ group, quotes: [] }))
    const handler = createWatchlistRefreshHandler({ serviceFactory: () => ({ getWatchlist }),
      authProvider: { authenticate: async ({ token }) => token === 'fixture'
        ? { ok: true, user: { id: 'audit-user', status: 'active' },
          session: { id: 'audit-session', userId: 'audit-user', status: 'active', expiresAt: '2099-01-01T00:00:00Z', metadata: { localDevelopmentOnly: true } } }
        : { ok: false } },
      authorizationService: { assert: () => ({ allowed: true }) }, repositoryFactory: () => ({ end() {} }),
      organizationMembershipRepository: { getMembership: async (organizationId) => organizationId === 'org-a'
        ? { organizationId, userId: 'audit-user', role: 'owner', status: 'active' } : null } })
    const request = { httpMethod: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId: 'org-a', group: 'core' }) }
    expect((await handler(request)).statusCode).toBe(401)
    const active = { ...request, headers: { ...request.headers, authorization: 'Bearer fixture', 'x-csrf-token': 'fixture' } }
    const crossTenant = { ...active, body: JSON.stringify({ organizationId: 'org-b', group: 'core' }) }
    expect((await handler(crossTenant)).statusCode).toBe(403)
    expect(getWatchlist).not.toHaveBeenCalled()
    expect((await handler(active)).statusCode).toBe(200)
    expect(getWatchlist).toHaveBeenCalledExactlyOnceWith('core')
  })

  it('reserves the same eight credits before concurrent opportunity, Watchlist, SPY, Research and decision dispatches', async () => {
    let remaining = 8
    const reserveCredits = vi.fn(async credits => {
      if (remaining < credits) return false
      remaining -= credits
      return true
    })
    const fetchImpl = vi.fn(async () => Response.json({ status: 'error', code: 503 }))
    const client = () => createTwelveDataClient({ apiKey: 'fixture', fetchImpl, reserveCredits })
    const dashboard = client().getQuotes(['AAPL', 'AMAT', 'TXN', 'KLAC', 'COST'])
    const briefing = client().getQuote('SPY')
    const history = client().getCandles('SPY', { limit: 260 })
    const research = client().getQuote('GOOGL')
    const decision = client().getQuote('MSFT')
    const watchlist = client().getQuotes(['SOUN', 'RKLB', 'BBAI', 'JOBY', 'ACHR', 'MSTR'])
    const results = await Promise.all([dashboard, briefing, history, research, decision, watchlist])
    expect(results.map(result => result.usage.reservedCredits)).toEqual([5, 1, 1, 1, 0, 0])
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    expect(remaining).toBe(0)
    expect(results.every(result => result.usage.confirmedCredits === null)).toBe(true)
  })
})

describe('historical financial evidence audit regressions', () => {
  it('keeps recorded models after the verification window without current valuation or recommendation authority', () => {
    const results = retainedScreenFixture()
    const candidate = results.top100.candidates[0]
    expect(selectPriceableResearch(results, Date.parse(QUOTE_TIME))).toHaveLength(5)
    const original = JSON.stringify(candidate)
    for (const time of ['2026-12-28T18:00:00Z', '2026-12-29T16:00:00Z', '2026-12-30T16:00:00Z',
      '2026-12-31T16:00:00Z', '2027-01-01T16:00:00Z', '2027-01-02T16:00:00Z']) {
      const now = Date.parse(time)
      const briefing = buildInvestmentOpportunityBriefing({ results, now })
      expect(briefing).toMatchObject({ eligibleCount: 0, qualified: 0, valuationQualified: 0, expired: 5, unavailable: 0, recommendations: [] })
      expect(briefing.previousResearch.find(item => item.candidate.symbol === 'AAPL').valuation)
        .toMatchObject({ verifiedAt: candidate.retrievedAt, calculatedAt: null, range: candidate.valuationSummary.range })
    }
    expect(retainedValuationEvidence({ ...candidate, cik: 'wrong' }, Date.parse(QUOTE_TIME))).toBeNull()
    expect(JSON.stringify(candidate)).toBe(original)
  })
})

describe('stock split audit regressions', () => {
  const observedAt = '2026-12-28T16:01:00Z'
  const initial = { symbol: 'AAPL', value: 1000, dataStatus: 'LIVE', source: 'fixture', mic: 'XNAS', currency: 'USD',
    priceBasis: 'AS_TRADED_AT_OBSERVATION', asOf: '2026-12-22T16:00:00Z' }
  const terminal = { ...initial, value: 100, asOf: '2026-12-28T16:00:00Z' }
  const input = initialMark => ({ symbol: 'AAPL', decisionDomain: 'LONG_TERM_INVESTMENT', eligibility: 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW',
    sources: { price: initialMark } })
  const ledger = (mark, events, extra = {}) => ({ symbol: mark.symbol, mic: mark.mic, currency: mark.currency, quoteSource: mark.source,
    coveredFrom: initial.asOf, coveredThrough: terminal.asOf, retrievedAt: observedAt, quoteBasis: 'UNADJUSTED_PRICE',
    source: 'fixture issuer notice', reference: 'fixture notice id', complete: true, events, ...extra })
  const split = (value, day) => ({ id: 'split-' + day, kind: 'SPLIT', reference: 'issuer-fixture-' + day, value,
    effectiveAt: '2026-12-' + day + 'T14:30:00Z', availableAt: '2026-12-22T17:00:00Z' })

  it.each([
    [1000, 100, [split(10, 24)]],
    [100, 1000, [split(0.1, 24)]],
    [1000, 200, [split(10, 24), split(0.5, 27)]],
  ])('keeps economic value unchanged across forward, reverse and multiple splits', (opening, ending, events) => {
    const evidence = input({ ...initial, value: opening })
    const targetMark = { ...terminal, value: ending }
    const observation = buildLongTermForwardObservation({ evidence, targetMark, observedAt })
    expect(observation.targetReturnPercent).toBeNull()
    const performance = evaluateLongTermTotalReturn({ evidence, observation, targetLedger: ledger(targetMark, events) })
    expect(applyComparableForwardPerformance(evidence, observation, performance).targetReturnPercent).toBeCloseTo(0)
    expect(observation.marks.target.value).toBe(ending)
    const unresolved = evaluateLongTermTotalReturn({ evidence, observation, targetLedger: ledger(targetMark, events, { fractionalEntitlement: 'UNRESOLVED' }) })
    expect(unresolved.target).toBeNull()
  })

  it('normalizes a benchmark split independently and refuses to apply splits to already adjusted marks', () => {
    const vti = { ...initial, symbol: 'VTI', mic: 'ARCX', value: 250 }
    const evidence = { ...input(initial), benchmark: { status: 'CAPTURED_AT_SAVE_REVIEW', mark: vti } }
    const benchmarkMark = { ...vti, value: 125, asOf: terminal.asOf }
    const observation = buildLongTermForwardObservation({ evidence, targetMark: terminal, benchmarkMark, observedAt })
    const performance = evaluateLongTermTotalReturn({ evidence, observation, targetLedger: ledger(terminal, [split(10, 24)]),
      benchmarkLedger: ledger(benchmarkMark, [split(2, 27)]) })
    expect(applyComparableForwardPerformance(evidence, observation, performance).relativeReturnPoints).toBeCloseTo(0)
    const common = { priceBasis: 'SPLIT_ADJUSTED', splitAdjustment: { reference: 'fixture basis', adjustedThrough: terminal.asOf, verified: true } }
    const adjusted = input({ ...initial, ...common, value: 100 })
    const adjustedMark = { ...terminal, ...common }
    const comparable = buildLongTermForwardObservation({ evidence: adjusted, targetMark: adjustedMark, observedAt })
    expect(comparable.targetReturnPercent).toBeCloseTo(0)
    expect(evaluateLongTermTotalReturn({ evidence: adjusted, observation: comparable, targetLedger: ledger(adjustedMark, [split(10, 24)]) }).target).toBeNull()
    expect(buildLongTermForwardObservation({ evidence: adjusted, targetMark: { ...adjustedMark,
      splitAdjustment: { ...common.splitAdjustment, reference: 'other basis' } }, observedAt }).targetReturnPercent).toBeNull()
  })
})

describe('ETF look-through audit regressions', () => {
  const time = '2026-12-20T17:00:00Z'
  it('shows 25% direct Apple and the separate disclosed ETF exposure with an optional limit', () => {
    const eligibility = { symbol: 'AAPL', recommendation: 'WAIT', evidenceQuality: { completeness: '6/6' }, generatedAt: time }
    const accountContext = { cashUsd: 100, holdings: [{ symbol: 'AAPL', quantity: 1 }, { symbol: 'VTI', quantity: 1 }],
      fractionalPlanningSymbols: ['AAPL'] }
    const priceEvidence = { price: 25 }
    const valuation = { intrinsicValueRange: { base: 100 / 3 + 0.01, high: 45 } }
    const additionalHolding = { positions: [{ symbol: 'VTI', quantity: 1, marketValueUsd: 75 }] }
    const original = evaluateLongTermActionPolicy({ eligibility, valuation, priceEvidence, accountContext, additionalHolding })
    expect(original.recommendation).toBe('ADD')
    expect(original.sizing.proposedShareQuantity).toBe(1)
    expect(original.issuerExposure.after.directPercent).toBeCloseTo(25)
    expect(original.issuerExposure.after.combinedDisclosedPercent).toBeCloseTo(27.49)
    expect(evaluateLongTermActionPolicy({ eligibility, valuation, priceEvidence, additionalHolding,
      accountContext: { ...accountContext, combinedIssuerLimitPercent: 25 } }))
      .toMatchObject({ recommendation: 'HOLD', sizing: { status: 'WITHHELD' }, issuerExposure: { limitStatus: 'EXCEEDED' } })
  })

  it('separates both ETF disclosures, unknown fund coverage and expired disclosures', () => {
    const positions = [{ symbol: 'AAPL', marketValueUsd: 25 }, { symbol: 'VTI', marketValueUsd: 25 },
      { symbol: 'QQQ', marketValueUsd: 25 }, { symbol: 'UNDISCLOSED', assetType: 'etf', marketValueUsd: 25 }]
    const exposure = buildCombinedIssuerExposure({ symbol: 'AAPL', positions, cashUsd: 0, generatedAt: time })
    expect(exposure).toMatchObject({ directPercent: 25, completeness: 'PARTIAL' })
    expect(exposure.knownIndirectPercent).toBeGreaterThan(0)
    expect(exposure.unresolvedPercent).toBeGreaterThan(25)
    expect(exposure.disclosures.map(disclosure => disclosure.symbol)).toEqual(['VTI', 'QQQ', 'UNDISCLOSED'])
    expect(buildCombinedIssuerExposure({ symbol: 'AAPL', positions, cashUsd: 0, generatedAt: '2028-01-01T00:00:00Z' }))
      .toMatchObject({ knownIndirectPercent: 0, unresolvedPercent: 75 })
    expect(normalizeOwnerPortfolioInput({ decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2026-12-20', cashUsd: 10, holdings: [], combinedIssuerLimitPercent: '26.5' }, { now: time }))
      .toMatchObject({ ok: true, data: { combinedIssuerLimitPercent: 26.5 } })
  })
})
