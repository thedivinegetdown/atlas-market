import { AppError } from '../../lib/errors/appError.js'
import { createInvestmentAccountContextRepository } from '../../lib/investment/investmentAccountContextRepository.js'
import { createLongTermDecisionComposer } from '../../lib/intelligence/longTermDecisionComposer.js'
import { buildLongTermRecommendationEvidence } from '../../lib/intelligence/longTermRecommendationEvidence.js'
import { createLongTermRecommendationRepository } from '../../lib/intelligence/longTermRecommendationRepository.js'
import { getSupportedFundamentalIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { createMarketDataService } from '../../lib/market/marketDataService.js'
import { requireSymbol } from '../../lib/workspace/validators.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

const ACCOUNT_ID = 'fidelity-roth-ira'
const DECISION_DOMAIN = 'LONG_TERM_INVESTMENT'

export function createLongTermRecommendationRecordsHandler({ fundamentalService: providedFundamentalService, marketDataService: providedMarketDataService,
  thesisRepository, accountContextRepository, recommendationRepository, decisionComposer, clock = () => new Date().toISOString(), env = process.env, ...options } = {}) {
  const fundamentalService = providedFundamentalService ?? createFundamentalEvidenceService()
  const marketDataService = providedMarketDataService ?? createMarketDataService({ finnhubApiKey: env.FINNHUB_API_KEY, twelveDataApiKey: env.TWELVEDATA_API_KEY })
  const composeLongTermDecision = decisionComposer ?? createLongTermDecisionComposer({ fundamentalService, marketDataService, thesisRepository, accountContextRepository, clock })
  return createOrganizationAuthenticatedApiHandler(async ({ event, query, body, tenantContext, user, membership, repository }) => {
    const input = event.httpMethod === 'GET' ? query : body
    const allowed = event.httpMethod === 'GET' ? ['organizationId', 'symbol', 'limit']
      : ['organizationId', 'symbol', 'reviewConfirmed', 'expectedReviewFingerprint']
    if (Object.keys(input).some((key) => !allowed.includes(key))) {
      return { ok: false, statusCode: 400, error: { code: 'unsupported_recommendation_record_parameters', message: 'custom recommendation evidence is not accepted' } }
    }
    const validation = requireSymbol(input.symbol)
    if (!validation.ok) return validation
    if (!getSupportedFundamentalIdentity(validation.symbol)) {
      return { ok: false, statusCode: 400, error: { code: 'long_term_issuer_unsupported', message: 'long-term recommendation evidence is unavailable for this issuer' } }
    }
    const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId,
      userId: tenantContext.userId ?? user.id, accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN }
    const records = recommendationRepository ?? createLongTermRecommendationRepository({ database: repository })
    if (event.httpMethod === 'GET') return { symbol: validation.symbol, accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN,
      records: await records.listHistory({ symbol: validation.symbol, scope, limit: query.limit }), readOnly: true,
      simulatedPerformanceOnly: true, actualOwnerInvestment: false }
    if (!['owner', 'admin'].includes(membership.role)) throw new AppError('long_term_recommendation_save_forbidden',
      'Long-term recommendation Save Review requires Owner authority.', { statusCode: 403, publicMessage: 'forbidden' })
    if (body.reviewConfirmed !== true) return { ok: false, statusCode: 400,
      error: { code: 'human_save_review_required', message: 'explicit human Save Review is required' } }
    const accounts = accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })
    const accountRecord = await accounts.getLatest({ scope })
    const composed = await composeLongTermDecision({ symbol: validation.symbol, scope, repository, accountRecord })
    const evidence = buildLongTermRecommendationEvidence({ composed, accountRecord })
    if (evidence.eligibility !== 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW') return { ok: false, statusCode: 422,
      error: { code: 'long_term_recommendation_ineligible', message: 'current long-term decision is not eligible for Save Review' } }
    if (String(body.expectedReviewFingerprint ?? '') !== evidence.reviewFingerprint) return { ok: false, statusCode: 409,
      error: { code: 'long_term_recommendation_review_stale', message: 'recommendation evidence changed; review the current decision before saving' } }
    const saved = await records.saveReviewed({ evidence, scope, reviewedByUserId: user.id, reviewedAt: clock(), reviewConfirmed: true,
      expectedReviewFingerprint: body.expectedReviewFingerprint })
    if (!saved.ok) return { ok: false, statusCode: saved.code === 'long_term_recommendation_persistence_unavailable' ? 503 : 409,
      error: { code: saved.code, message: 'long-term recommendation evidence was not saved' } }
    return { symbol: validation.symbol, accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN, savedRecord: saved.record,
      idempotent: saved.idempotent, humanSaveReview: true, simulatedPerformanceOnly: true, actualOwnerInvestment: false,
      recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }
  }, { allowedMethods: ['GET', 'POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read',
    routeId: 'long-term-recommendation-records', maxRequestBytes: 8 * 1024, env, ...options })
}

export const handler = createLongTermRecommendationRecordsHandler()
