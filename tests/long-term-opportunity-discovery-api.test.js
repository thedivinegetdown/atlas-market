import { describe, expect, it, vi } from 'vitest'
import { createLongTermOpportunityDiscoveryHandler } from '../netlify/functions/long-term-opportunity-discovery.js'
import { evaluateLongTermActionPolicy } from '../lib/intelligence/longTermActionPolicy.js'
import { validatePortfolioMark } from '../lib/intelligence/longTermDecisionIntelligence.js'
import { buildLongTermPortfolioPricing } from '../lib/intelligence/longTermPortfolioPricing.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { microsoftEarningsPacket } from './fixtures/secMicrosoftEarningsFixture.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { COMPARISON_FIXTURE_NOW, sourceWithCompensation } from './fixtures/comparativeResearchFixtures.js'

const authentication = { authenticate: async () => ({ ok: true, user: { id: 'user-a', status: 'active' },
  session: { id: 'session-a', userId: 'user-a', status: 'active', expiresAt: '2099-01-01T00:00:00.000Z' } }) }
const membership = { getMembership: async () => ({ organizationId: 'org-a', userId: 'user-a', role: 'viewer', status: 'active' }) }
const event = (query = {}) => ({ httpMethod: 'GET', headers: { authorization: 'Bearer token' },
  queryStringParameters: { organizationId: 'org-a', symbols: 'AAPL', ...query } })

function composed(symbol, recommendation = 'BUY') {
  const reviewFingerprint = `${symbol}-review-v1`
  const price = { value: 140, source: 'fixture-provider', asOf: '2026-11-29T12:00:00Z', expiresAt: '2026-11-29T12:01:30Z',
    mic: 'XNAS', currency: 'USD', dataStatus: 'LIVE' }
  const fundamentalEvidence = symbol === 'AAPL' ? buildFundamentalEvidencePacket({ symbol, identity: APPLE_IDENTITY,
    acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT }) : microsoftEarningsPacket({ complete: true })
  return { fundamentalEvidence,
  filingDocumentEvidence: { status: 'AVAILABLE', issuer: { symbol }, boundaries: { untrustedExternalContent: true } },
  valuation: { status: 'AVAILABLE', symbol, assumptionProfileVersion: getValuationAssumptions(symbol)?.version, intrinsicValueRange: { base: 200 } },
  priceEvidence: { symbol, price: price.value, instrumentIdentity: { mic: price.mic, currency: price.currency },
    provenance: { provider: price.source, dataStatus: 'LIVE', asOf: price.asOf, fallbackUsed: false } },
  quote: { symbol, price: 140, volume: 1_000_000, provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt: '2026-11-29T12:00:00Z' } },
  thesis: { symbol, reviewFingerprint }, thesisReview: { status: 'REVIEWED', reviewFingerprint, reviewedAt: '2026-11-29T12:00:00Z' },
  accountContext: { decisionDomain: 'LONG_TERM_INVESTMENT', accountId: 'fidelity-roth-ira', holdings: [] },
  intelligence: { symbol, recommendation, recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', price } }
}

function options(overrides = {}) {
  const decisionComposer = vi.fn(async ({ symbol }) => composed(symbol, symbol === 'AAPL' ? 'BUY' : 'WAIT'))
  const accountContextRepository = { getLatest: vi.fn(async () => ({ id: 'account-v1', payload: { snapshot: composed('AAPL').accountContext } })) }
  return { decisionComposer, accountContextRepository, clock: () => '2026-11-29T12:00:00Z', authProvider: authentication,
    authorizationService: { assert: () => ({ allowed: true }) }, organizationMembershipRepository: membership,
    repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() }, env: { NODE_ENV: 'test' }, ...overrides }
}

