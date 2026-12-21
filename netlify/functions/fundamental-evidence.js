import { getFundamentalResearchIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { requireSymbol } from '../../lib/workspace/validators.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

let service
export function createFundamentalEvidenceHandler({ serviceFactory = () => (service ??= createFundamentalEvidenceService()), ...options } = {}) {
  return createOrganizationAuthenticatedApiHandler(async ({ query }) => {
    const allowed = ['symbol', 'organizationId', 'includeQuarterly']
    if (Object.keys(query).some((key) => !allowed.includes(key)) || (query.includeQuarterly != null && !['true', 'false'].includes(query.includeQuarterly))) {
      return { ok: false, statusCode: 400, error: { code: 'unsupported_fundamental_parameters', message: 'custom fundamental evidence inputs are not accepted' } }
    }
    const validation = requireSymbol(query.symbol)
    if (!validation.ok) return validation
    if (!getFundamentalResearchIdentity(validation.symbol)) {
      return { ok: false, statusCode: 400, error: { code: 'fundamental_issuer_unsupported', message: 'fundamental evidence is not available for this issuer' } }
    }
    const evidenceService = serviceFactory()
    const evidence = typeof evidenceService.readResearchEvidence === 'function'
      ? await evidenceService.readResearchEvidence(validation.symbol, { includeQuarterly: query.includeQuarterly === 'true' })
      : { fundamentalEvidence: await evidenceService.read(validation.symbol), filingDocumentEvidence: null }
    return { ...evidence, readOnly: true, recommendationAuthority: false, governedTradingAuthority: false }
  }, { ...options, allowedMethods: ['GET'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'fundamental-evidence' })
}

export const handler = createFundamentalEvidenceHandler()
