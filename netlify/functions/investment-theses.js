import { AppError } from '../../lib/errors/appError.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { buildStructuredInvestmentThesis } from '../../lib/research/investmentThesisEngine.js'
import { getSupportedFundamentalIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'
import { createInvestmentThesisRepository } from '../../lib/research/investmentThesisRepository.js'
import { buildValuationAnalysis } from '../../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../../lib/research/valuationAssumptions.js'
import { requireSymbol } from '../../lib/workspace/validators.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

export function createInvestmentThesesHandler({ fundamentalServiceFactory = createFundamentalEvidenceService, thesisRepository, env = process.env, ...options } = {}) {
  return createOrganizationAuthenticatedApiHandler(async ({ event, query, body, tenantContext, user, membership, repository }) => {
    const input = event.httpMethod === 'GET' ? query : body
    const symbolValidation = requireSymbol(input.symbol)
    if (!symbolValidation.ok) return symbolValidation
    const symbol = symbolValidation.symbol
    const accountId = String(input.accountId ?? '').trim()
    if (!accountId) return { ok: false, statusCode: 400, error: { code: 'investment_account_required', message: 'investment account context is required' } }
    const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId,
      userId: tenantContext.userId ?? user.id, accountId, decisionDomain: 'LONG_TERM_INVESTMENT' }
    const versions = thesisRepository ?? createInvestmentThesisRepository({ database: repository })
    if (event.httpMethod === 'GET') {
      return { symbol, accountId, decisionDomain: scope.decisionDomain,
        versions: await versions.listVersionHistory({ symbol, scope, limit: query.limit }), readOnly: true }
    }
    if (!['owner', 'admin'].includes(membership.role)) throw new AppError('investment_thesis_save_forbidden', 'Investment thesis Save Review requires Owner authority.', { statusCode: 403, publicMessage: 'forbidden' })
    if (body.reviewConfirmed !== true) return { ok: false, statusCode: 400, error: { code: 'human_save_review_required', message: 'explicit human Save Review is required' } }
    if (!getSupportedFundamentalIdentity(symbol)) return { ok: false, statusCode: 400,
      error: { code: 'investment_thesis_issuer_unsupported', message: 'thesis review is unavailable for this issuer' } }
    const fundamentalService = fundamentalServiceFactory()
    const researchEvidence = typeof fundamentalService.readResearchEvidence === 'function'
      ? await fundamentalService.readResearchEvidence(symbol)
      : { fundamentalEvidence: await fundamentalService.read(symbol), filingDocumentEvidence: null }
    const packet = researchEvidence.fundamentalEvidence
    const valuation = buildValuationAnalysis({ packet, assumptions: getValuationAssumptions(symbol) })
    const thesis = buildStructuredInvestmentThesis({ packet, valuation, filingEvidence: researchEvidence.filingDocumentEvidence })
    if (thesis.status !== 'DRAFT_EVIDENCE_ONLY') return { ok: false, statusCode: 422, error: { code: 'investment_thesis_evidence_insufficient', message: 'investment thesis evidence is insufficient' } }
    if (String(body.expectedReviewFingerprint ?? '') !== thesis.reviewFingerprint
      || String(body.expectedAssumptionProfileVersion ?? '') !== valuation.assumptionProfileVersion) {
      return { ok: false, statusCode: 409, error: { code: 'investment_thesis_review_stale', message: 'reviewed thesis evidence changed; review the current draft before saving' } }
    }
    const saved = await versions.saveReviewedVersion({ thesis, scope, reviewedByUserId: user.id,
      reviewedAt: new Date().toISOString(), reviewConfirmed: true })
    if (!saved.ok) return { ok: false, statusCode: saved.code === 'investment_thesis_persistence_unavailable' ? 503 : 409,
      error: { code: saved.code, message: 'investment thesis version was not saved' } }
    return { symbol, accountId, decisionDomain: scope.decisionDomain, savedVersion: saved.version, idempotent: saved.idempotent,
      humanSaveReview: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }
  }, { allowedMethods: ['GET', 'POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'investment-theses', maxRequestBytes: 16 * 1024, env, ...options })
}

export const handler = createInvestmentThesesHandler()

