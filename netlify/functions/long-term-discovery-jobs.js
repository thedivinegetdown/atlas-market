import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'
import { createDurableDiscoveryRepository } from '../../lib/discovery/durableDiscoveryRepository.js'
import { discoveryConfigured, readDiscoveryApproval } from '../../lib/discovery/discoveryActivation.js'
import { DISCOVERY_CYCLE_SEC_BUDGET } from '../../lib/discovery/researchUniverse.js'

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const error = (statusCode, code, message) => ({ ok: false, statusCode, error: { code, message } })

export function createLongTermDiscoveryJobsHandler({ env = process.env, clock = () => new Date().toISOString(), discoveryRepository, ...options } = {}) {
  return createOrganizationAuthenticatedApiHandler(async ({ event, query, body, tenantContext, membership, user, repository }) => {
    if (!['owner', 'admin'].includes(membership.role) || tenantContext.teamWorkspaceId != null) return error(403, 'discovery_owner_required', 'Owner organization authority is required')
    if (Object.keys(query).some(key => key !== 'organizationId')) return error(400, 'discovery_invalid_parameters', 'custom discovery scope is not accepted')
    const now = clock()
    const configured = discoveryConfigured(env)
    const approval = readDiscoveryApproval(env, Date.parse(now))
    const scope = { organizationId: tenantContext.organizationId, userId: user.id, teamWorkspaceId: null }
    const jobs = discoveryRepository ?? createDurableDiscoveryRepository({ database: repository })
    if (!configured && event.httpMethod === 'GET') return { mode: 'BROWSER', enabled: false, run: null }
    if (!await jobs.ready()) return event.httpMethod === 'GET' ? { mode: 'DURABLE', enabled: false, schemaReady: false, run: null }
      : error(503, 'discovery_schema_unavailable', 'durable discovery schema is unavailable')
    if (event.httpMethod === 'GET') return { mode: 'DURABLE', enabled: Boolean(approval), schemaReady: true,
      maxSecRequests: DISCOVERY_CYCLE_SEC_BUDGET, authorizationExpiresAt: approval?.expiresAt ?? null, run: await jobs.get(scope) }
    if (body.operation === 'start' && Object.keys(body).every(key => ['organizationId', 'operation', 'runId', 'expectedRunId', 'confirmed', 'maxSecRequests', 'frequencyHours'].includes(key))
      && body.confirmed === true && uuid(body.runId) && (body.expectedRunId === null || uuid(body.expectedRunId))
      && Number.isSafeInteger(body.maxSecRequests) && body.maxSecRequests >= 2 && body.maxSecRequests <= DISCOVERY_CYCLE_SEC_BUDGET
      && (body.frequencyHours === null || Number.isSafeInteger(body.frequencyHours) && body.frequencyHours >= 6 && body.frequencyHours <= 168)) {
      if (!approval) return error(503, 'discovery_approval_required', 'durable discovery is disabled or approval expired')
      const run = await jobs.start({ scope, approval, now, runId: body.runId, expectedRunId: body.expectedRunId,
        maxSecRequests: body.maxSecRequests, frequencyHours: body.frequencyHours, ownerConfirmed: true })
      if (run) return { run }
      return error(409, 'discovery_already_active', 'refresh the current discovery state')
    }
    if (['pause', 'resume', 'cancel', 'disable'].includes(body.operation) && uuid(body.runId)
      && Object.keys(body).every(key => ['organizationId', 'operation', 'runId'].includes(key))) {
      if (body.operation === 'resume' && !approval) return error(503, 'discovery_approval_required', 'durable discovery approval expired')
      const run = await jobs.control({ scope, runId: body.runId, operation: body.operation, now, approval })
      if (run) return { run }
      return error(409, 'discovery_state_changed', 'refresh the current discovery state')
    }
    return error(400, 'discovery_invalid_operation', 'confirm a supported discovery operation')
  }, { allowedMethods: ['GET', 'POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'long-term-discovery-jobs', env, ...options })
}

export const handler = createLongTermDiscoveryJobsHandler()
