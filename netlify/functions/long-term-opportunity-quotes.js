import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'
import { createDurableDiscoveryRepository } from '../../lib/discovery/durableDiscoveryRepository.js'
import { createOpportunityQuoteEvaluation } from '../../lib/discovery/opportunityQuoteEvaluation.js'
import { createFinancialRevalidationRepository } from '../../lib/discovery/financialRevalidationRepository.js'
import { readFinancialRevalidation } from '../../lib/discovery/financialRevalidationService.js'
import { withFinancialRevalidation } from '../../lib/discovery/financialRevalidationContract.js'
import { createMarketDataService } from '../../lib/market/marketDataService.js'
import { reserveDashboardCredits } from '../../lib/market/dashboardCreditReservation.js'
import { creditBudget } from '../../lib/market/creditBudget.js'

const error = (statusCode, code, message) => ({ ok: false, statusCode, error: { code, message } })

export function createLongTermOpportunityQuotesHandler({ marketDataService, discoveryRepository, revalidationRepository, reserveCredits = reserveDashboardCredits,
  clock = () => new Date().toISOString(), env = process.env, ...options } = {}) {
  const evaluate = createOpportunityQuoteEvaluation({ clock, marketDataService: marketDataService ?? createMarketDataService({
    twelveDataApiKey: env.TWELVEDATA_API_KEY ?? '', budget: creditBudget,
  }) })
  const active = new Set()
  return createOrganizationAuthenticatedApiHandler(async ({ query, body, tenantContext, user, membership, repository }) => {
    if (body.operation !== 'evaluate-quotes' || Object.keys(body).some(key => !['operation', 'organizationId'].includes(key)) || Object.keys(query).length) {
      return error(400, 'invalid_quote_evaluation', 'Use the supported quote-only evaluation.')
    }
    if (membership.role !== 'owner' || tenantContext.teamWorkspaceId != null) return error(403, 'discovery_owner_required', 'Owner organization authority is required.')
    const scope = { organizationId: tenantContext.organizationId, userId: user.id, teamWorkspaceId: null }
    const key = JSON.stringify([scope.organizationId, scope.userId])
    if (active.has(key)) return error(409, 'quote_evaluation_in_progress', 'Opportunity prices are already being evaluated.')
    active.add(key)
    try {
      const jobs = discoveryRepository ?? createDurableDiscoveryRepository({ database: repository })
      const run = await jobs.ready() ? await jobs.get(scope) : null
      const verified = run ? await readFinancialRevalidation(revalidationRepository ?? createFinancialRevalidationRepository(repository), scope) : null
      return { opportunityQuoteEvaluation: await evaluate({ results: withFinancialRevalidation(run?.cycle?.results, verified),
        reserve: () => reserveCredits(repository, 0, true) }) }
    } finally { active.delete(key) }
  }, { allowedMethods: ['POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'long-term-opportunity-quotes', env, ...options })
}

export const handler = createLongTermOpportunityQuotesHandler()
