import { createHash } from 'node:crypto'
import { AppError } from '../../lib/errors/appError.js'
import { createInvestmentAccountContextRepository } from '../../lib/investment/investmentAccountContextRepository.js'
import { LONG_TERM_HOLDING_ALERT_PREFIXES } from '../../lib/investment/investmentWorkflow.js'
import { createLongTermDecisionComposer, createLongTermQuoteReader, readCompanionMarks } from '../../lib/intelligence/longTermDecisionComposer.js'
import { requiredPortfolioHoldings } from '../../lib/intelligence/longTermPortfolioPricing.js'
import { getLongTermCompanyProviderIdentity } from '../../lib/intelligence/longTermDecisionIntelligence.js'
import { createMarketDataService } from '../../lib/market/marketDataService.js'
import { supportsLongTermFundAllocation } from '../../lib/research/fundEvidenceRegistry.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { getSupportedFundamentalIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'
import { createInvestmentThesisRepository } from '../../lib/research/investmentThesisRepository.js'
import { buildCompanyConcentrationMonitor, buildCompanyValuationMonitor, buildFundamentalEvidenceGap,
  buildLongTermFundamentalMonitor, buildVtiAllocationMonitor } from '../../lib/research/longTermFundamentalMonitor.js'
import { getValuationAssumptions } from '../../lib/research/valuationAssumptions.js'
import { buildValuationAnalysis } from '../../lib/research/valuationEngine.js'
import { createLongTermMonitoringScheduleRepository, getLongTermMonitoringCheckTypes, runLongTermHoldingMonitorBatch } from '../../lib/research/longTermMonitoringSchedule.js'
import { createLongTermMonitoringProviderBudget, recordLongTermSecCooldown } from '../../lib/research/longTermMonitoringProviderBudget.js'
import { readLongTermMonitoringApproval } from '../../lib/research/longTermMonitoringActivation.js'
import { createInAppNotification, createInAppNotificationRepository } from '../../lib/system/inAppNotificationService.js'
import { createNotificationPreferenceRepository } from '../../lib/system/notificationPreferenceService.js'
import { requireSymbol } from '../../lib/workspace/validators.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

const ACCOUNT_ID = 'fidelity-roth-ira'
const DECISION_DOMAIN = 'LONG_TERM_INVESTMENT'

