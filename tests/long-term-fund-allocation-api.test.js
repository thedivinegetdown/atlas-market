import { describe, expect, it, vi } from 'vitest'
import { createLongTermDecisionIntelligenceHandler } from '../netlify/functions/long-term-decision-intelligence.js'
import { createLongTermRecommendationRecordsHandler } from '../netlify/functions/long-term-recommendation-records.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'
import { issueCsrfToken } from '../lib/security/csrfProtection.js'
import { getLongTermQuoteDeadline } from '../lib/intelligence/longTermQuoteDeadline.js'
import { createMarketDataService } from '../lib/market/marketDataService.js'

const NOW = '2026-11-29T19:00:00Z'
const user = { id: 'test-owner', status: 'active' }
const session = { id: 'test-session', userId: user.id, status: 'active', expiresAt: '2099-01-01T00:00:00Z' }
const quote = (changes = {}) => ({
  symbol: 'VTI', price: 400, instrumentIdentity: { mic: 'ARCX', currency: 'USD' },
  provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt: NOW, fallbackUsed: false },
  ...changes,
})
const request = (query = {}) => ({ httpMethod: 'GET', headers: { authorization: 'Bearer fixture-token' },
  queryStringParameters: { organizationId: 'org-test', symbol: 'VTI', ...query } })

function configuration({ target = 70, holdings = [], cashUsd = 200, fractionals = ['VTI'], marketQuote, now = NOW } = {}) {
  const data = normalizeOwnerPortfolioInput({ decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: now.slice(0, 10), cashUsd, holdings,
    vtiTargetAllocationPercent: target, fractionalPlanningSymbols: fractionals }, { now }).data
  return {
    authProvider: { authenticate: async () => ({ ok: true, user, session }) },
    authorizationService: { assert: () => ({ allowed: true }) },
    organizationMembershipRepository: { getMembership: async () => ({ organizationId: 'org-test', userId: user.id, role: 'owner', status: 'active' }) },
    repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() }, env: { NODE_ENV: 'test' }, clock: () => now,
    accountContextRepository: { getLatest: vi.fn(async () => ({ id: 'snapshot1', payload: { snapshot: data, contentFingerprint: 'owner-fingerprint' } })) },
    fundamentalService: { readResearchEvidence: vi.fn() }, thesisRepository: { listVersionHistory: vi.fn() },
    marketDataService: { getQuote: vi.fn(async () => marketQuote ?? quote()) },
  }
}

const body = (response) => JSON.parse(response.body).data

