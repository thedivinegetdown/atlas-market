import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCreditBudget } from '../lib/market/creditBudget.js'
import { createMarketDataService } from '../lib/market/marketDataService.js'
import { createOpportunityQuoteEvaluation } from '../lib/discovery/opportunityQuoteEvaluation.js'
import { buildInvestmentOpportunityBriefing, selectPriceableResearch, markFromCache } from '../lib/discovery/investmentOpportunityBriefing.js'
import { createLongTermOpportunityQuotesHandler } from '../netlify/functions/long-term-opportunity-quotes.js'
import { OPPORTUNITY_SYMBOLS, QUOTE_TIME, providerQuoteFixture, retainedScreenFixture } from './fixtures/opportunityQuoteFixtures.js'

afterEach(() => vi.useRealTimers())

function fixture(payload = providerQuoteFixture()) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(QUOTE_TIME))
  const budget = createCreditBudget()
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(payload)))
  const marketDataService = createMarketDataService({ twelveDataApiKey: 'fixture', budget, fetchImpl, logger: { warn() {}, info() {} } })
  const reserve = vi.fn(async () => true)
  const evaluate = createOpportunityQuoteEvaluation({ marketDataService, clock: () => new Date().toISOString() })
  return { budget, fetchImpl, marketDataService, reserve, evaluate }
}

