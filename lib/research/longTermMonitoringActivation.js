import { createUserIdentityRepository } from '../auth/identityRepository.js'
import { ROLE_PERMISSIONS } from '../auth/authorizationService.js'
import { createOrganizationMembershipRepository, createOrganizationRepository } from '../auth/organizationRepository.js'
import { normalizeTenantContext } from '../auth/tenantIsolation.js'
import { normalizeLongTermMonitoringProviderAllowance } from './longTermMonitoringProviderBudget.js'
import { getLongTermMonitoringCheckTypes } from './longTermMonitoringSchedule.js'

export function readLongTermMonitoringApproval(env, now = Date.now()) {
  const raw = env?.ATLAS_LONG_TERM_MONITOR_APPROVAL
  if (typeof raw !== 'string' || raw.length > 2_048 || env.LIVE_BROKER_EXECUTION !== 'NEVER'
    || (env.TRADING_MODE ?? 'paper') !== 'paper') return null
  let approval
  try { approval = JSON.parse(raw) } catch { return null }
  if (approval?.enabled !== true || typeof approval.reference !== 'string' || !/^[\w.:-]{1,128}$/.test(approval.reference)
    || typeof approval.expiresAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(approval.expiresAt)
    || !(Date.parse(approval.expiresAt) > now)) return null
  const allowance = normalizeLongTermMonitoringProviderAllowance(approval.providerAllowance)
  if (!allowance || getLongTermMonitoringCheckTypes(allowance).length === 0
    || (allowance.quotesPerMinute > 0 && !env.TWELVEDATA_API_KEY)
    || (allowance.secPerMinute > 0 && !env.SEC_USER_AGENT)) return null
  return { reference: approval.reference, expiresAt: approval.expiresAt, providerAllowance: allowance }
}

export function createLongTermOrganizationOwnerAuthorityResolver({ repository, approval, clock = () => new Date().toISOString() } = {}) {
  const organizations = createOrganizationRepository({ database: repository })
  const memberships = createOrganizationMembershipRepository({ database: repository })
  const users = createUserIdentityRepository({ database: repository })
  return async (scope) => {
    if (!(Date.parse(approval?.expiresAt) > Date.parse(clock())) || !scope?.organizationId || scope.teamWorkspaceId != null
      || typeof scope.userId !== 'string' || !scope.userId.startsWith('netlify-identity:')) return null
    const organization = await organizations.getOrganization(scope.organizationId)
    if (organization?.id !== scope.organizationId || organization.status !== 'active') return null
    const membership = await memberships.getMembership(scope.organizationId, scope.userId)
    if (membership?.organizationId !== scope.organizationId || membership.userId !== scope.userId || membership.status !== 'active' || membership.revokedAt
      || !['owner', 'admin'].includes(membership.role)) return null
    const user = await users.findByProviderSubject('netlify-identity', scope.userId.slice('netlify-identity:'.length))
    if (user?.id !== scope.userId || !ROLE_PERMISSIONS[user.role]?.includes('dashboard.read')) return null
    return { tenantContext: normalizeTenantContext({ organizationMembership: membership, user }), user, role: membership.role }
  }
}

export function createLongTermMonitoringAuthorityResolver(options = {}) {
  const resolveOwner = createLongTermOrganizationOwnerAuthorityResolver(options)
  return scope => scope?.accountId === 'fidelity-roth-ira' && scope.decisionDomain === 'LONG_TERM_INVESTMENT'
    ? resolveOwner(scope) : null
}