export function createLongTermHoldingMonitor({ fundamentalService = createFundamentalEvidenceService(), accountContextRepository,
  thesisRepository, notificationRepository, preferenceRepository, marketDataService, clock = () => new Date().toISOString(),
  env = process.env, recordSecCooldown = recordLongTermSecCooldown } = {}) {
  const quotes = marketDataService ?? createMarketDataService({ finnhubApiKey: env.FINNHUB_API_KEY, twelveDataApiKey: env.TWELVEDATA_API_KEY })
  const compose = createLongTermDecisionComposer({ clock, marketDataService: quotes })
  return async ({ symbol, checkType, tenantContext, user, repository, mode = 'manual', checkDelivery }) => {
    const concentrationCheck = checkType === 'concentration'
    const valuationCheck = checkType === 'valuation'
    const vtiCheck = supportsLongTermFundAllocation(symbol)
    const issuer = getSupportedFundamentalIdentity(symbol)
    const allocationCheck = vtiCheck || concentrationCheck
    const assumptions = valuationCheck ? getValuationAssumptions(symbol) : null
    if ((!issuer && (!vtiCheck || concentrationCheck)) || (valuationCheck && (!issuer || !assumptions || assumptions.researchOnly))) return { ok: false, statusCode: 400,
      error: { code: 'unsupported_fundamental_monitor_issuer', message: 'this issuer is unavailable for the selected check' } }
    const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId,
      userId: tenantContext.userId ?? user.id, accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN }
    const accounts = accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })
    const record = await accounts.getLatest({ scope })
    const snapshot = record?.payload?.snapshot
    if (snapshot?.decisionDomain !== DECISION_DOMAIN || snapshot?.accountId !== ACCOUNT_ID
      || snapshot?.evidenceClassification !== 'OWNER_REPORTED_UNVERIFIED'
      || !Array.isArray(snapshot.holdings)
      || !snapshot.holdings.some((holding) => holding?.symbol === symbol && Number.isFinite(holding.quantity) && holding.quantity > 0)
      || ((allocationCheck || valuationCheck) && (typeof record.id !== 'string' || !record.id))) {
      return { ok: false, statusCode: 422, error: { code: 'fundamental_monitor_holding_required', message: 'a scoped Owner-reported Roth IRA holding is required' } }
    }
    async function pauseProviderIfLimited(...evidence) {
      if (mode !== 'scheduled') return false
      const limited = evidence.filter(item => item?.issues?.some(issue => ['sec_rate_limited', 'sec_rate_limited_without_retry', 'sec_timeout'].includes(issue)))
      if (!limited.length) return false
      const seconds = Math.max(60, ...limited.map(item => Number.isSafeInteger(item.retryAfterSeconds) ? item.retryAfterSeconds : 0))
      // Shared budget is already reserved. Keep the reservation, never retry,
      // and record the provider cooldown for other scheduled workers.
      try { return !(await recordSecCooldown(repository, seconds)) } catch { return true }
    }
    const cooldownFailure = { ok: false, statusCode: 503, providerCooldownFailed: true,
      error: { code: 'monitor_provider_cooldown_unavailable', message: 'Shared SEC cooldown could not be recorded.' } }
    let monitoring
    if (vtiCheck) {
      const { intelligence } = await compose({ symbol, scope, repository, accountRecord: record, includePortfolioPricing: true })
      monitoring = buildVtiAllocationMonitor(intelligence)
    } else if (valuationCheck) {
      const providerIdentity = getLongTermCompanyProviderIdentity(symbol)
      const input = { symbol, snapshot, issuer }
      monitoring = buildCompanyValuationMonitor({ ...input, generatedAt: clock() })
      if (monitoring.fundamentalsRequired) {
        const packet = await fundamentalService.read(symbol) ?? null
        if (await pauseProviderIfLimited(packet)) return cooldownFailure
        const valuation = buildValuationAnalysis({ packet, assumptions })
        monitoring = buildCompanyValuationMonitor({ ...input, packet, valuation, generatedAt: clock() })
        if (monitoring.quoteRequired) {
          const quote = await quotes.getQuote(symbol, { providerIdentity, strictResearchQuote: true })
          monitoring = buildCompanyValuationMonitor({ ...input, packet, valuation, quote: quote ?? null, generatedAt: clock() })
        }
      }
    } else if (concentrationCheck) {
      const readQuote = createLongTermQuoteReader({ marketDataService: quotes, clock })
      monitoring = buildCompanyConcentrationMonitor({ symbol, snapshot, generatedAt: clock() })
      if (monitoring.quoteRequired) {
        const quote = await readQuote(symbol)
        monitoring = buildCompanyConcentrationMonitor({ symbol, snapshot, quote: quote ?? null, generatedAt: clock() })
        if (monitoring.portfolioQuoteRequired) {
          const portfolioMarks = await readCompanionMarks(requiredPortfolioHoldings(symbol, snapshot.holdings), readQuote, clock)
          monitoring = buildCompanyConcentrationMonitor({ symbol, snapshot, quote, portfolioMarks, generatedAt: clock() })
        }
      }
    } else {
      const theses = thesisRepository ?? createInvestmentThesisRepository({ database: repository })
      const [reviewedVersion] = await theses.listVersionHistory({ symbol, scope, limit: 1 })
      const research = reviewedVersion?.payload?.thesis?.exitRule ? await fundamentalService.readResearchEvidence(symbol)
        : { fundamentalEvidence: await fundamentalService.read(symbol), filingDocumentEvidence: null }
      const evidence = research.fundamentalEvidence
      if (await pauseProviderIfLimited(evidence, research.filingDocumentEvidence)) return cooldownFailure
      const packet = evidence?.symbol === symbol && evidence?.issuer?.cik === issuer.cik ? evidence : null
      monitoring = buildLongTermFundamentalMonitor({ packet, filingEvidence: research.filingDocumentEvidence, reviewedVersion, generatedAt: clock() })
      const evidenceGap = !monitoring.event && buildFundamentalEvidenceGap(packet, issuer)
      if (evidenceGap) monitoring = { ...monitoring, symbol, evidenceGap }
    }
    const evidenceGap = monitoring.evidenceGap
    const event = monitoring.event ?? (typeof record.id === 'string' && record.id ? evidenceGap : null)
    if (mode === 'scheduled') monitoring = { ...monitoring, boundaries: { ...monitoring.boundaries, manualCheck: false } }
    if (!event) return { monitoring, notificationStatus: 'NO_NOTIFICATION', manualCheck: mode === 'manual' }
    const notifications = notificationRepository ?? createInAppNotificationRepository({ database: repository })
    const preferences = preferenceRepository ?? createNotificationPreferenceRepository({ database: repository })
    const sourceId = allocationCheck || evidenceGap ? record.id : event.accessionNumber
    const reference = evidenceGap ? { snapshotId: sourceId, source: evidenceGap.source }
      : allocationCheck ? { snapshotId: sourceId }
        : valuationCheck ? { snapshotId: record.id, accessionNumber: sourceId, model: monitoring.valuationReview.assumptionProfileVersion }
          : { accessionNumber: sourceId }
    const digest = createHash('sha256').update(JSON.stringify({ ...scope, symbol, eventType: event.kind, ...reference })).digest('hex')
    const prefix = allocationCheck ? LONG_TERM_HOLDING_ALERT_PREFIXES.allocation : LONG_TERM_HOLDING_ALERT_PREFIXES.fundamental
    const quoteMessage = allocationCheck || valuationCheck
      ? `${event.reasons[0]} Quote USD ${monitoring.price.value} at ${monitoring.price.asOf} (${monitoring.price.source}).`
      : event.reasons.join(' ')
    const companions = monitoring.portfolioPricing?.positions?.map(({ mark }) => mark) ?? (monitoring.companion?.mark ? [monitoring.companion.mark] : [])
    const message = [quoteMessage, ...companions.map((mark) => `${mark.symbol} quote USD ${mark.value} at ${mark.asOf} (${mark.source}).`)].join(' ')
    const notificationPreferences = await preferences.getPreferences(user.id)
    if (mode === 'scheduled' && !(await checkDelivery?.())) return { monitoring, notificationStatus: 'suppressed', manualCheck: false }
    const notification = await createInAppNotification({ notification: {
      id: prefix + digest.slice(0, 32), tenantContext, userId: user.id, category: 'strategy research',
      severity: event.severity, title: concentrationCheck ? symbol + ' concentration above limit'
        : valuationCheck ? symbol + ' modeled valuation range needs review'
          : vtiCheck ? (monitoring.status === 'BELOW_TARGET' ? 'VTI allocation below target' : 'VTI allocation above target')
            : evidenceGap ? symbol + ' SEC evidence gap'
              : event.kind === 'ANNUAL_DILUTED_SHARE_COUNT_INCREASE' ? symbol + ' diluted share count needs review'
                : event.kind === 'ANNUAL_FINANCIAL_IMPROVEMENT' ? symbol + ' annual financial improvement needs review'
                : symbol + ' fundamental evidence needs review', message,
      sourceEventReference: { eventType: event.kind, id: sourceId }, createdAt: monitoring.asOf,
    }, preferences: notificationPreferences }, { repository: notifications, emitEvent: false, now: new Date(monitoring.asOf) })
    return { monitoring, notificationStatus: notification.status, manualCheck: mode === 'manual' }
  }
}

