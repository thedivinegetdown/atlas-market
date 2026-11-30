import { createLongTermDecisionComposer } from '../../lib/intelligence/longTermDecisionComposer.js'
import { buildLongTermRecommendationEvidence } from '../../lib/intelligence/longTermRecommendationEvidence.js'
import { getFundamentalIdentity } from '../../lib/market/longTermWatchlist.js'
import { createMarketDataService } from '../../lib/market/marketDataService.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { supportsLongTermFundAllocation } from '../../lib/research/fundEvidenceRegistry.js'
import { requireSymbol } from '../../lib/workspace/validators.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

const ACCOUNT_ID = 'fidelity-roth-ira'
const DECISION_DOMAIN = 'LONG_TERM_INVESTMENT'

export function createLongTermDecisionIntelligenceHandler({ fundamentalService: providedFundamentalService, marketDataService: providedMarketDataService,
  thesisRepository, accountContextRepository, clock = () => new Date().toISOString(), env = process.env, ...options } = {}) {
  const fundamentalService = providedFundamentalService ?? createFundamentalEvidenceService()
  const marketDataService = providedMarketDataService ?? createMarketDataService({ finnhubApiKey: env.FINNHUB_API_KEY, twelveDataApiKey: env.TWELVEDATA_API_KEY })
  const composeLongTermDecision = createLongTermDecisionComposer({ fundamentalService, marketDataService, thesisRepository, accountContextRepository, clock })
  return createOrganizationAuthenticatedApiHandler(async ({ query, tenantContext, user, repository }) => {
    if (Object.keys(query).some((key) => !['symbol', 'organizationId'].includes(key))) {
      return { ok: false, statusCode: 400, error: { code: 'unsupported_long_term_decision_parameters', message: 'custom decision evidence is not accepted' } }
    }
    const validation = requireSymbol(query.symbol)
    if (!validation.ok) return validation
    if (!getFundamentalIdentity(validation.symbol) && !supportsLongTermFundAllocation(validation.symbol)) return { ok: false, statusCode: 400,
      error: { code: 'long_term_issuer_unsupported', message: 'long-term decision evidence is unavailable for this issuer' } }
    const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId, userId: tenantContext.userId ?? user.id,
      accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN }
    const composed = await composeLongTermDecision({ symbol: validation.symbol, scope, repository, includePortfolioPricing: true })
    const recommendationEvidence = buildLongTermRecommendationEvidence({ composed, accountRecord: composed.accountRecord })
    const { intelligence } = composed
    return { longTermDecisionIntelligence: intelligence, readOnly: true, serverOwnedEvidence: true, decisionDomain: DECISION_DOMAIN,
      accountId: ACCOUNT_ID, recommendationReview: { eligibility: recommendationEvidence.eligibility,
        reviewFingerprint: recommendationEvidence.reviewFingerprint, observedAt: recommendationEvidence.observedAt },
      recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }
  }, { allowedMethods: ['GET'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'long-term-decision-intelligence', env, ...options })
}

export const handler = createLongTermDecisionIntelligenceHandler()
