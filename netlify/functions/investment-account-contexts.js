import { AppError } from '../../lib/errors/appError.js'
import { createInvestmentAccountContextRepository } from '../../lib/investment/investmentAccountContextRepository.js'
import { getInvestmentWorkflow } from '../../lib/investment/investmentWorkflow.js'
import { normalizeOwnerPortfolioInput } from '../../lib/investment/ownerPortfolioInput.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

export function createInvestmentAccountContextsHandler({ accountContextRepository, clock = () => new Date().toISOString(), env = process.env, ...options } = {}) {
  return createOrganizationAuthenticatedApiHandler(async ({ event, query, body, tenantContext, user, membership, repository }) => {
    const input = event.httpMethod === 'GET' ? query : body
    const workflow = getInvestmentWorkflow(input.decisionDomain)
    if (!workflow) return { ok: false, statusCode: 400, error: { code: 'investment_domain_invalid', message: 'supported investment decision domain is required' } }
    const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId, userId: tenantContext.userId ?? user.id,
      accountId: workflow.accountId, decisionDomain: workflow.decisionDomain }
    const contexts = accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })
    if (event.httpMethod === 'GET') return { decisionDomain: workflow.decisionDomain, accountId: workflow.accountId,
      accountReference: workflow.accountReference, latest: await contexts.getLatest({ scope }), evidenceClassification: 'OWNER_REPORTED_UNVERIFIED', readOnly: true }
    if (!['owner', 'admin'].includes(membership.role)) throw new AppError('investment_account_save_forbidden', 'Investment account Save Review requires Owner authority.', { statusCode: 403, publicMessage: 'forbidden' })
    if (body.reviewConfirmed !== true) return { ok: false, statusCode: 400, error: { code: 'human_save_review_required', message: 'explicit human Save Review is required' } }
    const reviewedAt = clock()
    const normalized = normalizeOwnerPortfolioInput(body, { now: reviewedAt })
    if (!normalized.ok) return { ok: false, statusCode: 400, error: { code: normalized.code, message: 'Owner portfolio input is invalid' } }
    const saved = await contexts.saveSnapshot({ snapshot: normalized.data, scope, reviewedByUserId: user.id, reviewedAt, reviewConfirmed: true })
    if (!saved.ok) return { ok: false, statusCode: saved.code === 'investment_account_persistence_unavailable' ? 503 : 409,
      error: { code: saved.code, message: 'investment account context was not saved' } }
    return { decisionDomain: workflow.decisionDomain, accountId: workflow.accountId, savedRecord: saved.record, idempotent: saved.idempotent,
      humanSaveReview: true, evidenceClassification: 'OWNER_REPORTED_UNVERIFIED', brokerageConnected: false, recommendationAuthority: false,
      liveBrokerExecution: 'NEVER' }
  }, { allowedMethods: ['GET', 'POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'investment-account-contexts', maxRequestBytes: 64 * 1024, env, ...options })
}

export const handler = createInvestmentAccountContextsHandler()
