import { createInvestmentAccountContextRepository } from '../../lib/investment/investmentAccountContextRepository.js'
import { buildLongTermDecisionIntelligence } from '../../lib/intelligence/longTermDecisionIntelligence.js'
import { LONG_TERM_ACTION_POLICY } from '../../lib/intelligence/longTermActionPolicy.js'
import { getFundamentalIdentity } from '../../lib/market/longTermWatchlist.js'
import { createMarketDataService } from '../../lib/market/marketDataService.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { buildStructuredInvestmentThesis } from '../../lib/research/investmentThesisEngine.js'
import { createInvestmentThesisRepository } from '../../lib/research/investmentThesisRepository.js'
import { buildValuationAnalysis } from '../../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../../lib/research/valuationAssumptions.js'
import { requireSymbol } from '../../lib/workspace/validators.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

const ACCOUNT_ID = 'fidelity-roth-ira'
const DECISION_DOMAIN = 'LONG_TERM_INVESTMENT'

export function createLongTermDecisionIntelligenceHandler({ fundamentalService: providedFundamentalService, marketDataService: providedMarketDataService,
  thesisRepository, accountContextRepository, clock = () => new Date().toISOString(), env = process.env, ...options } = {}) {
  const fundamentalService = providedFundamentalService ?? createFundamentalEvidenceService()
  const marketDataService = providedMarketDataService ?? createMarketDataService({ finnhubApiKey: env.FINNHUB_API_KEY, twelveDataApiKey: env.TWELVEDATA_API_KEY })
  return createOrganizationAuthenticatedApiHandler(async ({ query, tenantContext, user, repository }) => {
    if (Object.keys(query).some((key) => !['symbol', 'organizationId'].includes(key))) {
      return { ok: false, statusCode: 400, error: { code: 'unsupported_long_term_decision_parameters', message: 'custom decision evidence is not accepted' } }
    }
    const validation = requireSymbol(query.symbol)
    if (!validation.ok) return validation
    if (!getFundamentalIdentity(validation.symbol)) return { ok: false, statusCode: 400, error: { code: 'long_term_issuer_unsupported', message: 'long-term decision evidence is unavailable for this issuer' } }
    const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId, userId: tenantContext.userId ?? user.id,
      accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN }
    const researchEvidence = await fundamentalService.readResearchEvidence(validation.symbol)
    const quote = await marketDataService.getQuote(validation.symbol)
    const priceEvidence = { symbol: quote?.symbol ?? validation.symbol, price: quote?.price, provenance: { provider: quote?.provenance?.provider ?? quote?.provider,
      dataStatus: quote?.provenance?.dataStatus ?? 'UNKNOWN', asOf: quote?.provenance?.observedAt ?? quote?.updatedAt ?? null } }
    const valuation = buildValuationAnalysis({ packet: researchEvidence.fundamentalEvidence, assumptions: getValuationAssumptions(validation.symbol), priceEvidence })
    const thesis = buildStructuredInvestmentThesis({ packet: researchEvidence.fundamentalEvidence, valuation, filingEvidence: researchEvidence.filingDocumentEvidence })
    const theses = thesisRepository ?? createInvestmentThesisRepository({ database: repository })
    const versions = await theses.listVersionHistory({ symbol: validation.symbol, scope, limit: 25 })
    const reviewedVersion = versions.find((version) => version?.payload?.thesis?.reviewFingerprint === thesis.reviewFingerprint) ?? null
    const accounts = accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })
    const accountRecord = await accounts.getLatest({ scope })
    const generatedAt = clock()
    const intelligence = buildLongTermDecisionIntelligence({ fundamentalEvidence: researchEvidence.fundamentalEvidence,
      filingDocumentEvidence: researchEvidence.filingDocumentEvidence, valuation, thesis,
      thesisReview: reviewedVersion ? { reviewFingerprint: reviewedVersion.payload.thesis.reviewFingerprint,
        reviewedAt: reviewedVersion.payload.reviewedAt ?? reviewedVersion.created_at } : null,
      priceEvidence, accountContext: accountRecord?.payload?.snapshot ?? null, actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt })
    return { longTermDecisionIntelligence: intelligence, readOnly: true, serverOwnedEvidence: true, decisionDomain: DECISION_DOMAIN,
      accountId: ACCOUNT_ID, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }
  }, { allowedMethods: ['GET'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'long-term-decision-intelligence', env, ...options })
}

export const handler = createLongTermDecisionIntelligenceHandler()
