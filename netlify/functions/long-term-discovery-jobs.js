import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'
import { createDurableDiscoveryRepository } from '../../lib/discovery/durableDiscoveryRepository.js'
import { discoveryConfigured, readDiscoveryApproval } from '../../lib/discovery/discoveryActivation.js'
import { DISCOVERY_CYCLE_SEC_BUDGET } from '../../lib/discovery/researchUniverse.js'
import { nextWeeklyDiscoveryTime, WEEKLY_DISCOVERY_FREQUENCY_HOURS } from '../../lib/discovery/recurringDiscoveryPolicy.js'
import { createFinancialRevalidationRepository } from '../../lib/discovery/financialRevalidationRepository.js'
import { createFinancialRevalidationService, readFinancialRevalidation } from '../../lib/discovery/financialRevalidationService.js'
import { FINANCIAL_REVALIDATION_SYMBOLS } from '../../lib/discovery/financialRevalidationContract.js'
import { isWeeklyDiscoveryConfigured, readWeeklyDiscoveryApproval } from '../../lib/discovery/recurringDiscoveryActivation.js'

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const error = (statusCode, code, message) => ({ ok: false, statusCode, error: { code, message } })

export function createLongTermDiscoveryJobsHandler({ env = process.env, clock = () => new Date().toISOString(), discoveryRepository, revalidationRepository, revalidationFundamentalService, ...options } = {}) {
  return createOrganizationAuthenticatedApiHandler(async ({ event, query, body, tenantContext, membership, user, repository }) => {
    if (!['owner', 'admin'].includes(membership.role) || tenantContext.teamWorkspaceId != null) return error(403, 'discovery_owner_required', 'Owner organization authority is required')
    if (Object.keys(query).some(key => key !== 'organizationId')) return error(400, 'discovery_invalid_parameters', 'custom discovery scope is not accepted')
    const now = clock()
    const configured = discoveryConfigured(env)
    const weeklyRecurring = isWeeklyDiscoveryConfigured(env)
    const approval = weeklyRecurring ? readWeeklyDiscoveryApproval(env, Date.parse(now)) : readDiscoveryApproval(env, Date.parse(now))
    const scope = { organizationId: tenantContext.organizationId, userId: user.id, teamWorkspaceId: null }
    const jobs = discoveryRepository ?? createDurableDiscoveryRepository({ database: repository })
    if (!configured && event.httpMethod === 'GET') return { mode: 'BROWSER', enabled: false, run: null }
    if (!await (weeklyRecurring ? jobs.readyRecurring() : jobs.ready())) return event.httpMethod === 'GET' ? { mode: 'DURABLE', enabled: false, schemaReady: false, run: null }
      : error(503, 'discovery_schema_unavailable', 'durable discovery schema is unavailable')
    const receipts = revalidationRepository ?? createFinancialRevalidationRepository(repository)
    if (event.httpMethod === 'GET') {
      const run = await jobs.get(scope)
      const runnerAuthorized = weeklyRecurring && Boolean(approval) && await jobs.weeklyAuthorization(scope, run?.runId, now)
      const nextExpected = runnerAuthorized && run?.schedule?.enabled && ['queued','running','completed'].includes(run.status) ? nextWeeklyDiscoveryTime(now) : null
      const notificationMonitoringAvailable = weeklyRecurring && membership.role === 'owner' && Boolean(await jobs.readyNotifications?.())
      return { mode: 'DURABLE', enabled: Boolean(approval), schemaReady: true,
        maxSecRequests: DISCOVERY_CYCLE_SEC_BUDGET, authorizationExpiresAt: approval?.expiresAt ?? null, run,
        ...(weeklyRecurring && membership.role === 'owner' ? { financialRevalidation: await readFinancialRevalidation(receipts, scope) } : {}),
        ...(weeklyRecurring ? { weeklyRecurring: true, runnerAuthorized, secBudgetAdjustmentAvailable: runnerAuthorized && membership.role === 'owner',
          nextExpectedExecution: nextExpected && Date.parse(nextExpected) < Date.parse(approval.expiresAt) ? nextExpected : null,
          notificationMonitoringAvailable, ...(notificationMonitoringAvailable ? { notificationMonitoring: await jobs.notificationStatus(scope) } : {}) } : {}) }
    }
    if (body.operation === 'revalidate-financial-evidence') {
      if (membership.role !== 'owner') return error(403, 'discovery_owner_required', 'Owner authority is required to revalidate financial evidence')
      if (!FINANCIAL_REVALIDATION_SYMBOLS.includes(body.symbol) || !Object.keys(body).every(key =>
        ['organizationId', 'operation', 'symbol'].includes(key))) return error(400, 'invalid_financial_revalidation', 'Choose a supported issuer')
      if (!weeklyRecurring) return error(503, 'discovery_approval_required', 'Shared SEC research authorization is unavailable')
      const run = await jobs.get(scope)
      const revalidate = createFinancialRevalidationService({ jobs, store: receipts, database: repository, approval, clock,
        userAgent: env.SEC_USER_AGENT, fundamentalService: revalidationFundamentalService })
      return { revalidation: await revalidate({ scope, run, symbol: body.symbol }),
        financialRevalidation: await readFinancialRevalidation(receipts, scope) }
    }
    if (['enable-notifications','disable-notifications'].includes(body.operation) && body.confirmed === true && uuid(body.runId)
      && Object.keys(body).every(key => ['organizationId','operation','runId','confirmed'].includes(key))) {
      if (membership.role !== 'owner') return error(403, 'discovery_owner_required', 'Owner authority is required to control investment notifications')
      if (!weeklyRecurring || !await jobs.readyNotifications?.() || (body.operation==='enable-notifications' && !approval)) return error(503, 'discovery_notifications_unavailable', 'Investment monitoring requires the qualified schema and active weekly approval')
      const notificationMonitoring = await jobs.controlNotifications({ scope, runId: body.runId, approval, operation: body.operation, ownerConfirmed: true })
      if (!notificationMonitoring) return error(409, 'discovery_notification_state_changed', 'Refresh discovery state and confirm active Owner authorization')
      return { notificationMonitoring, run: await jobs.get(scope) }
    }
    if (body.operation === 'authorize-sec-budget' && Object.keys(body).every(key => ['organizationId', 'operation', 'runId', 'confirmed', 'maxSecRequests'].includes(key))
      && body.confirmed === true && uuid(body.runId) && body.maxSecRequests === DISCOVERY_CYCLE_SEC_BUDGET) {
      if (membership.role !== 'owner') return error(403, 'discovery_owner_required', 'Owner authority is required to increase the shared SEC research budget')
      if (!weeklyRecurring || !approval) return error(503, 'discovery_approval_required', 'An active weekly discovery approval is required')
      const adjustment = await jobs.authorizeSecBudget({ scope, runId: body.runId, approval, maxSecRequests: body.maxSecRequests, ownerConfirmed: true })
      if (!adjustment) return error(409, 'discovery_sec_budget_unavailable', 'SEC budget adjustment requires a current restricted grant, available capacity and compatible provider limits')
      return { secBudgetAdjustment: adjustment, run: await jobs.get(scope) }
    }
    if (body.operation === 'start' && Object.keys(body).every(key => ['organizationId', 'operation', 'runId', 'expectedRunId', 'confirmed', 'maxSecRequests', 'frequencyHours'].includes(key))
      && body.confirmed === true && uuid(body.runId) && (body.expectedRunId === null || uuid(body.expectedRunId))
      && Number.isSafeInteger(body.maxSecRequests) && body.maxSecRequests >= 2 && body.maxSecRequests <= DISCOVERY_CYCLE_SEC_BUDGET
      && (body.frequencyHours === null || Number.isSafeInteger(body.frequencyHours) && body.frequencyHours >= 6 && body.frequencyHours <= 168)) {
      if (!approval) return error(503, 'discovery_approval_required', 'durable discovery is disabled or approval expired')
      if (weeklyRecurring && (body.maxSecRequests !== DISCOVERY_CYCLE_SEC_BUDGET || body.frequencyHours !== WEEKLY_DISCOVERY_FREQUENCY_HOURS))
        return error(400, 'discovery_weekly_limits_required', 'The weekly approval requires the fixed weekly schedule and SEC request ceiling.')
      const run = await jobs.start({ scope, approval, now, runId: body.runId, expectedRunId: body.expectedRunId,
        maxSecRequests: body.maxSecRequests, frequencyHours: body.frequencyHours, ownerConfirmed: true })
      if (run) return { run }
      return error(409, 'discovery_already_active', 'refresh the current discovery state')
    }
    if (['pause', 'resume', 'cancel', 'disable'].includes(body.operation) && uuid(body.runId)
      && Object.keys(body).every(key => ['organizationId', 'operation', 'runId'].includes(key))) {
      if (body.operation === 'resume' && !approval) return error(503, 'discovery_approval_required', 'durable discovery approval expired')
      const run = await jobs.control({ scope, runId: body.runId, operation: body.operation, now, approval, ...(weeklyRecurring ? { weeklyRecurring } : {}) })
      if (run) return { run }
      return error(409, 'discovery_state_changed', 'refresh the current discovery state')
    }
    return error(400, 'discovery_invalid_operation', 'confirm a supported discovery operation')
  }, { allowedMethods: ['GET', 'POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'long-term-discovery-jobs', env, ...options })
}

export const handler = createLongTermDiscoveryJobsHandler()