describe('Owner opportunity quotes', () => {
  it('reuses qualified retained models and acquires one exchange-bound, quote-only batch at five credits', async () => {
    const { budget, fetchImpl, reserve, evaluate } = fixture()
    const results = retainedScreenFixture()
    const evaluated = await evaluate({ results, reserve })
    expect(evaluated.quotes.map(q => q.symbol)).toEqual(OPPORTUNITY_SYMBOLS)
    expect(evaluated.quotes.every(q => q.instrumentIdentity.exchange === 'NASDAQ' && q.instrumentIdentity.currency === 'USD')).toBe(true)
    expect(reserve).toHaveBeenCalledExactlyOnceWith(5, 8)
    const request = new URL(fetchImpl.mock.calls[0][0])
    expect(request.pathname).toBe('/quote')
    expect(request.searchParams.get('symbol')).toBe(OPPORTUNITY_SYMBOLS.map(s => s + ':NASDAQ').join(','))
    expect(request.searchParams.get('interval')).toBe('1min')
    expect(budget.inspect().minuteUsed).toBe(5)
    const now = Date.parse(QUOTE_TIME)
    const briefing = buildInvestmentOpportunityBriefing({ results, quotes: evaluated.quotes, now })
    expect(briefing.comparison.candidates.filter(item => item.margin)).toHaveLength(5)
    expect(briefing.shortlist.groups.flatMap(group => group.items)).toHaveLength(5)
    expect(briefing.recommendations).toEqual([])
    expect((await evaluate({ results, reserve })).accounting).toMatchObject({ plannedSymbols: [], reservedCredits: 0, submittedRequests: 0, confirmedCredits: null })
    expect(fetchImpl).toHaveBeenCalledOnce()
    const expired = buildInvestmentOpportunityBriefing({ results, quotes: evaluated.quotes, now: now + 90_000 })
    expect(expired.comparison.candidates.every(item => item.margin === null)).toBe(true)
    expect(expired.shortlist.dated.length).toBeGreaterThan(0)
    const kla = selectPriceableResearch(results, now).find(item => item.candidate.symbol === 'KLAC')
    const quote = evaluated.quotes.find(item => item.symbol === 'KLAC')
    const preSplit = '2026-06-11T20:00:00Z'
    expect(markFromCache({ ...kla.candidate, expiresAt: '2026-06-12T01:00:00Z' }, { ...kla.valuation, periodEnd: '2026-06-01' },
      { ...quote, provenance: { ...quote.provenance, observedAt: preSplit } }, Date.parse(preSplit))).toBeNull()
  })

  it('keeps valid peers when a response is stale, lacks MIC, contradicts the listing or is throttled', async () => {
    const payload = providerQuoteFixture()
    payload['AAPL:NASDAQ'].last_quote_at -= 91
    delete payload['AMAT:NASDAQ'].mic_code
    payload['TXN:NASDAQ'].exchange = 'NYSE'
    payload['KLAC:NASDAQ'] = { code: 429, status: 'error' }
    const { evaluate, reserve, fetchImpl } = fixture(payload)
    const input = { results: retainedScreenFixture(), reserve }
    const result = await evaluate(input)
    expect(result.issue).toBe('PROVIDER_PAUSED')
    expect(result.quotes.map(q => q.symbol)).toEqual(['COST'])
    expect((await evaluate(input)).accounting).toMatchObject({ reservedCredits: 0, submittedRequests: 0, confirmedCredits: null })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('rejects closed, delayed and timestamp-only observations, including an observation that expires in flight', async () => {
    const payload = providerQuoteFixture()
    payload['AAPL:NASDAQ'].is_market_open = false
    delete payload['AMAT:NASDAQ'].last_quote_at
    payload['TXN:NASDAQ'].is_delayed = true
    payload['KLAC:NASDAQ'].last_quote_at -= 74
    const { evaluate, reserve, fetchImpl } = fixture(payload)
    fetchImpl.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date(Date.parse(QUOTE_TIME) + 1000))
      return new Response(JSON.stringify(payload))
    })
    expect((await evaluate({ results: retainedScreenFixture(), reserve })).quotes.map(q => q.symbol)).toEqual(['COST'])
  })

  it('uses zero provider requests for missing or expired financial evidence and when shared capacity is exhausted', async () => {
    const { evaluate, reserve, fetchImpl, budget } = fixture()
    const results = retainedScreenFixture()
    const expired = retainedScreenFixture()
    for (const candidate of expired.top100.candidates) candidate.expiresAt = QUOTE_TIME
    expect((await evaluate({ reserve })).eligible).toEqual([])
    expect((await evaluate({ results: expired, reserve })).eligible).toEqual([])
    expect(reserve).not.toHaveBeenCalled()
    expect((await evaluate({ results, reserve: async () => false })).issue).toBe('SHARED_BUDGET_UNAVAILABLE')
    budget.consume(4)
    expect((await evaluate({ results, reserve })).issue).toBe('PROVIDER_PAUSED')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects unauthenticated, cross-tenant, unapproved and overlapping requests before acquisition', async () => {
    const { marketDataService, reserve } = fixture()
    const get = vi.fn(async () => ({ cycle: { results: retainedScreenFixture() } }))
    const handler = createLongTermOpportunityQuotesHandler({ marketDataService, reserveCredits: reserve, discoveryRepository: { ready: async () => true, get },
      clock: () => QUOTE_TIME, authProvider: { authenticate: async () => ({ ok: true, user: { id: 'owner', status: 'active' },
        session: { id: 'fixture-session', userId: 'owner', status: 'active', expiresAt: '2099-01-01T00:00:00.000Z', metadata: { localDevelopmentOnly: true } } }) },
      authorizationService: { assert: () => ({ allowed: true }) }, repositoryFactory: () => ({ end() {} }),
      organizationMembershipRepository: { getMembership: async () => ({ organizationId: 'org-a', userId: 'owner', role: 'owner', status: 'active' }) } })
    const event = { httpMethod: 'POST', headers: { authorization: 'Bearer fixture', 'x-csrf-token': 'fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId: 'org-a', operation: 'evaluate-quotes' }) }
    expect((await handler({ ...event, headers: { 'content-type': 'application/json' } })).statusCode).toBe(401)
    expect((await handler({ ...event, body: JSON.stringify({ organizationId: 'other', operation: 'evaluate-quotes' }) })).statusCode).toBe(403)
    expect((await handler({ ...event, body: JSON.stringify({ organizationId: 'org-a', operation: 'evaluate-quotes', prices: [1] }) })).statusCode).toBe(400)
    expect(get).not.toHaveBeenCalled()
    const [first, second] = await Promise.all([handler(event), handler(event)])
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409])
    expect(get).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-a', userId: 'owner', teamWorkspaceId: null })
  })
})
