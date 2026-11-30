import { createHash } from 'node:crypto'
import { AppError } from '../../lib/errors/appError.js'
import { createInvestmentAccountContextRepository } from '../../lib/investment/investmentAccountContextRepository.js'
import { LONG_TERM_HOLDING_ALERT_PREFIXES } from '../../lib/investment/investmentWorkflow.js'
import { createLongTermDecisionComposer } from '../../lib/intelligence/longTermDecisionComposer.js'
import { getLongTermCompanyProviderIdentity } from '../../lib/intelligence/longTermDecisionIntelligence.js'
import { captureLongTermBenchmark } from '../../lib/intelligence/longTermRecommendationBenchmark.js'
import { createMarketDataService } from '../../lib/market/marketDataService.js'
import { supportsLongTermFundAllocation } from '../../lib/research/fundEvidenceRegistry.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { getSupportedFundamentalIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'
import { createInvestmentThesisRepository } from '../../lib/research/investmentThesisRepository.js'
import { buildCompanyConcentrationMonitor, buildCompanyValuationMonitor, buildFundamentalEvidenceGap,
  buildLongTermFundamentalMonitor, buildVtiAllocationMonitor } from '../../lib/research/longTermFundamentalMonitor.js'
import { getValuationAssumptions } from '../../lib/research/valuationAssumptions.js'
import { buildValuationAnalysis } from '../../lib/research/valuationEngine.js'
import { createInAppNotification, createInAppNotificationRepository } from '../../lib/system/inAppNotificationService.js'
import { createNotificationPreferenceRepository } from '../../lib/system/notificationPreferenceService.js'
import { requireSymbol } from '../../lib/workspace/validators.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

const ACCOUNT_ID = 'fidelity-roth-ira'
const DECISION_DOMAIN = 'LONG_TERM_INVESTMENT'

export function createLongTermFundamentalMonitorHandler({ fundamentalService = createFundamentalEvidenceService(), accountContextRepository,
  thesisRepository, notificationRepository, preferenceRepository, marketDataService, clock = () => new Date().toISOString(),
  env = process.env, ...options } = {}) {
  const quotes = marketDataService ?? createMarketDataService({ finnhubApiKey: env.FINNHUB_API_KEY, twelveDataApiKey: env.TWELVEDATA_API_KEY })
  const compose = createLongTermDecisionComposer({ clock, marketDataService: quotes })
  return createOrganizationAuthenticatedApiHandler(async ({ body, tenantContext, user, membership, repository }) => {
    if (!['owner', 'admin'].includes(membership.role)) throw new AppError('fundamental_monitor_forbidden',
      'Fundamental monitoring requires Owner authority.', { statusCode: 403, publicMessage: 'forbidden' })
    if (Object.keys(body).some((key) => !['organizationId', 'symbol', 'checkConfirmed', 'checkType'].includes(key)) || body.checkConfirmed !== true
      || (Object.hasOwn(body, 'checkType') && !['concentration', 'valuation'].includes(body.checkType))) {
      return { ok: false, statusCode: 400, error: { code: 'fundamental_manual_check_required', message: 'confirm an explicit symbol-specific holding check' } }
    }
    const input = requireSymbol(body.symbol)
    if (!input.ok) return input
    const symbol = input.symbol
    const concentrationCheck = body.checkType === 'concentration'
    const valuationCheck = body.checkType === 'valuation'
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
    let monitoring
    if (vtiCheck) {
      const { intelligence } = await compose({ symbol, scope, repository, accountRecord: record })
      monitoring = buildVtiAllocationMonitor(intelligence)
    } else if (valuationCheck) {
      const providerIdentity = getLongTermCompanyProviderIdentity(symbol)
      const input = { symbol, snapshot, issuer }
      monitoring = buildCompanyValuationMonitor({ ...input, generatedAt: clock() })
      if (monitoring.fundamentalsRequired) {
        const packet = await fundamentalService.read(symbol) ?? null
        const valuation = buildValuationAnalysis({ packet, assumptions })
        monitoring = buildCompanyValuationMonitor({ ...input, packet, valuation, generatedAt: clock() })
        if (monitoring.quoteRequired) {
          const quote = await quotes.getQuote(symbol, { providerIdentity })
          monitoring = buildCompanyValuationMonitor({ ...input, packet, valuation, quote: quote ?? null, generatedAt: clock() })
        }
      }
    } else if (concentrationCheck) {
      const providerIdentity = getLongTermCompanyProviderIdentity(symbol)
      monitoring = buildCompanyConcentrationMonitor({ symbol, snapshot, generatedAt: clock() })
      if (monitoring.quoteRequired) {
        const quote = await quotes.getQuote(symbol, { providerIdentity })
        monitoring = buildCompanyConcentrationMonitor({ symbol, snapshot, quote: quote ?? null, generatedAt: clock() })
        if (monitoring.portfolioQuoteRequired) {
          const portfolioMark = await captureLongTermBenchmark({ marketDataService: quotes, targetPrice: monitoring.price, clock })
          monitoring = buildCompanyConcentrationMonitor({ symbol, snapshot, quote, portfolioMark, generatedAt: clock() })
        }
      }
    } else {
      const theses = thesisRepository ?? createInvestmentThesisRepository({ database: repository })
      const [reviewedVersion] = await theses.listVersionHistory({ symbol, scope, limit: 1 })
      const research = reviewedVersion?.payload?.thesis?.exitRule ? await fundamentalService.readResearchEvidence(symbol)
        : { fundamentalEvidence: await fundamentalService.read(symbol), filingDocumentEvidence: null }
      const evidence = research.fundamentalEvidence
      const packet = evidence?.symbol === symbol && evidence?.issuer?.cik === issuer.cik ? evidence : null
      monitoring = buildLongTermFundamentalMonitor({ packet, filingEvidence: research.filingDocumentEvidence, reviewedVersion, generatedAt: clock() })
      const evidenceGap = !monitoring.event && buildFundamentalEvidenceGap(packet, issuer)
      if (evidenceGap) monitoring = { ...monitoring, symbol, evidenceGap }
    }
    const evidenceGap = monitoring.evidenceGap
    const event = monitoring.event ?? (typeof record.id === 'string' && record.id ? evidenceGap : null)
    if (!event) return { monitoring, notificationStatus: 'NO_NOTIFICATION', manualCheck: true }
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
    const companion = monitoring.companion?.mark
    const message = companion ? `${quoteMessage} VTI quote USD ${companion.value} at ${companion.asOf} (${companion.source}).` : quoteMessage
    const notification = await createInAppNotification({ notification: {
      id: prefix + digest.slice(0, 32), tenantContext, userId: user.id, category: 'strategy research',
      severity: event.severity, title: concentrationCheck ? symbol + ' concentration above limit'
        : valuationCheck ? symbol + ' modeled valuation range needs review'
          : vtiCheck ? 'VTI allocation above target'
            : evidenceGap ? symbol + ' SEC evidence gap'
              : event.kind === 'ANNUAL_DILUTED_SHARE_COUNT_INCREASE' ? symbol + ' diluted share count needs review'
                : symbol + ' fundamental evidence needs review', message,
      sourceEventReference: { eventType: event.kind, id: sourceId }, createdAt: monitoring.asOf,
    }, preferences: await preferences.getPreferences(user.id) }, { repository: notifications, emitEvent: false, now: new Date(monitoring.asOf) })
    return { monitoring, notificationStatus: notification.status, manualCheck: true }
  }, { allowedMethods: ['POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'long-term-fundamental-monitor', env, ...options })
}

export const handler = createLongTermFundamentalMonitorHandler()