describe('long-term VTI allocation over the existing recommendation boundary', () => {
  it('enforces authentication, tenant membership and controlled read before portfolio records or quotes', async () => {
    const configured = configuration()
    const handler = createLongTermDecisionIntelligenceHandler(configured)
    expect((await handler({ ...request(), headers: {} })).statusCode).toBe(401)
    expect((await handler(request({ organizationId: 'wrong-org' }))).statusCode).toBe(403)
    expect((await handler(request({ vtiTargetAllocationPercent: '99' }))).statusCode).toBe(400)
    expect((await handler({ ...request(), httpMethod: 'POST' })).statusCode).toBe(405)
    expect((await handler(request({ symbol: 'QQQ' }))).statusCode).toBe(400)
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
  })

  it('sizes a capped allocation from scoped reported cash, an owner target and an identified quote', async () => {
    const configured = configuration()
    const response = await createLongTermDecisionIntelligenceHandler(configured)(request())
    expect(response.statusCode).toBe(200)
    expect(body(response)).toMatchObject({ readOnly: true, serverOwnedEvidence: true, liveBrokerExecution: 'NEVER',
      longTermDecisionIntelligence: { recommendation: 'BUY', valuation: null, actionPolicy: { version: 'vti-owner-allocation-policy-v2' },
        fundAllocation: { targetPercent: 70, currentPercent: 0 }, price: { symbol: 'VTI', mic: 'ARCX', currency: 'USD', value: 400 },
        sizing: { proposedAmountUsd: 50, proposedShareQuantity: 0.125, limitPriceUsd: 400, afterIssuerAllocationPercent: 25 },
      }, recommendationReview: { eligibility: 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW', reviewFingerprint: expect.any(String) } })
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledWith({ scope: expect.objectContaining({
      organizationId: 'org-test', userId: user.id, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT',
    }) })
    expect(configured.marketDataService.getQuote).toHaveBeenCalledExactlyOnceWith('VTI', expect.objectContaining({ providerIdentity: expect.objectContaining({ compatibleMics: ['ARCX'] }) }))
    expect(configured.fundamentalService.readResearchEvidence).not.toHaveBeenCalled()
    expect(configured.thesisRepository.listVersionHistory).not.toHaveBeenCalled()
  })

  it.each(['valid', 'foreign currency', 'Finnhub only'])('checks the preview quote path with %s configuration', async (scenario) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(NOW))
    const quotes = {
      VTI: { exchange: 'NYSE ARCA', mic_code: 'ARCX', currency: 'USD', close: '320', is_market_open: true, last_quote_at: '2026-11-29T18:59:57Z' },
      AAPL: { exchange: 'NASDAQ', mic_code: 'XNGS', currency: 'USD', close: '200', is_market_open: true, last_quote_at: '2026-11-29T18:59:15Z' },
      MSFT: { exchange: 'NASDAQ', mic_code: 'XNGS', currency: scenario === 'foreign currency' ? 'CAD' : 'USD', close: '400', is_market_open: true, last_quote_at: '2026-11-29T18:59:50Z' },
    }
    const requested = []
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const { hostname, pathname, searchParams } = new URL(url)
      const symbol = searchParams.get('symbol')
      const mic = searchParams.get('mic_code')
      requested.push({ hostname, pathname, symbol, mic })
      if (mic !== quotes[symbol]?.mic_code) return Response.json({ status: 'error', code: 404 }, { status: 404 })
      return Response.json({ symbol, ...quotes[symbol] })
    }))
    try {
      const configured = configuration({ target: 50, cashUsd: 120,
        holdings: [{ symbol: 'AAPL', quantity: 0.25 }, { symbol: 'MSFT', quantity: 0.2 }, { symbol: 'VTI', quantity: 0.2 }] })
      const marketDataService = createMarketDataService({ finnhubApiKey: 'fixture-finnhub',
        twelveDataApiKey: scenario === 'Finnhub only' ? '' : 'fixture-twelvedata', logger: { info: vi.fn(), warn: vi.fn() } })
      const result = await createLongTermDecisionIntelligenceHandler({ ...configured, marketDataService })(request())
      expect(result.statusCode).toBe(200)
      const { longTermDecisionIntelligence: decision, recommendationReview } = body(result)

      if (scenario === 'Finnhub only') {
        expect(requested).toEqual([])
        expect(decision).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', price: null, sizing: { proposedAmountUsd: null } })
        return
      }
      expect(requested).toEqual([
        { hostname: 'api.twelvedata.com', pathname: '/quote', symbol: 'VTI', mic: 'ARCX' },
        { hostname: 'api.twelvedata.com', pathname: '/quote', symbol: 'AAPL', mic: 'XNGS' },
        { hostname: 'api.twelvedata.com', pathname: '/quote', symbol: 'MSFT', mic: 'XNGS' },
      ])
      if (scenario === 'foreign currency') {
        expect(decision).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', portfolioPricing: null,
          sizing: { proposedAmountUsd: null }, missingEvidence: expect.arrayContaining([expect.objectContaining({ key: 'pricedPortfolio' })]) })
      } else {
        expect(decision).toMatchObject({ recommendation: 'ADD', price: { mic: 'ARCX', currency: 'USD', source: 'twelvedata' },
          portfolioPricing: { marketValueUsd: 130, positions: [
            { symbol: 'AAPL', mark: { mic: 'XNGS' } }, { symbol: 'MSFT', mark: { mic: 'XNGS' } },
          ] }, sizing: { proposedAmountUsd: 29.76, proposedShareQuantity: 0.093, limitPriceUsd: 320 } })
        expect(decision.fundAllocation.currentPercent).toBeCloseTo(64 / 314 * 100)
        expect(getLongTermQuoteDeadline(decision)).toBe(Date.parse('2026-11-29T19:00:45Z'))
        expect(recommendationReview.eligibility).toBe('ELIGIBLE_FOR_HUMAN_SAVE_REVIEW')
      }
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('withholds unsupported sizes and skips acquisition when required portfolio or dated fund evidence is absent', async () => {
    const decide = async (overrides) => {
      const configured = configuration(overrides)
      const { longTermDecisionIntelligence } = body(await createLongTermDecisionIntelligenceHandler(configured)(request()))
      return [longTermDecisionIntelligence, configured.marketDataService.getQuote]
    }
    for (const [settings, key] of [
      [{ target: null }, 'ownerFundTarget'],
      [{ holdings: [{ symbol: 'QQQ', quantity: 1 }] }, 'pricedPortfolio'],
      [{ now: '2027-06-01T19:00:00Z' }, 'fundEvidence'],
    ]) {
      const [decision, acquire] = await decide(settings)
      expect(decision).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', missingEvidence: expect.arrayContaining([expect.objectContaining({ key })]) })
      expect(acquire).not.toHaveBeenCalled()
    }
    expect((await decide({ marketQuote: quote({ instrumentIdentity: { mic: 'XNAS', currency: 'USD' } }) }))[0])
      .toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', price: null })
    expect((await decide({ marketQuote: quote({ provenance: { ...quote().provenance, observedAt: '2026-11-29T18:58:29Z' } }) }))[0])
      .toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', price: null })
    expect((await decide({ fractionals: [] }))[0]).toMatchObject({ recommendation: 'WAIT', sizing: { proposedShareQuantity: null } })
    expect((await decide({ holdings: [{ symbol: 'VTI', quantity: 1 }], target: 40 }))[0])
      .toMatchObject({ recommendation: 'HOLD', sizing: { proposedAmountUsd: null } })
    expect((await decide({ holdings: [{ symbol: 'VTI', quantity: 0.25 }], target: 45 }))[0])
      .toMatchObject({ recommendation: 'ADD', sizing: { proposedAmountUsd: 34.8, proposedShareQuantity: 0.087, afterIssuerAllocationPercent: 44.93 } })
  })

  it('expires VTI proposals when fund holdings age out while the quote is still current', async () => {
    let now = '2027-01-28T23:59:55.000Z'
    const currentQuote = quote({ provenance: { ...quote().provenance, observedAt: now } })
    const configured = { ...configuration({ now, marketQuote: currentQuote }), clock: () => now }
    const evaluate = createLongTermDecisionIntelligenceHandler(configured)
    const result = body(await evaluate(request()))
    expect(result.longTermDecisionIntelligence).toMatchObject({ recommendation: 'BUY',
      researchExpiresAt: '2027-01-28T23:59:59.999Z', price: { expiresAt: '2027-01-29T00:01:25.000Z' } })
    expect(getLongTermQuoteDeadline(result.longTermDecisionIntelligence)).toBe(Date.parse('2027-01-28T23:59:59.999Z'))
    now = '2027-01-29T00:00:00.000Z'
    const records = { saveReviewed: vi.fn() }
    const save = createLongTermRecommendationRecordsHandler({ ...configured, recommendationRepository: records })
    const response = await save({ httpMethod: 'POST', headers: { authorization: 'Bearer fixture-token', 'content-type': 'application/json',
      'x-csrf-token': issueCsrfToken({ bearerToken: 'fixture-token', user, session }).token }, body: JSON.stringify({
      organizationId: 'org-test', symbol: 'VTI', reviewConfirmed: true, expectedReviewFingerprint: result.recommendationReview.reviewFingerprint,
    }) })
    expect(response.statusCode).toBe(422)
    expect(records.saveReviewed).not.toHaveBeenCalled()
    expect(configured.marketDataService.getQuote).toHaveBeenCalledOnce()
  })

  it('pins the cost scenario for a confirmed VTI review even when observation configuration changes', async () => {
    const configured = configuration()
    const evaluation = body(await createLongTermDecisionIntelligenceHandler(configured)(request()))
    const recommendationRepository = { saveReviewed: vi.fn(async () => ({ ok: true, record: { id: 'saved-vti-fixture' } })) }
    const savedCosts = { reference: 'fixture review model', entryBasisPoints: 10, exitBasisPoints: 20 }
    const handler = createLongTermRecommendationRecordsHandler({ ...configured, recommendationRepository,
      longTermExecutionCostAssumptions: savedCosts })
    const save = { httpMethod: 'POST', headers: { authorization: 'Bearer fixture-token', 'content-type': 'application/json',
      'x-csrf-token': issueCsrfToken({ bearerToken: 'fixture-token', user, session }).token },
    body: JSON.stringify({ organizationId: 'org-test', symbol: 'VTI', reviewConfirmed: true,
      expectedReviewFingerprint: evaluation.recommendationReview.reviewFingerprint }) }
    expect((await handler({ ...save, headers: { ...save.headers, 'x-csrf-token': 'invalid' } })).statusCode).toBe(403)
    expect(recommendationRepository.saveReviewed).not.toHaveBeenCalled()
    expect((await handler(save)).statusCode).toBe(200)
    expect(configured.marketDataService.getQuote).toHaveBeenCalledTimes(2)
    expect(recommendationRepository.saveReviewed).toHaveBeenCalledWith(expect.objectContaining({
      evidence: expect.objectContaining({
        issuer: expect.objectContaining({ cik: '0000036405', mic: 'ARCX' }),
        sources: expect.objectContaining({ fund: expect.objectContaining({ contentFingerprint: expect.any(String) }) }),
        benchmark: expect.objectContaining({ status: 'NOT_APPLICABLE_SELF_COMPARISON' }),
        executionCostAssumptions: savedCosts,
        decision: expect.objectContaining({ fundAllocation: expect.objectContaining({ targetPercent: 70 }) }),
      }),
    }))
    configured.marketDataService.getQuote.mockResolvedValueOnce(quote({ price: 401 }))
    expect((await handler(save)).statusCode).toBe(409)
    expect(recommendationRepository.saveReviewed).toHaveBeenCalledOnce()
    const recordId = 'long-term-recommendation-1234567890abcdef1234567890abcdef'
    const savedEvidence = recommendationRepository.saveReviewed.mock.calls[0][0].evidence
    const later = '2026-11-30T19:00:10Z'
    const laterConfigured = configuration({ now: later, marketQuote: quote({ price: 420, provenance: { ...quote().provenance, observedAt: later } }) })
    const laterRepository = { findReviewed: vi.fn(async () => ({ id: recordId, payload: { evidence: savedEvidence } })),
      saveObservation: vi.fn(async ({ observation }) => ({ record: { payload: { observation } } })) }
    const corporateActionEvidenceReader = vi.fn(async () => ({ VTI: { symbol: 'VTI', mic: 'ARCX', currency: 'USD', complete: true,
      source: 'fixture', reference: 'fixture-confirmed-period', quoteBasis: 'UNADJUSTED_PRICE', quoteSource: 'fixture-provider',
      coveredFrom: NOW, coveredThrough: later, retrievedAt: later, events: [{ id: 'vti-cash', reference: 'fixture-distribution',
        kind: 'CASH_DISTRIBUTION', value: 1, currency: 'USD', effectiveAt: '2026-11-30T12:00:00Z', availableAt: NOW }] } }))
    const observe = createLongTermRecommendationRecordsHandler({ ...laterConfigured, recommendationRepository: laterRepository, corporateActionEvidenceReader,
      longTermExecutionCostAssumptions: { reference: 'later configuration', entryBasisPoints: 200, exitBasisPoints: 300 } })
    const result = await observe({ ...save, body: JSON.stringify({ organizationId: 'org-test', symbol: 'VTI', operation: 'observe', recordId, observationConfirmed: true }) })
    expect(result.statusCode).toBe(200)
    expect(body(result).observation).toMatchObject({ status: 'TARGET_ONLY', reason: 'self_comparison_not_applicable', benchmarkReturnPercent: null })
    expect(body(result).observation.targetReturnPercent).toBeCloseTo(5)
    expect(body(result).observation.performance.target.totalReturnPercent).toBeCloseTo(5.25)
    expect(body(result).observation.performance.costs).toEqual(savedCosts)
    expect(body(result).observation.performance.target.netScenarioPercent).toBeCloseTo(4.935064935)
    expect(laterRepository.saveObservation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      observation: expect.objectContaining({ performance: expect.objectContaining({ status: 'TARGET_ONLY', benchmark: null }) }),
    }))
    expect(laterConfigured.marketDataService.getQuote).toHaveBeenCalledOnce()
  })

  it('uses both companies in the VTI allocation denominator and saves the priced portfolio', async () => {
    const configured = configuration({ target: 30, holdings: [{ symbol: 'VTI', quantity: 0.25 },
      { symbol: 'AAPL', quantity: 1 }, { symbol: 'MSFT', quantity: 0.5 }] })
    configured.marketDataService.getQuote.mockImplementation(async (symbol) => symbol === 'VTI' ? quote()
      : quote({ symbol, price: symbol === 'AAPL' ? 100 : 200, instrumentIdentity: { mic: 'XNAS', currency: 'USD' } }))
    const result = body(await createLongTermDecisionIntelligenceHandler(configured)(request()))
    expect(result.longTermDecisionIntelligence).toMatchObject({ recommendation: 'ADD',
      fundAllocation: { targetPercent: 30, currentPercent: 20 }, portfolioPricing: { marketValueUsd: 200, positions: [{ symbol: 'AAPL' }, { symbol: 'MSFT' }] },
      sizing: { proposedAmountUsd: 50, proposedShareQuantity: 0.125, afterIssuerAllocationPercent: 30 } })
    const recommendationRepository = { saveReviewed: vi.fn(async () => ({ ok: true, record: { id: 'saved-vti-triple' } })) }
    const save = createLongTermRecommendationRecordsHandler({ ...configured, recommendationRepository })
    const response = await save({ httpMethod: 'POST', headers: { authorization: 'Bearer fixture-token', 'content-type': 'application/json',
      'x-csrf-token': issueCsrfToken({ bearerToken: 'fixture-token', user, session }).token }, body: JSON.stringify({
      organizationId: 'org-test', symbol: 'VTI', reviewConfirmed: true, expectedReviewFingerprint: result.recommendationReview.reviewFingerprint,
    }) })
    expect(response.statusCode).toBe(200)
    expect(configured.marketDataService.getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['VTI', 'AAPL', 'MSFT', 'VTI', 'AAPL', 'MSFT'])
    expect(recommendationRepository.saveReviewed.mock.calls[0][0].evidence.sources.portfolioPricing).toMatchObject({ marketValueUsd: 200 })
  })
})
