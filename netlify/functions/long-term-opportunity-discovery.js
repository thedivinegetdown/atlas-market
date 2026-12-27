import { buildLongTermOpportunityDiscovery } from '../../lib/discovery/longTermOpportunityDiscovery.js'
import { discoveryConfigured } from '../../lib/discovery/discoveryActivation.js'
import { RESEARCH_SCREEN_SYMBOLS, screenInvestmentResearch, createBroadMarketScreen } from '../../lib/discovery/investmentResearchScreen.js'
import { BROAD_MARKET_SYMBOLS } from '../../lib/research/broadMarketUniverse.js'
import { buildLongTermPortfolioOverview } from '../../lib/discovery/longTermPortfolioOverview.js'
import { buildLongTermCapitalAlternatives, buildWeeklyContributionReview } from '../../lib/discovery/longTermCapitalAlternatives.js'
import { createInvestmentAccountContextRepository } from '../../lib/investment/investmentAccountContextRepository.js'
import { createLongTermDecisionComposer, createLongTermQuoteReader } from '../../lib/intelligence/longTermDecisionComposer.js'
import { buildLongTermFundDecision, validateAccountContext } from '../../lib/intelligence/longTermDecisionIntelligence.js'
import { getOtherHoldingsValue } from '../../lib/intelligence/longTermPortfolioPricing.js'
import { getLongTermQuoteDeadline } from '../../lib/intelligence/longTermQuoteDeadline.js'
import { FUNDAMENTAL_SUPPORT_STATES, getFundamentalIssuerRecord } from '../../lib/research/fundamentalIssuerRegistry.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { createMarketDataService } from '../../lib/market/marketDataService.js'
import { DEFAULT_LONG_TERM_RESEARCH_SYMBOLS, MAX_LONG_TERM_RESEARCH_SYMBOLS } from '../../lib/market/longTermWatchlist.js'
import { supportsLongTermFundAllocation } from '../../lib/research/fundEvidenceRegistry.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

const ACCOUNT_ID = 'fidelity-roth-ira'
const DECISION_DOMAIN = 'LONG_TERM_INVESTMENT'
const MINIMUM_OBSERVED_VOLUME = 100_000

function requestedSymbols(value) {
  const symbols = value == null || value === '' ? DEFAULT_LONG_TERM_RESEARCH_SYMBOLS : String(value).split(',').map((item) => item.trim().toUpperCase()).filter(Boolean)
  if (!symbols.length || symbols.length > MAX_LONG_TERM_RESEARCH_SYMBOLS || new Set(symbols).size !== symbols.length) return null
  return symbols.every((symbol) => /^[A-Z]{1,5}$/.test(symbol)) ? symbols : null
}

function suppliedLiquidityEvidence(quote) {
  const volume = Number(quote?.volume)
  const live = quote?.provenance?.dataStatus === 'LIVE'
  return Object.freeze({ status: live && Number.isFinite(volume) && volume > 0 ? 'AVAILABLE' : 'UNAVAILABLE',
    eligible: live && Number.isFinite(volume) && volume >= MINIMUM_OBSERVED_VOLUME,
    observedVolume: Number.isFinite(volume) && volume > 0 ? volume : null, minimumObservedVolume: MINIMUM_OBSERVED_VOLUME,
    source: quote?.provenance?.provider ?? quote?.provider ?? null, asOf: quote?.provenance?.observedAt ?? quote?.updatedAt ?? null })
}

function portfolioCompatibility(accountContext, decision) {
  const available = accountContext?.decisionDomain === DECISION_DOMAIN && accountContext?.accountId === ACCOUNT_ID && Array.isArray(accountContext?.holdings)
  const supportsPosition = decision?.recommendation === 'ADD' || (decision?.recommendation === 'BUY' && !!decision.portfolioPricing)
  const waitHasPortfolioPricing = decision?.recommendation === 'WAIT'
    && getOtherHoldingsValue(decision.symbol, accountContext?.holdings, decision.portfolioPricing) !== null
  const compatible = available && (accountContext.holdings.length === 0 || waitHasPortfolioPricing || (supportsPosition
    && decision.sizing?.status === 'OWNER_REPORTED_CONTEXT' && Number.isFinite(decision.sizing.afterIssuerAllocationPercent)))
  return Object.freeze({ status: available ? 'AVAILABLE' : 'UNAVAILABLE', compatible,
    reason: compatible ? 'the approved decision policy has sufficient allocation evidence' : 'current holding values and Roth IRA context are required' })
}