export function createLongTermFundamentalMonitorHandler(options = {}) {
  const monitor = createLongTermHoldingMonitor(options)
  return createOrganizationAuthenticatedApiHandler(async ({ event, query, body, tenantContext, user, membership, repository }) => {
    if (!['owner', 'admin'].includes(membership.role)) throw new AppError('fundamental_monitor_forbidden',
      'Fundamental monitoring requires Owner authority.', { statusCode: 403, publicMessage: 'forbidden' })
    if (event.httpMethod === 'GET' || Object.hasOwn(body, 'scheduleOperation')) {
      const schedules = options.monitoringSchedules ?? createLongTermMonitoringScheduleRepository({ database: repository })
      const now = options.clock?.() ?? new Date().toISOString()
      const approval = readLongTermMonitoringApproval(options.env ?? process.env, Date.parse(now))
      const enrollmentEnabled = options.schedulingEnabled ?? Boolean(approval)
      const enrollableCheckTypes = enrollmentEnabled === true ? getLongTermMonitoringCheckTypes(approval?.providerAllowance) : []
      const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId,
        userId: user.id, accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN }
      if (event.httpMethod === 'GET') {
        if (Object.keys(query).some((key) => key !== 'organizationId') || Object.keys(body).length) return { ok: false, statusCode: 400,
          error: { code: 'invalid_monitor_schedule_parameters', message: 'custom schedule scope is not accepted' } }
        const saved = await schedules.list({ scope })
        if (!Array.isArray(saved)) return { ok: false, statusCode: 503,
          error: { code: 'monitor_schedule_persistence_unavailable', message: 'monitoring schedules are unavailable' } }
        return { schedules: saved, enrollmentEnabled: enrollmentEnabled === true, enrollableCheckTypes, cadence: 'DAILY',
          accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN, readOnly: true }
      }
      if (body.scheduleOperation === 'withdraw' && Object.keys(body).every((key) => ['organizationId', 'scheduleOperation', 'scheduleId'].includes(key))
        && typeof body.scheduleId === 'string' && /^long-term-monitor-[a-f0-9]{32}$/.test(body.scheduleId)) {
        return { withdrawn: await schedules.withdraw({ id: body.scheduleId, scope, now }) }
      }
      if (enrollmentEnabled !== true) return { ok: false, statusCode: 503, error: { code: 'monitor_scheduling_disabled', message: 'scheduled monitoring is unavailable' } }
      if (body.scheduleOperation === 'enroll' && Object.keys(body).every((key) => ['organizationId', 'scheduleOperation', 'symbol', 'checkType', 'scheduleConfirmed'].includes(key))
        && body.scheduleConfirmed === true) {
        if (!enrollableCheckTypes.includes(body.checkType)) return { ok: false, statusCode: 422,
          error: { code: 'monitor_schedule_capacity_unavailable', message: 'this daily check is outside the approved provider allowance' } }
        const input = requireSymbol(body.symbol)
        if (!input.ok) return input
        const accounts = options.accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })
        const record = await accounts.getLatest({ scope })
        const snapshot = record?.payload?.snapshot
        if (snapshot?.accountId !== ACCOUNT_ID || snapshot.decisionDomain !== DECISION_DOMAIN
          || snapshot.evidenceClassification !== 'OWNER_REPORTED_UNVERIFIED'
          || !Array.isArray(snapshot.holdings) || !snapshot.holdings.some((row) => row?.symbol === input.symbol && row.quantity > 0)) {
          return { ok: false, statusCode: 422, error: { code: 'fundamental_monitor_holding_required', message: 'a scoped Owner-reported Roth IRA holding is required' } }
        }
        const schedule = await schedules.enroll({ scope, symbol: input.symbol, checkType: body.checkType, ownerConfirmed: true, now })
        if (schedule) return { scheduleId: schedule.id, cadence: 'DAILY', pendingFirstRun: true }
      }
      return { ok: false, statusCode: 400, error: { code: 'invalid_monitor_schedule', message: 'confirm a supported schedule operation' } }
    }
    if (Object.keys(body).some((key) => !['organizationId', 'symbol', 'checkConfirmed', 'checkType'].includes(key)) || body.checkConfirmed !== true
      || (Object.hasOwn(body, 'checkType') && !['concentration', 'valuation'].includes(body.checkType))) {
      return { ok: false, statusCode: 400, error: { code: 'fundamental_manual_check_required', message: 'confirm an explicit symbol-specific holding check' } }
    }
    const input = requireSymbol(body.symbol)
    if (!input.ok) return input
    return monitor({ symbol: input.symbol, checkType: body.checkType, tenantContext, user, repository })
  }, { allowedMethods: ['GET', 'POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'long-term-fundamental-monitor', ...options })
}

export function createLongTermHoldingMonitoringWorker(options = {}) {
  const monitor = createLongTermHoldingMonitor(options)
  const schedules = options.monitoringSchedules ?? createLongTermMonitoringScheduleRepository({ database: options.repository })
  const reserveProviderCapacity = options.reserveProviderCapacity ?? createLongTermMonitoringProviderBudget({
    database: options.repository, allowance: options.providerAllowance,
  })
  return () => runLongTermHoldingMonitorBatch({ enabled: options.schedulingEnabled, schedules, monitor,
    resolveAuthority: options.resolveAuthority, reserveProviderCapacity, repository: options.repository, clock: options.clock })
}

export const handler = createLongTermFundamentalMonitorHandler()