describe('long-term opportunity discovery API', () => {
  it('returns comparative financial evidence only through authenticated tenant-scoped screening', async () => {
    const readIssuer = vi.fn(async () => sourceWithCompensation('AAPL'))
    const fundamentalService = createFundamentalEvidenceService({ secClient: { readIssuer }, clock: () => COMPARISON_FIXTURE_NOW })
    const configured = options({ fundamentalService, clock: () => COMPARISON_FIXTURE_NOW })
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    const request = { ...event(), queryStringParameters: { organizationId: 'org-a', mode: 'screen', universe: 'top100', offset: '0', limit: '1' } }
    expect((await handler({ ...request, headers: {} })).statusCode).toBe(401)
    expect((await handler({ ...request, queryStringParameters: { ...request.queryStringParameters, organizationId: 'other-org' } })).statusCode).toBe(403)
    expect(readIssuer).not.toHaveBeenCalled()
    const response = await handler(request)
    expect(response.statusCode).toBe(200)
    const result = JSON.parse(response.body).data.investmentResearchScreen
    expect(result.boundaries).toMatchObject({ researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' })
    expect(result.candidates[0].comparisonEvidence.fiscalYears[0].facts.stockBasedCompensation.value).toBe(10000)
    expect(result.candidates[0]).not.toHaveProperty('recommendation')
    expect(result.candidates[0]).not.toHaveProperty('sizing')
    expect(readIssuer).toHaveBeenCalledOnce()
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(configured.decisionComposer).not.toHaveBeenCalled()
  })
  it('authorizes the broad universe before any SEC acquisition and keeps recommendations separate', async () => {
    const readScreeningPacket = vi.fn(async () => ({ profile: 'UNCLASSIFIED', issues: ['sec_evidence_unavailable'] }))
    const configured = options({ fundamentalService: { readScreeningPacket }, clock: () => '2026-12-20T12:00:00Z' })
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    const screen = { ...event(), queryStringParameters: { organizationId: 'org-a', mode: 'screen', universe: 'top100', offset: '99' } }
    expect((await handler({ ...screen, headers: {} })).statusCode).toBe(401)
    expect((await handler({ ...screen, queryStringParameters: { ...screen.queryStringParameters, organizationId: 'org-b' } })).statusCode).toBe(403)
    expect((await handler({ ...screen, httpMethod: 'POST' })).statusCode).toBe(405)
    expect((await handler({ ...screen, queryStringParameters: { ...screen.queryStringParameters, universe: 'arbitrary' } })).statusCode).toBe(400)
    expect((await handler({ ...screen, queryStringParameters: { ...screen.queryStringParameters, limit: '3' } })).statusCode).toBe(400)
    expect((await handler({ ...screen, queryStringParameters: { ...screen.queryStringParameters, universe: 'registered', offset: '0', limit: '3' } })).statusCode).toBe(400)
    expect(readScreeningPacket).not.toHaveBeenCalled()
    expect((await handler(event({ symbols: 'GOOGL' }))).statusCode).toBe(400)
    const response = await handler(screen)
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data.investmentResearchScreen).toMatchObject({ universe: 'top100', nextOffset: null,
      candidates: [expect.objectContaining({ symbol: 'SCCO', score: null })], boundaries: { recommendationAuthority: false, governedTradingAuthority: false } })
    expect(readScreeningPacket).toHaveBeenCalledExactlyOnceWith('SCCO')
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(configured.decisionComposer).not.toHaveBeenCalled()
  })

  it('can refresh a single expired broad candidate without acquiring its still-valid neighbor on a cold instance', async () => {
    const readScreeningPacket = vi.fn(async () => ({ profile: 'UNCLASSIFIED', issues: ['sec_evidence_unavailable'] }))
    const configured = options({ fundamentalService: { readScreeningPacket }, clock: () => '2026-12-20T12:00:00Z' })
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    const response = await handler({ ...event(), queryStringParameters: { organizationId: 'org-a', mode: 'screen', universe: 'top100', offset: '0', limit: '1' } })
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data.investmentResearchScreen).toMatchObject({ nextOffset: 1,
      candidates: [expect.objectContaining({ symbol: 'AAPL' })], providerBudget: { issuerAcquisitions: 1, maxSecRequests: 2, quoteRequests: 0 } })
    expect(readScreeningPacket).toHaveBeenCalledExactlyOnceWith('AAPL')
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
  })
  it('bounds supplemental screening to a single registered security without portfolio or quote access', async () => {
    const read = vi.fn(async () => ({ status: 'UNAVAILABLE' }))
    const configured = options({ fundamentalService: { read }, clock: () => '2026-12-20T12:00:00Z' })
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    const request = { ...event(), queryStringParameters: { organizationId: 'org-a', mode: 'screen', universe: 'registered', offset: '3', limit: '1' } }
    expect((await handler({ ...request, headers: {} })).statusCode).toBe(401)
    expect((await handler({ ...request, queryStringParameters: { ...request.queryStringParameters, organizationId: 'org-b' } })).statusCode).toBe(403)
    const response = await handler(request)
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data.investmentResearchScreen).toMatchObject({ universe: 'registered', offset: 3, nextOffset: 4,
      candidates: [{ symbol: 'SOUN', stage: 'SCREENED' }], providerBudget: { issuerAcquisitions: 1, maxSecRequests: 2, quoteRequests: 0 } })
    expect(read).toHaveBeenCalledExactlyOnceWith('SOUN')
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(configured.decisionComposer).not.toHaveBeenCalled()
  })
  it('protects research screening with the same authentication, tenant and GET-only boundary', async () => {
    const read = vi.fn(async () => ({ status: 'UNAVAILABLE' }))
    const configured = options({ fundamentalService: { read } })
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    const screen = (extra = {}) => ({ ...event(), queryStringParameters: { organizationId: 'org-a', mode: 'screen', ...extra } })
    expect((await handler({ ...screen(), headers: {} })).statusCode).toBe(401)
    expect((await handler(screen({ organizationId: 'org-b' }))).statusCode).toBe(403)
    expect((await handler({ ...screen(), httpMethod: 'POST' })).statusCode).toBe(405)
    expect((await handler(screen({ offset: '99' }))).statusCode).toBe(400)
    expect((await handler(screen({ symbols: 'SPCX' }))).statusCode).toBe(400)
    expect((await handler(screen({ minScore: '0' }))).statusCode).toBe(400)
    expect(read).not.toHaveBeenCalled()
    const response = await handler(screen())
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data.investmentResearchScreen).toMatchObject({ nextOffset: 2,
      boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false } })
    expect(read.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'MSFT'])
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(configured.decisionComposer).not.toHaveBeenCalled()
  })

  it('requires authentication and rejects browser-supplied decision parameters before composition', async () => {
    const configured = options()
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    expect((await handler({ ...event(), headers: {} })).statusCode).toBe(401)
    expect((await handler(event({ score: '100' }))).statusCode).toBe(400)
    expect(configured.decisionComposer).not.toHaveBeenCalled()
  })

  it('enforces tenant membership and a GET-only read boundary before repository access', async () => {
    const configured = options()
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    const wrongTenant = await handler(event({ organizationId: 'org-b' }))
    const mutation = await handler({ ...event(), httpMethod: 'POST', body: '{}' })
    expect(wrongTenant.statusCode).toBe(403)
    expect(mutation.statusCode).toBe(405)
    expect(configured.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(configured.decisionComposer).not.toHaveBeenCalled()
  })

  it('composes a verified bounded universe sequentially and returns read-only rankings', async () => {
    const configured = options()
    const response = await createLongTermOpportunityDiscoveryHandler(configured)(event({ symbols: 'AAPL,MSFT' }))
    expect(response.statusCode).toBe(200)
    const data = JSON.parse(response.body).data
    expect(data).toMatchObject({ requestedSymbols: ['AAPL', 'MSFT'], readOnly: true, serverOwnedEvidence: true,
      sequentialComposition: true, candidateLimit: 3, recommendationAuthority: false, governedTradingAuthority: false,
      liveBrokerExecution: 'NEVER', longTermOpportunityDiscovery: { evaluatedCount: 2 } })
    expect(data.longTermOpportunityDiscovery.qualified.map((item) => item.symbol)).toEqual(['AAPL'])
    expect(data.longTermOpportunityDiscovery.watch.map((item) => item.symbol)).toEqual(['MSFT'])
    expect(configured.decisionComposer.mock.calls.map(([input]) => input.symbol)).toEqual(['AAPL', 'MSFT'])
    expect(configured.decisionComposer.mock.calls.every(([input]) => input.accountRecord?.id === 'account-v1')).toBe(true)
    expect(configured.decisionComposer.mock.calls.every(([input]) => input.includePortfolioPricing === true)).toBe(true)
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledTimes(1)
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledWith({ scope: expect.objectContaining({ organizationId: 'org-a',
      userId: 'user-a', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }) })
    expect(configured.decisionComposer.mock.calls.every(([input]) => input.scope.organizationId === 'org-a'
      && input.scope.userId === 'user-a' && input.scope.accountId === 'fidelity-roth-ira')).toBe(true)
  })

  it('returns the scoped Roth IRA snapshot with existing quotes and no extra market request', async () => {
    const now = '2026-11-29T12:00:00Z'
    const snapshot = { ...composed('AAPL').accountContext, asOfDate: '2026-11-29', cashUsd: 100,
      evidenceClassification: 'OWNER_REPORTED_UNVERIFIED', boundaries: { brokerageConnected: false, liveBrokerExecution: 'NEVER' },
      holdings: [{ symbol: 'AAPL', quantity: 1 }] }
    const accountContextRepository = { getLatest: vi.fn(async () => ({ payload: { snapshot } })) }
    const marketDataService = { getQuote: vi.fn() }
    const decisionComposer = vi.fn(async () => {
      const candidate = composed('AAPL')
      return { ...candidate, accountContext: snapshot, priceEvidence: { ...candidate.priceEvidence,
        instrumentIdentity: { currency: 'USD', mic: 'XNAS' }, provenance: { ...candidate.priceEvidence.provenance, fallbackUsed: false, asOf: now } } }
    })
    const handler = createLongTermOpportunityDiscoveryHandler(options({ accountContextRepository, marketDataService, decisionComposer }))
    expect((await handler(event({ organizationId: 'other-tenant' }))).statusCode).toBe(403)
    expect(accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect((await handler(event({ accountId: 'fidelity-individual' }))).statusCode).toBe(400)
    const result = JSON.parse((await handler(event())).body).data.longTermOpportunityDiscovery
    expect(result.portfolioOverview).toMatchObject({ accountId: 'fidelity-roth-ira', status: 'MARKED', cashUsd: 100, totalMarkedValueUsd: 240,
      holdings: [{ symbol: 'AAPL', valueUsd: 140, mark: { source: 'fixture-provider' } }] })
    expect(result.portfolioOverview.downsideScenarios[1]).toMatchObject({ holdingsDeclinePercent: 20, lossUsd: 28, scenarioValueUsd: 212 })
    expect(decisionComposer).toHaveBeenCalledTimes(1)
    expect(marketDataService.getQuote).not.toHaveBeenCalled()
    expect(accountContextRepository.getLatest).toHaveBeenCalledExactlyOnceWith({ scope: expect.objectContaining({ organizationId: 'org-a',
      userId: 'user-a', accountId: 'fidelity-roth-ira' }) })
  })

  it('rejects oversized, duplicate and unsupported issuer universes without acquisition', async () => {
    const configured = options()
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    expect((await handler(event({ symbols: 'AAPL,MSFT,NVDA,SOUN' }))).statusCode).toBe(400)
    expect((await handler(event({ symbols: 'AAPL,AAPL' }))).statusCode).toBe(400)
    expect((await handler(event({ symbols: 'SPCX' }))).statusCode).toBe(400)
    expect((await handler(event({ symbols: 'NU' }))).statusCode).toBe(400)
    expect((await handler(event({ symbols: 'CHKP' }))).statusCode).toBe(400)
    expect((await handler(event({ symbols: 'QQQ' }))).statusCode).toBe(400)
    expect(configured.decisionComposer).not.toHaveBeenCalled()
  })

  it('includes a separate fund allocation in the bounded default and shares its mark across company evaluations', async () => {
    const mark = { symbol: 'VTI', value: 400, mic: 'ARCX', currency: 'USD', asOf: '2026-11-29T12:00:00Z', source: 'fixture-provider', dataStatus: 'LIVE' }
    const accountContext = { ...composed('AAPL').accountContext, holdings: [{ symbol: 'VTI', quantity: 0.5 }] }
    const equitySizing = { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 45, proposedShareQuantity: 0.3, limitPriceUsd: 150,
      beforeIssuerAllocationPercent: 0, afterIssuerAllocationPercent: 20 }
    const decisionComposer = vi.fn(async ({ symbol, readQuote }) => {
      const portfolioMark = await readQuote('VTI')
      if (symbol === 'VTI') return { intelligence: { symbol, recommendation: 'ADD', price: mark, fundAllocation: { targetPercent: 60 } } }
      const candidate = composed(symbol, symbol === 'AAPL' ? 'BUY' : 'WAIT')
      return { ...candidate, accountContext, intelligence: { ...candidate.intelligence, sizing: equitySizing,
        portfolioPricing: portfolioMark ? { mark: portfolioMark, expiresAt: '2026-11-29T12:01:20Z' } : null } }
    })
    const marketDataService = { getQuote: vi.fn(async () => ({ symbol: 'VTI', price: 400, instrumentIdentity: { mic: 'ARCX', currency: 'USD' },
      provenance: { provider: mark.source, dataStatus: 'LIVE', observedAt: mark.asOf, fallbackUsed: false } })) }
    const configured = options({ decisionComposer, marketDataService })
    const response = await createLongTermOpportunityDiscoveryHandler(configured)(event({ symbols: undefined }))
    expect(response.statusCode).toBe(200)
    const data = JSON.parse(response.body).data
    expect(data).toMatchObject({ requestedSymbols: ['VTI', 'AAPL', 'MSFT'], candidateLimit: 3, readOnly: true,
      longTermOpportunityDiscovery: { evaluatedCount: 2, fundAllocationOpportunity: { symbol: 'VTI', recommendation: 'ADD', fundAllocation: { targetPercent: 60 } } } })
    expect(data.longTermOpportunityDiscovery.qualified).toMatchObject([{ symbol: 'AAPL', proposedPlan: {
      proposedAmountUsd: 45, proposedShareQuantity: 0.3, limitPriceUsd: 150, quoteExpiresAt: '2026-11-29T12:01:20.000Z',
      beforeIssuerAllocationPercent: 0, afterIssuerAllocationPercent: 20,
    } }])
    expect(decisionComposer.mock.calls.map(([input]) => input.symbol)).toEqual(['VTI', 'AAPL', 'MSFT'])
    expect(new Set(decisionComposer.mock.calls.map(([input]) => input.readQuote)).size).toBe(1)
    expect(marketDataService.getQuote).toHaveBeenCalledOnce()
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledOnce()
  })

  it('removes expired propositions when the combined scan completes', async () => {
    const configured = options({ clock: () => '2026-11-29T12:02:00Z', decisionComposer: vi.fn(async ({ symbol }) => symbol === 'VTI'
      ? { intelligence: { recommendation: 'BUY', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', price: { expiresAt: '2026-11-29T12:01:30Z' },
        sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 50, proposedShareQuantity: 0.125, limitPriceUsd: 400 } } }
      : composed(symbol)) })
    const response = await createLongTermOpportunityDiscoveryHandler(configured)(event({ symbols: 'VTI,AAPL' }))
    const discovery = JSON.parse(response.body).data.longTermOpportunityDiscovery
    expect(discovery.fundAllocationOpportunity).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', price: null,
      sizing: { proposedAmountUsd: null, proposedShareQuantity: null },
      missingEvidence: expect.arrayContaining([expect.objectContaining({ key: 'currentPrice' })]) })
    expect(discovery.qualified).toEqual([])
    expect(discovery.blocked[0]).toMatchObject({ symbol: 'AAPL', proposedPlan: null,
      blockers: expect.arrayContaining([expect.objectContaining({ stage: 'dataFreshness' })]) })
  })

  it('shares the unused VTI request or abstains without retrying a failed fund quote', async () => {
    const suggestedMark = { symbol: 'VTI', price: 200, instrumentIdentity: { mic: 'ARCX', currency: 'USD' },
      provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt: '2026-11-29T12:00:00Z', fallbackUsed: false } }
    const seenMarks = []
    let fundQuoteAttempted = false
    const decisionComposer = vi.fn(async ({ symbol, readQuote }) => {
      if (symbol === 'VTI') {
        if (fundQuoteAttempted) await readQuote(symbol)
        return { intelligence: { recommendation: 'INSUFFICIENT_EVIDENCE', price: null } }
      }
      seenMarks.push(await readQuote('VTI'))
      return composed(symbol)
    })
    const marketDataService = { getQuote: vi.fn(async () => suggestedMark) }
    const handler = createLongTermOpportunityDiscoveryHandler(options({ decisionComposer, marketDataService }))
    const request = event({ symbols: 'VTI,AAPL,MSFT' })
    expect((await handler(request)).statusCode).toBe(200)
    expect(seenMarks).toHaveLength(2)
    expect(seenMarks[0]).toMatchObject({ symbol: 'VTI', value: 200, mic: 'ARCX', currency: 'USD' })
    expect(seenMarks[1]).toBe(seenMarks[0])
    expect(marketDataService.getQuote).toHaveBeenCalledOnce()

    fundQuoteAttempted = true
    marketDataService.getQuote.mockReset().mockRejectedValue(new Error('quote unavailable'))
    expect((await handler(request)).statusCode).toBe(200)
    expect(marketDataService.getQuote).toHaveBeenCalledOnce()
    expect(seenMarks.slice(2)).toEqual([null, null])
  })

  it('blocks ranking when observed liquidity or portfolio compatibility is incomplete', async () => {
    const configured = options({ decisionComposer: vi.fn(async ({ symbol }) => ({ ...composed(symbol),
      quote: { ...composed(symbol).quote, volume: 0 }, accountContext: { ...composed(symbol).accountContext, holdings: [{ symbol: 'MSFT', quantity: 1 }] } })) })
    const response = await createLongTermOpportunityDiscoveryHandler(configured)(event())
    const discovery = JSON.parse(response.body).data.longTermOpportunityDiscovery
    expect(discovery.qualified).toEqual([])
    expect(discovery.blocked[0]).toMatchObject({ symbol: 'AAPL', rankingScore: null })
    expect(discovery.blocked[0].blockers.map((item) => item.stage)).toEqual(['riskLiquidity', 'portfolioCompatibility'])
  })

  it('preserves a policy WAIT with all scoped holding marks and withholds it when a mark is missing', async () => {
    const now = '2026-11-29T12:00:00Z'
    const snapshot = { ...composed('AAPL').accountContext, asOfDate: '2026-11-29', cashUsd: 120,
      holdings: [{ symbol: 'MSFT', quantity: 0.2 }, { symbol: 'VTI', quantity: 0.2 }],
      evidenceClassification: 'OWNER_REPORTED_UNVERIFIED', boundaries: { brokerageConnected: false, liveBrokerExecution: 'NEVER' } }
    const mark = { asOf: now, source: 'fixture-provider', currency: 'USD', dataStatus: 'LIVE' }
    const msft = { ...mark, symbol: 'MSFT', mic: 'XNAS', value: 400 }
    const vti = { ...mark, symbol: 'VTI', mic: 'ARCX', value: 320 }
    let portfolioMarks = { MSFT: msft, VTI: vti }
    const decisionComposer = vi.fn(async ({ symbol, accountRecord }) => {
      const candidate = composed(symbol, 'WAIT')
      const accountContext = accountRecord.payload.snapshot
      const portfolioPricing = buildLongTermPortfolioPricing({ symbol, holdings: accountContext.holdings, marks: portfolioMarks,
        targetAsOf: now, generatedAt: now, validateMark: validatePortfolioMark })
      const instrumentIdentity = { currency: 'USD', mic: 'XNAS' }
      const priceEvidence = { ...candidate.priceEvidence, price: 170, instrumentIdentity,
        provenance: { ...candidate.priceEvidence.provenance, fallbackUsed: false } }
      const action = evaluateLongTermActionPolicy({ eligibility: { symbol, recommendation: 'WAIT', evidenceQuality: { completeness: '6/6' } },
        valuation: candidate.valuation, priceEvidence, accountContext, additionalHolding: portfolioPricing })
      return { ...candidate, priceEvidence, quote: { ...candidate.quote, price: 170, instrumentIdentity }, accountContext, intelligence: { ...candidate.intelligence,
        price: { ...mark, value: 170, mic: 'XNAS', expiresAt: '2026-11-29T12:01:30Z' }, portfolioPricing,
        recommendation: action.recommendation, recommendationEligibility: action.eligibility, sizing: action.sizing, actionReasons: action.reasons } }
    })
    const configured = options({ decisionComposer })
    configured.accountContextRepository.getLatest.mockResolvedValue({ payload: { snapshot } })
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    const response = await handler(event())
    expect(response.statusCode).toBe(200)
    const discovery = JSON.parse(response.body).data.longTermOpportunityDiscovery
    expect(discovery.qualified).toEqual([])
    expect(discovery.watch).toMatchObject([{ symbol: 'AAPL', recommendation: 'WAIT', proposedPlan: null,
      summary: { reasons: ['The price exceeds the entry ceiling for a 25% margin of safety.'] }, blockers: [] }])

    portfolioMarks = { MSFT: msft }
    const incomplete = JSON.parse((await handler(event())).body).data.longTermOpportunityDiscovery
    expect(incomplete.watch).toEqual([])
    expect(incomplete.blocked).toMatchObject([{ symbol: 'AAPL', recommendation: 'INSUFFICIENT_EVIDENCE', proposedPlan: null,
      blockers: expect.arrayContaining([expect.objectContaining({ stage: 'portfolioCompatibility' })]) }])
  })

  it('includes a scoped held-company sale review without treating it as a ranked purchase', async () => {
    const snapshot = { ...composed('AAPL').accountContext, holdings: [{ symbol: 'AAPL', quantity: 1 }],
      asOfDate: '2026-11-29', evidenceClassification: 'OWNER_REPORTED_UNVERIFIED', boundaries: { brokerageConnected: false, liveBrokerExecution: 'NEVER' } }
    const decisionComposer = vi.fn(async ({ symbol }) => {
      const candidate = composed(symbol, 'SELL')
      return { ...candidate, valuation: null, intelligence: { ...candidate.intelligence,
        price: { ...candidate.intelligence.price, value: 140, currency: 'USD', mic: 'XNAS', dataStatus: 'LIVE', source: 'fixture-provider' },
        sizing: { status: 'OWNER_REPORTED_CONTEXT', side: 'SELL', proposedShareQuantity: 1, proposedAmountUsd: 140 },
        actionReasons: ['The reviewed annual operating-distress rule triggered.'] } }
    })
    const configured = options({ decisionComposer })
    configured.accountContextRepository.getLatest.mockResolvedValue({ id: 'scoped-portfolio', payload: { snapshot } })
    const handler = createLongTermOpportunityDiscoveryHandler(configured)
    const request = event({ symbols: 'AAPL,MSFT' })
    const combined = JSON.parse((await handler(request)).body).data.longTermOpportunityDiscovery
    expect(combined.holdingReviews).toMatchObject([{ symbol: 'AAPL', recommendation: 'SELL',
      plannedSale: { proposedShareQuantity: 1, estimatedGrossProceedsUsd: 140, minimumPriceUsd: null },
      reasons: ['The reviewed annual operating-distress rule triggered.'] }])
    expect(combined.blocked.map(({ symbol }) => symbol)).toEqual(['MSFT'])
    expect(combined.qualified).toEqual([])
    expect(combined.evaluatedCount).toBe(2)
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledOnce()
    expect(decisionComposer).toHaveBeenCalledTimes(2)

    const expiredHandler = createLongTermOpportunityDiscoveryHandler({ ...configured, clock: () => '2026-11-29T12:02:00Z' })
    expect(JSON.parse((await expiredHandler(request)).body).data.longTermOpportunityDiscovery.holdingReviews).toEqual([])
  })
})
