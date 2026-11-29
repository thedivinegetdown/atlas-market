import { getFundamentalIdentity } from '../../lib/market/longTermWatchlist.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { requireSymbol } from '../../lib/workspace/validators.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

let service
export function createFundamentalEvidenceHandler({ serviceFactory = () => (service ??= createFundamentalEvidenceService()), ...options } = {}) {
  return createOrganizationAuthenticatedApiHandler(async ({ query }) => {
    const allowed = ['symbol', 'organizationId']
    if (Object.keys(query).some((key) => !allowed.includes(key))) {
      return { ok: false, statusCode: 400, error: { code: 'unsupported_fundamental_parameters', message: 'custom fundamental evidence inputs are not accepted' } }
    }
    const validation = requireSymbol(query.symbol)
    if (!validation.ok) return validation
    if (!getFundamentalIdentity(validation.symbol)) {
      return { ok: false, statusCode: 400, error: { code: 'fundamental_issuer_unsupported', message: 'fundamental evidence is not available for this issuer' } }
    }
    return { fundamentalEvidence: await serviceFactory().read(validation.symbol), readOnly: true, governedTradingAuthority: false }
  }, { ...options, allowedMethods: ['GET'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'fundamental-evidence' })
}

export const handler = createFundamentalEvidenceHandler()