export function createLongTermOpportunityDiscoveryHandler({ fundamentalService: providedFundamentalService, marketDataService: providedMarketDataService,
  thesisRepository, accountContextRepository, decisionComposer, clock = () => new Date().toISOString(), env = process.env, ...options } = {}) {
  const fundamentalService = providedFundamentalService ?? createFundamentalEvidenceService()
  const broadMarketScreen = createBroadMarketScreen({ fundamentalService, clock })
  const marketDataService = providedMarketDataService ?? createMarketDataService({ finnhubApiKey: env.FINNHUB_API_KEY, twelveDataApiKey: env.TWELVEDATA_API_KEY })
  const composeLongTermDecision = decisionComposer ?? createLongTermDecisionComposer({ fundamentalService, marketDataService, thesisRepository, accountContextRepository, clock })
  return createOrganizationAuthenticatedApiHandler(async ({ query, tenantContext, user, repository }) => {
    if (query.mode === 'screen') {
      // A configured durable deployment has one shared admission path. An
      // expired or invalid approval cannot silently fall back to direct scans.
      if (discoveryConfigured(env)) return { ok: false, statusCode: 409,
        error: { code: 'durable_discovery_required', message: 'Use durable discovery controls for financial screening' } }
      const requestedOffset = query.offset ?? '0'
      const offset = Number(requestedOffset)
      const universe = query.universe ?? 'registered'
      const size = universe === 'top100' ? BROAD_MARKET_SYMBOLS.length : RESEARCH_SCREEN_SYMBOLS.length
      if (Object.keys(query).some((key) => !['mode', 'offset', 'organizationId', 'universe', 'limit'].includes(key))
        || (query.limit != null && !['1', '2'].includes(query.limit))
        || !['registered', 'top100'].includes(universe) || !/^\d{1,2}$/.test(requestedOffset) || offset >= size) {
        return { ok: false, statusCode: 400, error: { code: 'invalid_research_screen', message: 'Use a server-provided research offset' } }
      }
      if (universe === 'top100') return { investmentResearchScreen: await broadMarketScreen(offset, query.limit === '1' ? 1 : 2) }
      return { investmentResearchScreen: await screenInvestmentResearch({ offset, limit: query.limit === '1' ? 1 : 2, fundamentalService, now: clock(), clock }) }
    }
    if (Object.keys(query).some((key) => !['symbols', 'organizationId'].includes(key))) {
      return { ok: false, statusCode: 400, error: { code: 'unsupported_discovery_parameters', message: 'custom scores, policies and recommendations are not accepted' } }
    }
    const symbols = requestedSymbols(query.symbols)
    if (!symbols) return { ok: false, statusCode: 400, error: { code: 'invalid_discovery_universe', message: `provide one to ${MAX_LONG_TERM_RESEARCH_SYMBOLS} unique ticker symbols` } }
    const unsupported = symbols.find((symbol) => !supportsLongTermFundAllocation(symbol)
      && getFundamentalIssuerRecord(symbol)?.supportState !== FUNDAMENTAL_SUPPORT_STATES.SUPPORTED)
    if (unsupported) return { ok: false, statusCode: 400, error: { code: 'unsupported_discovery_issuer', message: `${unsupported} is not enabled for long-term discovery` } }
    const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId, userId: tenantContext.userId ?? user.id,
      accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN }
    const accounts = accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })
    const accountRecord = await accounts.getLatest({ scope })
    const snapshot = accountRecord?.payload?.snapshot
    const candidates = []
    const readQuote = createLongTermQuoteReader({ marketDataService, clock, limit: MAX_LONG_TERM_RESEARCH_SYMBOLS })
    const portfolioPricing = { includePortfolioPricing: true, readQuote }
    const fundSymbol = symbols.find(supportsLongTermFundAllocation)
    const fundEvaluation = fundSymbol ? await composeLongTermDecision({ symbol: fundSymbol, scope, repository, accountRecord, ...portfolioPricing }) : null
    const fundDecision = fundEvaluation?.intelligence ?? null
    for (const symbol of symbols.filter((item) => item !== fundSymbol)) {
      const composed = await composeLongTermDecision({ symbol, scope, repository, accountRecord,
        ...portfolioPricing })
      candidates.push({ symbol, fundamentalEvidence: composed.fundamentalEvidence, filingDocumentEvidence: composed.filingDocumentEvidence,
        valuation: composed.valuation, priceEvidence: composed.priceEvidence, thesis: composed.thesis, thesisReview: composed.thesisReview,
        decision: composed.intelligence, liquidityEvidence: suppliedLiquidityEvidence(composed.quote),
        portfolioCompatibility: portfolioCompatibility(composed.accountContext, composed.intelligence) })
    }
    const generatedAt = clock()
    const fundAllocationOpportunity = fundDecision?.sizing?.status === 'OWNER_REPORTED_CONTEXT'
      && !(getLongTermQuoteDeadline(fundDecision) >= Date.parse(generatedAt))
      ? buildLongTermFundDecision({ fundEvidence: fundEvaluation.fundEvidence, mark: fundDecision.price,
        accountContext: fundEvaluation.accountContext, portfolioMarks: fundEvaluation.portfolioMarks, generatedAt }) : fundDecision
    const ownerHoldings = validateAccountContext(snapshot, generatedAt) ? snapshot.holdings : []
    const discovery = buildLongTermOpportunityDiscovery({ generatedAt, candidates: candidates.map((candidate) => ({
      ...candidate, ownerHoldingPresent: ownerHoldings.some((holding) => holding?.symbol === candidate.symbol
        && Number.isFinite(holding.quantity) && holding.quantity > 0),
    })) })
    const portfolioOverview = buildLongTermPortfolioOverview({ snapshot, candidates, fundDecision, generatedAt })
    const cashPlans = buildLongTermCapitalAlternatives({ overview: portfolioOverview, qualified: discovery.qualified,
      fundDecision: fundAllocationOpportunity, generatedAt }, { includeSingle: true })
    const capitalAlternatives = cashPlans?.alternatives.length > 1 ? cashPlans : null
    const weeklyContribution = buildWeeklyContributionReview({ overview: portfolioOverview, plans: cashPlans, discovery, fundDecision: fundAllocationOpportunity })
    return { longTermOpportunityDiscovery: { ...discovery, fundAllocationOpportunity, portfolioOverview, capitalAlternatives, weeklyContribution }, requestedSymbols: symbols,
      readOnly: true, serverOwnedEvidence: true, sequentialComposition: true, candidateLimit: MAX_LONG_TERM_RESEARCH_SYMBOLS,
      recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }
  }, { allowedMethods: ['GET'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'long-term-opportunity-discovery', env, ...options })
}

export const handler = createLongTermOpportunityDiscoveryHandler()
