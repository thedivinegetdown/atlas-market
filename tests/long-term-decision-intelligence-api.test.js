import { describe, expect, it, vi } from 'vitest'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { createLongTermDecisionComposer } from '../lib/intelligence/longTermDecisionComposer.js'
import { getLongTermQuoteDeadline } from '../lib/intelligence/longTermQuoteDeadline.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'
import { buildStructuredInvestmentThesis } from '../lib/research/investmentThesisEngine.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'
import { createMarketDataService } from '../lib/market/marketDataService.js'
import { createLongTermDecisionIntelligenceHandler } from '../netlify/functions/long-term-decision-intelligence.js'
import { createLongTermOpportunityDiscoveryHandler } from '../netlify/functions/long-term-opportunity-discovery.js'
import { createLongTermRecommendationRecordsHandler } from '../netlify/functions/long-term-recommendation-records.js'
import { issueCsrfToken } from '../lib/security/csrfProtection.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture, appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'

const fundamentalEvidence = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
const filingDocumentEvidence = buildFilingDocumentEvidence({ identity: { ...APPLE_IDENTITY, symbol: 'AAPL' },
  filing: { accessionNumber: '0000320193-24-000123', form: '10-K', filed: '2024-11-01', reportDate: '2024-09-28', primaryDocument: 'aapl-20240928.htm' },
  documentResult: { ok: true, text: appleAnnualFilingHtmlFixture(), sourceUrl: 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm', retrievedAt: RETRIEVED_AT } })
const priceEvidence = { symbol: 'AAPL', price: 180, provenance: { dataStatus: 'LIVE', provider: 'fixture-provider', asOf: RETRIEVED_AT } }
const valuation = buildValuationAnalysis({ packet: fundamentalEvidence, assumptions: getValuationAssumptions('AAPL'), priceEvidence })
const thesis = buildStructuredInvestmentThesis({ packet: fundamentalEvidence, valuation, filingEvidence: filingDocumentEvidence })
const snapshot = normalizeOwnerPortfolioInput({ decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2025-05-10', cashUsd: 200,
  totalContributionsUsd: 200, holdings: [], fractionalPlanningSymbols: ['AAPL'] }, { now: RETRIEVED_AT }).data
const authentication = { authenticate: async () => ({ ok: true, user: { id: 'user-a', status: 'active' }, session: { id: 'session-a', userId: 'user-a', status: 'active', expiresAt: '2099-01-01T00:00:00.000Z' } }) }
const membership = { getMembership: async () => ({ organizationId: 'org-a', userId: 'user-a', role: 'viewer', status: 'active' }) }
const event = (query = {}) => ({ httpMethod: 'GET', headers: { authorization: 'Bearer token' }, queryStringParameters: { organizationId: 'org-a', symbol: 'AAPL', ...query } })
const companyQuote = ({ symbol = 'AAPL', price = 180, observedAt = RETRIEVED_AT } = {}) => ({ symbol, price,
  instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
  provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt, fallbackUsed: false } })
const options = (overrides = {}) => ({ fundamentalService: { readResearchEvidence: vi.fn(async () => ({ fundamentalEvidence, filingDocumentEvidence })) },
  marketDataService: { getQuote: vi.fn(async () => companyQuote()) },
  thesisRepository: { listVersionHistory: vi.fn(async () => [{ id: 'review-v1', created_at: RETRIEVED_AT, payload: { thesis, reviewedAt: RETRIEVED_AT } }]) },
  accountContextRepository: { getLatest: vi.fn(async () => ({ id: 'account-v1', payload: { snapshot } })) }, clock: () => RETRIEVED_AT,
  authProvider: authentication, authorizationService: { assert: () => ({ allowed: true }) }, organizationMembershipRepository: membership,
  repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() }, env: { NODE_ENV: 'test' }, ...overrides })

describe('long-term Decision Intelligence API', () => {
  it('requires authentication and accepts only server-owned symbol input', async () => {
    const configured = options()
    const handler = createLongTermDecisionIntelligenceHandler(configured)
    expect((await handler({ ...event(), headers: {} })).statusCode).toBe(401)
    expect((await handler(event({ price: '1' }))).statusCode).toBe(400)
    expect(configured.marketDataService.getQuote).not.toHaveBeenCalled()
  })

  it('composes scoped evidence and returns policy-gated WAIT without sizing', async () => {
    const configured = options()
    const response = await createLongTermDecisionIntelligenceHandler(configured)(event())
    expect(response.statusCode).toBe(200)
    const data = JSON.parse(response.body).data
    expect(data).toMatchObject({ readOnly: true, serverOwnedEvidence: true, decisionDomain: 'LONG_TERM_INVESTMENT', accountId: 'fidelity-roth-ira',
      recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER',
      recommendationReview: { eligibility: 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW', reviewFingerprint: expect.any(String), observedAt: RETRIEVED_AT },
      longTermDecisionIntelligence: { recommendation: 'WAIT', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', sizing: { status: 'WITHHELD' },
        actionPolicy: { version: 'long-term-action-policy-v6' } } })
    expect(configured.thesisRepository.listVersionHistory).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'AAPL', scope: expect.objectContaining({ organizationId: 'org-a', userId: 'user-a', accountId: 'fidelity-roth-ira' }) }))
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledWith({ scope: expect.objectContaining({ decisionDomain: 'LONG_TERM_INVESTMENT', accountId: 'fidelity-roth-ira' }) })
  })

  it('withholds sizing when a previously fresh SEC packet expires before evaluation', async () => {
    const through = fundamentalEvidence.freshness.freshThrough
    const now = new Date(Date.parse(through) + 1).toISOString()
    const configured = options({ clock: () => now,
      marketDataService: { getQuote: vi.fn(async () => companyQuote({ observedAt: now, price: valuation.intrinsicValueRange.base * 0.7 })) },
      accountContextRepository: { getLatest: async () => ({ id: 'account-current', payload: { snapshot: { ...snapshot, asOfDate: now.slice(0, 10) } } }) },
    })
    const result = JSON.parse((await createLongTermDecisionIntelligenceHandler(configured)(event())).body).data
    expect(result.longTermDecisionIntelligence).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', researchExpiresAt: through,
      missingEvidence: [{ key: 'fundamentalEvidence' }], price: { asOf: now },
      sizing: { proposedAmountUsd: null, proposedShareQuantity: null } })
    expect(result.recommendationReview.eligibility).toBe('INELIGIBLE')
  })

  it('reports exact blockers when matching reviewed thesis and account context are absent', async () => {
    const configured = options({ thesisRepository: { listVersionHistory: vi.fn(async () => []) }, accountContextRepository: { getLatest: vi.fn(async () => null) } })
    const response = await createLongTermDecisionIntelligenceHandler(configured)(event())
    const decision = JSON.parse(response.body).data.longTermDecisionIntelligence
    expect(decision.recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(decision.missingEvidence.map((item) => item.key)).toEqual(['reviewedThesis', 'ownerAccountContext'])
  })

  it('applies the fixed policy to an eligible discounted fixture without accepting client thresholds', async () => {
    const eligiblePrice = valuation.intrinsicValueRange.base * 0.7
    const configured = options({ marketDataService: { getQuote: vi.fn(async () => companyQuote({ price: eligiblePrice })) } })
    const response = await createLongTermDecisionIntelligenceHandler(configured)(event())
    const decision = JSON.parse(response.body).data.longTermDecisionIntelligence
    expect(decision).toMatchObject({ recommendation: 'BUY', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', marginOfSafetyPercent: 30,
      price: { mic: 'XNAS', currency: 'USD', expiresAt: '2025-05-10T12:01:30.000Z' }, researchContext: { facts: expect.arrayContaining([
        expect.objectContaining({ label: 'Latest annual free cash flow', evidence: expect.objectContaining({ form: '10-K', sourceUrl: expect.stringContaining('sec.gov') }) }),
      ]), risks: expect.any(Array), invalidationCriteria: expect.any(Array), gaps: expect.arrayContaining(['Competitive position and counterarguments']) },
      sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: expect.any(Number), proposedShareQuantity: expect.any(Number),
        classification: 'OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN' }, nextAction: 'HUMAN_REVIEW_REQUIRED',
      actionPolicy: { version: 'long-term-action-policy-v6' }, boundaries: { recommendationAuthority: false, liveBrokerExecution: 'NEVER' } })
    expect(decision.sizing.proposedAmountUsd).toBeLessThanOrEqual(50)
    expect(decision.sizing.proposedShareQuantity).toBe(Number(decision.sizing.proposedShareQuantity.toFixed(3)))
  })

  it('accepts binding from the real quote adapter and rejects currency and listing mismatches', async () => {
    const quote = { symbol: 'AAPL', exchange: 'NASDAQ', mic_code: 'XNGS', currency: 'USD',
      close: String(valuation.intrinsicValueRange.base * 0.7), is_market_open: true, last_quote_at: Date.parse(RETRIEVED_AT) / 1000 }
    const fetch = vi.fn()
      .mockImplementationOnce(async () => Response.json(quote))
      .mockImplementationOnce(async () => Response.json({ ...quote, currency: 'CAD' }))
      .mockImplementationOnce(async () => Response.json({ ...quote, mic_code: 'XNYS' }))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(RETRIEVED_AT))
    vi.stubGlobal('fetch', fetch)
    try {
      const marketDataService = createMarketDataService({ twelveDataApiKey: 'fixture', finnhubApiKey: '', logger: { info: vi.fn(), warn: vi.fn() } })
      const handler = createLongTermDecisionIntelligenceHandler(options({ marketDataService }))
      const decision = async () => JSON.parse((await handler(event())).body).data.longTermDecisionIntelligence
      expect(await decision()).toMatchObject({ recommendation: 'BUY', price: { currency: 'USD', mic: 'XNGS', source: 'twelvedata' } })
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await decision()).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', price: null,
          missingEvidence: [expect.objectContaining({ key: 'currentPrice', reason: 'The provider quote could not be matched to the verified listing.' })],
          sizing: { proposedAmountUsd: null, proposedShareQuantity: null } })
      }
      expect(fetch).toHaveBeenCalledTimes(3)
      const url = new URL(fetch.mock.calls[0][0])
      expect([url.searchParams.get('exchange'), url.searchParams.get('mic_code')]).toEqual(['NASDAQ', 'XNGS'])
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it.each([
    { case: 'rate-limited', httpStatus: 429, reason: 'The quote provider rate-limited the request.' },
    { case: 'access-denied', httpStatus: 403, reason: 'The quote provider denied access to this request.' },
    { case: 'access-denied in the response body', httpStatus: 200, providerCode: 403, reason: 'The quote provider denied access to this request.' },
    { case: 'stale', quoteFields: { last_quote_at: Date.parse(RETRIEVED_AT) / 1000 - 180 }, reason: 'The quote is too old to support a recommendation.' },
    { case: 'missing source time', quoteFields: { last_quote_at: undefined }, reason: 'The quote lacks a valid source observation timestamp.' },
    { case: 'future source time', quoteFields: { last_quote_at: Date.parse(RETRIEVED_AT) / 1000 + 180 }, reason: 'The quote observation time could not be verified as current.' },
  ])('shows a safe $case quote blocker in Research and discovery without account data', async ({ httpStatus, providerCode, quoteFields, reason }) => {
    const providerMessage = 'fixture-raw-provider-detail'
    const quote = { symbol: 'AAPL', exchange: 'NASDAQ', mic_code: 'XNAS', currency: 'USD',
      close: '155', is_market_open: true, timestamp: Date.parse(RETRIEVED_AT) / 1000,
      last_quote_at: Date.parse(RETRIEVED_AT) / 1000, ...quoteFields }
    const fetch = vi.fn(async () => httpStatus
      ? Response.json({ status: 'error', code: providerCode ?? httpStatus, message: providerMessage }, { status: httpStatus })
      : Response.json(quote))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(RETRIEVED_AT))
    vi.stubGlobal('fetch', fetch)
    try {
      const configured = options({ marketDataService: createMarketDataService({ twelveDataApiKey: 'fixture',
        finnhubApiKey: '', logger: { info: vi.fn(), warn: vi.fn() } }),
      accountContextRepository: { getLatest: async () => null } })
      const decisionResponse = await createLongTermDecisionIntelligenceHandler(configured)(event())
      expect(decisionResponse.statusCode).toBe(200)
      expect(decisionResponse.body).not.toContain(providerMessage)
      expect(JSON.parse(decisionResponse.body).data).toMatchObject({ recommendationReview: { eligibility: 'INELIGIBLE' },
        longTermDecisionIntelligence: { recommendation: 'INSUFFICIENT_EVIDENCE', price: null,
          missingEvidence: expect.arrayContaining([{ key: 'currentPrice', reason }, expect.objectContaining({ key: 'ownerAccountContext' })]),
          sizing: { proposedAmountUsd: null, proposedShareQuantity: null }, boundaries: { liveBrokerExecution: 'NEVER' } } })
      const discoveryResponse = await createLongTermOpportunityDiscoveryHandler(configured)({
        ...event(), queryStringParameters: { organizationId: 'org-a', symbols: 'AAPL' },
      })
      expect(discoveryResponse.statusCode).toBe(200)
      expect(discoveryResponse.body).not.toContain(providerMessage)
      expect(JSON.parse(discoveryResponse.body).data.longTermOpportunityDiscovery).toMatchObject({ qualified: [],
        blocked: [{ symbol: 'AAPL', rankingScore: null, proposedPlan: null,
          blockers: expect.arrayContaining([{ stage: 'dataFreshness', reason }]) }] })
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it.each([
    { instrumentIdentity: null },
    { provenance: { ...companyQuote().provenance, fallbackUsed: true } },
  ])('withholds manual proposals for a live-labeled quote with %j', async (override) => {
    const configured = options()
    configured.marketDataService.getQuote.mockResolvedValue({ ...companyQuote({ price: valuation.intrinsicValueRange.base * 0.7 }), ...override })
    const response = await createLongTermDecisionIntelligenceHandler(configured)(event())
    expect(JSON.parse(response.body).data).toMatchObject({ recommendationReview: { eligibility: 'INELIGIBLE' },
      longTermDecisionIntelligence: { recommendation: 'INSUFFICIENT_EVIDENCE', price: null,
        missingEvidence: [expect.objectContaining({ key: 'currentPrice' })], sizing: { proposedAmountUsd: null, proposedShareQuantity: null } } })
  })

  it('confirms an eligible plan across both endpoints with fresh SEC retrieval times and a session-bound CSRF token', async () => {
    let now = RETRIEVED_AT
    const configured = options({ clock: () => now, organizationMembershipRepository: { getMembership: async () => ({
      organizationId: 'org-a', userId: 'user-a', role: 'owner', status: 'active',
    }) }, fundamentalService: { readResearchEvidence: async () => ({
      fundamentalEvidence: buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: now }),
      filingDocumentEvidence: buildFilingDocumentEvidence({ identity: { ...APPLE_IDENTITY, symbol: 'AAPL' },
        filing: filingDocumentEvidence.filing, documentResult: { ok: true, text: appleAnnualFilingHtmlFixture(),
          sourceUrl: filingDocumentEvidence.filing.sourceUrl, retrievedAt: now } }),
    }) } })
    const evaluation = await createLongTermDecisionIntelligenceHandler(configured)(event())
    const { reviewFingerprint } = JSON.parse(evaluation.body).data.recommendationReview
    const recommendationRepository = { saveReviewed: vi.fn(async () => ({ ok: true, record: { id: 'saved-review' } })) }
    const save = createLongTermRecommendationRecordsHandler({ ...configured, recommendationRepository })
    const { user, session } = await authentication.authenticate()
    const csrf = issueCsrfToken({ bearerToken: 'token', user, session }).token
    const request = { httpMethod: 'POST', headers: { authorization: 'Bearer token', 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true, expectedReviewFingerprint: reviewFingerprint }) }
    now = new Date(Date.parse(RETRIEVED_AT) + 10_000).toISOString()
    expect((await save({ ...request, headers: { ...request.headers, 'x-csrf-token': 'invalid' } })).statusCode).toBe(403)
    expect(recommendationRepository.saveReviewed).not.toHaveBeenCalled()
    expect((await save(request)).statusCode).toBe(200)
    expect(recommendationRepository.saveReviewed).toHaveBeenCalledWith(expect.objectContaining({ expectedReviewFingerprint: reviewFingerprint,
      scope: expect.objectContaining({ userId: 'user-a', organizationId: 'org-a', accountId: 'fidelity-roth-ira' }) }))
    configured.marketDataService.getQuote.mockResolvedValueOnce(companyQuote({ price: 181, observedAt: now }))
    expect((await save(request)).statusCode).toBe(409)
    configured.marketDataService.getQuote.mockResolvedValueOnce({ ...companyQuote({ observedAt: now }), instrumentIdentity: { mic: 'XNYS', currency: 'USD' } })
    expect((await save(request)).statusCode).toBe(422)
    expect(recommendationRepository.saveReviewed).toHaveBeenCalledTimes(1)
  })

  it('never substitutes quote receipt time for a missing source observation', async () => {
    const configured = options({ marketDataService: { getQuote: async () => ({ ...companyQuote({ price: 150, observedAt: null }), updatedAt: RETRIEVED_AT }) } })
    const response = await createLongTermDecisionIntelligenceHandler(configured)(event())
    expect(JSON.parse(response.body).data.longTermDecisionIntelligence).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', price: null })
  })

  it('prices one scoped VTI holding and binds its quote into Human Save Review without another benchmark request', async () => {
    const provenance = { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt: RETRIEVED_AT, fallbackUsed: false }
    const quote = { symbol: 'VTI', price: 200, instrumentIdentity: { mic: 'ARCX', currency: 'USD' }, provenance }
    const getQuote = vi.fn(async (symbol) => symbol === 'VTI' ? quote : companyQuote({ symbol, price: valuation.intrinsicValueRange.base * 0.7 }))
    const configured = options({ marketDataService: { getQuote }, organizationMembershipRepository: { getMembership: async () => ({
      organizationId: 'org-a', userId: 'user-a', role: 'owner', status: 'active',
    }) }, accountContextRepository: { getLatest: vi.fn(async () => ({ id: 'account-vti', payload: {
      snapshot: { ...snapshot, holdings: [{ symbol: 'VTI', quantity: 0.5 }] },
    } })) } })
    const handler = createLongTermDecisionIntelligenceHandler(configured)
    expect((await handler({ ...event(), headers: {} })).statusCode).toBe(401)
    expect((await handler(event({ organizationId: 'org-b' }))).statusCode).toBe(403)
    expect((await handler({ ...event(), httpMethod: 'POST', body: '{}' })).statusCode).toBe(405)
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(getQuote).not.toHaveBeenCalled()
    const evaluation = JSON.parse((await handler(event())).body).data
    expect(evaluation).toMatchObject({ readOnly: true, longTermDecisionIntelligence: { recommendation: 'BUY',
      portfolioPricing: { marketValueUsd: 100, allocationBasis: 'DIRECT_ISSUER_ALLOCATION', fundLookthroughIncluded: false,
        mark: { symbol: 'VTI', asOf: RETRIEVED_AT, mic: 'ARCX', currency: 'USD', value: 200 } },
      sizing: { proposedAmountUsd: expect.any(Number), proposedShareQuantity: expect.any(Number) } } })
    expect(evaluation.longTermDecisionIntelligence.sizing.proposedAmountUsd).toBeLessThanOrEqual(50)
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'VTI'])
    expect(getQuote.mock.calls[1][1]).toMatchObject({ providerIdentity: { compatibleMics: ['ARCX'] } })
    const recommendationRepository = { saveReviewed: vi.fn(async () => ({ ok: true, record: { id: 'saved-vti-review' } })) }
    const save = createLongTermRecommendationRecordsHandler({ ...configured, recommendationRepository })
    const { user, session } = await authentication.authenticate()
    const request = { httpMethod: 'POST', headers: { authorization: 'Bearer token', 'content-type': 'application/json',
      'x-csrf-token': issueCsrfToken({ bearerToken: 'token', user, session }).token },
    body: JSON.stringify({ organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true,
      expectedReviewFingerprint: evaluation.recommendationReview.reviewFingerprint }) }
    expect((await save(request)).statusCode).toBe(200)
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'VTI', 'AAPL', 'VTI'])
    const { evidence, scope } = recommendationRepository.saveReviewed.mock.calls[0][0]
    expect(evidence.sources.portfolioPricing.mark).toEqual(evidence.benchmark.mark)
    expect(scope).toMatchObject({ userId: 'user-a', organizationId: 'org-a', accountId: 'fidelity-roth-ira' })
    quote.price = 201
    expect((await save(request)).statusCode).toBe(409)
    expect(recommendationRepository.saveReviewed).toHaveBeenCalledTimes(1)
  })

  it('keeps sizing withheld when a required quote is unbound, or the account holds an unsupported symbol', async () => {
    const getQuote = vi.fn(async (symbol) => symbol === 'VTI' ? { ...companyQuote({ symbol }), instrumentIdentity: null }
      : companyQuote({ symbol, price: valuation.intrinsicValueRange.base * 0.7 }))
    const holdings = [{ symbol: 'VTI', quantity: 1 }]
    const configured = options({ marketDataService: { getQuote }, accountContextRepository: { getLatest: async () => ({
      payload: { snapshot: { ...snapshot, holdings } },
    }) } })
    const handler = createLongTermDecisionIntelligenceHandler(configured)
    const decision = async () => JSON.parse((await handler(event())).body).data.longTermDecisionIntelligence
    expect(await decision()).toMatchObject({ recommendation: 'WAIT', portfolioPricing: null, sizing: { proposedAmountUsd: null, proposedShareQuantity: null } })
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'VTI'])
    holdings.push({ symbol: 'QQQ', quantity: 1 })
    getQuote.mockClear()
    expect(await decision()).toMatchObject({ recommendation: 'WAIT', portfolioPricing: null })
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL'])
  })

  it('sizes and saves a holding against both companion marks and rejects a changed or expired companion', async () => {
    const initialTime = Date.parse(RETRIEVED_AT)
    const msftTime = new Date(initialTime - 50_000).toISOString()
    let now = RETRIEVED_AT
    let msftPrice = 200
    const getQuote = vi.fn(async (symbol) => symbol === 'MSFT' ? companyQuote({ symbol, price: msftPrice, observedAt: msftTime })
      : symbol === 'VTI' ? { ...companyQuote({ symbol, price: 200 }), instrumentIdentity: { mic: 'ARCX', currency: 'USD' } }
        : companyQuote({ symbol, price: valuation.intrinsicValueRange.base * 0.7 }))
    const configured = options({ clock: () => now, marketDataService: { getQuote },
      organizationMembershipRepository: { getMembership: async () => ({ organizationId: 'org-a', userId: 'user-a', role: 'owner', status: 'active' }) },
      accountContextRepository: { getLatest: async () => ({ id: 'roth-triple', payload: {
        snapshot: { ...snapshot, holdings: [{ symbol: 'VTI', quantity: 0.5 }, { symbol: 'MSFT', quantity: 0.2 }, { symbol: 'AAPL', quantity: 0.02 }] },
      } }) } })
    const handler = createLongTermDecisionIntelligenceHandler(configured)
    const evaluation = JSON.parse((await handler(event())).body).data
    expect(evaluation.longTermDecisionIntelligence).toMatchObject({ recommendation: 'ADD', portfolioPricing: { marketValueUsd: 140, positions: [
      { symbol: 'MSFT', marketValueUsd: 40, mark: { symbol: 'MSFT', asOf: msftTime } },
      { symbol: 'VTI', marketValueUsd: 100, mark: { symbol: 'VTI' } },
    ] }, sizing: { proposedAmountUsd: expect.any(Number), proposedShareQuantity: expect.any(Number) } })
    expect(getLongTermQuoteDeadline(evaluation.longTermDecisionIntelligence)).toBe(initialTime + 40_000)
    const recommendationRepository = { saveReviewed: vi.fn(async () => ({ ok: true, record: { id: 'saved-triple' } })) }
    const save = createLongTermRecommendationRecordsHandler({ ...configured, recommendationRepository })
    const { user, session } = await authentication.authenticate()
    const request = { httpMethod: 'POST', headers: { authorization: 'Bearer token', 'content-type': 'application/json',
      'x-csrf-token': issueCsrfToken({ bearerToken: 'token', user, session }).token }, body: JSON.stringify({
      organizationId: 'org-a', symbol: 'AAPL', reviewConfirmed: true, expectedReviewFingerprint: evaluation.recommendationReview.reviewFingerprint,
    }) }
    expect((await save(request)).statusCode).toBe(200)
    const { evidence } = recommendationRepository.saveReviewed.mock.calls[0][0]
    expect(evidence.sources.portfolioPricing.positions.map(({ symbol }) => symbol)).toEqual(['MSFT', 'VTI'])
    expect(evidence.benchmark.mark).toEqual(evidence.sources.portfolioPricing.positions[1].mark)
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'MSFT', 'VTI', 'AAPL', 'MSFT', 'VTI'])
    msftPrice = 201
    expect((await save(request)).statusCode).toBe(409)
    msftPrice = 200
    now = new Date(initialTime + 40_001).toISOString()
    expect((await save(request)).statusCode).toBe(409)
    expect(recommendationRepository.saveReviewed).toHaveBeenCalledOnce()
  })

  it('sizes against an already verified VTI portfolio mark without another quote request', async () => {
    const getQuote = vi.fn(async (symbol) => companyQuote({ symbol, price: valuation.intrinsicValueRange.base * 0.7 }))
    const configured = options({ marketDataService: { getQuote } })
    const compose = createLongTermDecisionComposer(configured)
    const input = { symbol: 'AAPL', scope: { organizationId: 'org-a', userId: 'user-a', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' },
      accountRecord: { id: 'account-vti', payload: { snapshot: { ...snapshot, holdings: [{ symbol: 'VTI', quantity: 0.5 }] } } },
      portfolioMark: { symbol: 'VTI', value: 200, asOf: RETRIEVED_AT, source: 'fixture-provider', mic: 'ARCX', currency: 'USD', dataStatus: 'LIVE' } }
    expect((await compose(input)).intelligence).toMatchObject({
      recommendation: 'BUY', portfolioPricing: { marketValueUsd: 100, fundLookthroughIncluded: false },
    })
    expect(getQuote).toHaveBeenCalledExactlyOnceWith('AAPL', { providerIdentity: { exchange: 'NASDAQ', compatibleMics: ['XNGS', 'XNAS'] }, strictResearchQuote: true })
    expect((await compose({ ...input, portfolioMark: { ...input.portfolioMark, mic: 'XNAS' } })).intelligence)
      .toMatchObject({ recommendation: 'WAIT', portfolioPricing: null, sizing: { status: 'WITHHELD' } })
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'AAPL'])
  })

  it('prices the reported VTI position for a Dashboard company proposal when the separate fund plan cannot run', async () => {
    const getQuote = vi.fn(async (symbol) => symbol === 'VTI' ? { ...companyQuote({ symbol, price: 200 }),
      instrumentIdentity: { mic: 'ARCX', currency: 'USD' } }
      : { ...companyQuote({ symbol, price: valuation.intrinsicValueRange.base * 0.7 }), volume: 1_000_000 })
    const configured = options({ marketDataService: { getQuote }, accountContextRepository: { getLatest: vi.fn(async () => ({
      id: 'account-vti', payload: { snapshot: { ...snapshot, holdings: [{ symbol: 'VTI', quantity: 0.5 }] } },
    })) } })
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    const request = { ...event(), queryStringParameters: { organizationId: 'org-a', symbols: 'VTI,AAPL' } }
    expect((await handler({ ...request, queryStringParameters: { ...request.queryStringParameters, organizationId: 'org-b' } })).statusCode).toBe(403)
    expect((await handler({ ...request, queryStringParameters: { ...request.queryStringParameters, cashUsd: '200' } })).statusCode).toBe(400)
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(getQuote).not.toHaveBeenCalled()
    const response = await handler(request)
    expect(response.statusCode).toBe(200)
    const { longTermOpportunityDiscovery: discovery } = JSON.parse(response.body).data
    expect(discovery.fundAllocationOpportunity).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE',
      missingEvidence: expect.arrayContaining([expect.objectContaining({ key: 'ownerFundTarget' })]) })
    expect(discovery.qualified).toMatchObject([{ symbol: 'AAPL', recommendation: 'BUY',
      proposedPlan: { proposedAmountUsd: expect.any(Number), proposedShareQuantity: expect.any(Number), limitPriceUsd: expect.any(Number) } }])
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'VTI'])
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledOnce()
  })

  it('compares eligible AAPL and VTI plans against the same cash and the earliest required quote deadline', async () => {
    let now = '2026-12-04T22:00:00.000Z'
    const vtiTime = '2026-12-04T21:59:15.000Z'
    const appleTime = '2026-12-04T21:59:50.000Z'
    const getQuote = vi.fn(async (symbol) => symbol === 'VTI'
      ? { ...companyQuote({ symbol, price: 200, observedAt: vtiTime }), instrumentIdentity: { mic: 'ARCX', currency: 'USD' } }
      : { ...companyQuote({ price: valuation.intrinsicValueRange.base * 0.7, observedAt: appleTime }), volume: 1_000_000 })
    const configured = options({ clock: () => now, marketDataService: { getQuote }, fundamentalService: {
      readResearchEvidence: async () => ({ fundamentalEvidence: { ...fundamentalEvidence,
        freshness: { ...fundamentalEvidence.freshness, freshThrough: '2026-12-05T23:59:59Z' } }, filingDocumentEvidence }),
    }, accountContextRepository: { getLatest: vi.fn(async () => ({ id: 'synthetic-account-vti', payload: { snapshot: {
      ...snapshot, asOfDate: '2026-12-04', cashUsd: 200, holdings: [{ symbol: 'VTI', quantity: 0.5 }],
      vtiTargetAllocationPercent: 70, fractionalPlanningSymbols: ['AAPL', 'VTI'],
    } } })) } })
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    const request = { ...event(), queryStringParameters: { organizationId: 'org-a', symbols: 'VTI,AAPL' } }
    const response = await handler(request)
    expect(response.statusCode).toBe(200)
    const { longTermOpportunityDiscovery: discovery } = JSON.parse(response.body).data
    const { capitalAlternatives } = discovery
    expect(capitalAlternatives).toMatchObject({ availableCashUsd: 200, asOfDate: '2026-12-04', expiresAt: '2026-12-04T22:00:45.000Z',
      alternatives: [{ symbol: 'AAPL', recommendation: 'BUY', proposedAmountUsd: discovery.qualified[0].proposedPlan.proposedAmountUsd },
        { symbol: 'VTI', recommendation: 'ADD', proposedAmountUsd: 50, proposedShareQuantity: 0.25, limitPriceUsd: 200, cashRemainingUsd: 150 }] })
    expect(capitalAlternatives.alternatives[0].cashRemainingUsd).toBeCloseTo(200 - capitalAlternatives.alternatives[0].proposedAmountUsd)
    expect(discovery.weeklyContribution).toMatchObject({ selection: { symbol: 'VTI', expiresAt: '2026-12-04T22:00:45.000Z',
      proposedAmountUsd: 50, beforePercent: 33.33, afterPercent: 50 }, alternatives: [{ symbol: 'AAPL' }] })
    expect(getQuote.mock.calls.map(([symbol]) => symbol)).toEqual(['VTI', 'AAPL'])
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledOnce()

    now = '2026-12-04T22:00:45.001Z'
    const later = JSON.parse((await handler(request)).body).data.longTermOpportunityDiscovery
    expect(later.capitalAlternatives).toBeNull()
    expect(later.weeklyContribution).toMatchObject({ selection: null, alternatives: [] })
  })
})
