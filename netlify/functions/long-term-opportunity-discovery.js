import { buildLongTermOpportunityDiscovery } from '../../lib/discovery/longTermOpportunityDiscovery.js'
import { createInvestmentAccountContextRepository } from '../../lib/investment/investmentAccountContextRepository.js'
import { createLongTermDecisionComposer } from '../../lib/intelligence/longTermDecisionComposer.js'
import { FUNDAMENTAL_SUPPORT_STATES, getFundamentalIssuerRecord } from '../../lib/research/fundamentalIssuerRegistry.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { createMarketDataService } from '../../lib/market/marketDataService.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

const ACCOUNT_ID = 'fidelity-roth-ira'
const DECISION_DOMAIN = 'LONG_TERM_INVESTMENT'
const DEFAULT_SYMBOLS = Object.freeze(['AAPL', 'MSFT', 'NVDA'])
const MAX_CANDIDATES = 3
const MINIMUM_OBSERVED_VOLUME = 100_000

function requestedSymbols(value) {
  const symbols = value == null || value === '' ? DEFAULT_SYMBOLS : String(value).split(',').map((item) => item.trim().toUpperCase()).filter(Boolean)
  if (!symbols.length || symbols.length > MAX_CANDIDATES || new Set(symbols).size !== symbols.length) return null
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
  const compatible = available && (accountContext.holdings.length === 0 || (decision?.recommendation === 'ADD'
    && decision.sizing?.status === 'OWNER_REPORTED_CONTEXT' && Number.isFinite(decision.sizing.afterIssuerAllocationPercent)))
  return Object.freeze({ status: available ? 'AVAILABLE' : 'UNAVAILABLE', compatible,
    reason: compatible ? 'the approved decision policy has sufficient allocation evidence' : 'current holding values and Roth IRA context are required' })
}

export function createLongTermOpportunityDiscoveryHandler({ fundamentalService: providedFundamentalService, marketDataService: providedMarketDataService,
  thesisRepository, accountContextRepository, decisionComposer, clock = () => new Date().toISOString(), env = process.env, ...options } = {}) {
  const fundamentalService = providedFundamentalService ?? createFundamentalEvidenceService()
  const marketDataService = providedMarketDataService ?? createMarketDataService({ finnhubApiKey: env.FINNHUB_API_KEY, twelveDataApiKey: env.TWELVEDATA_API_KEY })
  const composeLongTermDecision = decisionComposer ?? createLongTermDecisionComposer({ fundamentalService, marketDataService, thesisRepository, accountContextRepository, clock })
  return createOrganizationAuthenticatedApiHandler(async ({ query, tenantContext, user, repository }) => {
    if (Object.keys(query).some((key) => !['symbols', 'organizationId'].includes(key))) {
      return { ok: false, statusCode: 400, error: { code: 'unsupported_discovery_parameters', message: 'custom scores, policies and recommendations are not accepted' } }
    }
    const symbols = requestedSymbols(query.symbols)
    if (!symbols) return { ok: false, statusCode: 400, error: { code: 'invalid_discovery_universe', message: `provide one to ${MAX_CANDIDATES} unique ticker symbols` } }
    const unsupported = symbols.find((symbol) => getFundamentalIssuerRecord(symbol)?.supportState !== FUNDAMENTAL_SUPPORT_STATES.SUPPORTED)
    if (unsupported) return { ok: false, statusCode: 400, error: { code: 'unsupported_discovery_issuer', message: `${unsupported} is not enabled for company-fundamental discovery` } }
    const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId, userId: tenantContext.userId ?? user.id,
      accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN }
    const accounts = accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })
    const accountRecord = await accounts.getLatest({ scope })
    const candidates = []
    for (const symbol of symbols) {
      const composed = await composeLongTermDecision({ symbol, scope, repository, accountRecord })
      candidates.push({ symbol, fundamentalEvidence: composed.fundamentalEvidence, filingDocumentEvidence: composed.filingDocumentEvidence,
        valuation: composed.valuation, priceEvidence: composed.priceEvidence, thesis: composed.thesis, thesisReview: composed.thesisReview,
        decision: composed.intelligence, liquidityEvidence: suppliedLiquidityEvidence(composed.quote),
        portfolioCompatibility: portfolioCompatibility(composed.accountContext, composed.intelligence) })
    }
    return { longTermOpportunityDiscovery: buildLongTermOpportunityDiscovery({ candidates, generatedAt: clock() }), requestedSymbols: symbols,
      readOnly: true, serverOwnedEvidence: true, sequentialComposition: true, candidateLimit: MAX_CANDIDATES,
      recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }
  }, { allowedMethods: ['GET'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'long-term-opportunity-discovery', env, ...options })
}

export const handler = createLongTermOpportunityDiscoveryHandler()
