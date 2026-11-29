import { createHash } from 'node:crypto'
import { AppError } from '../../lib/errors/appError.js'
import { createInvestmentAccountContextRepository } from '../../lib/investment/investmentAccountContextRepository.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { getSupportedFundamentalIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'
import { createInvestmentThesisRepository } from '../../lib/research/investmentThesisRepository.js'
import { buildLongTermFundamentalMonitor } from '../../lib/research/longTermFundamentalMonitor.js'
import { createInAppNotification, createInAppNotificationRepository } from '../../lib/system/inAppNotificationService.js'
import { createNotificationPreferenceRepository } from '../../lib/system/notificationPreferenceService.js'
import { requireSymbol } from '../../lib/workspace/validators.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

const ACCOUNT_ID = 'fidelity-roth-ira'
const DECISION_DOMAIN = 'LONG_TERM_INVESTMENT'

export function createLongTermFundamentalMonitorHandler({ fundamentalService = createFundamentalEvidenceService(), accountContextRepository,
  thesisRepository, notificationRepository, preferenceRepository, clock = () => new Date().toISOString(), ...options } = {}) {
  return createOrganizationAuthenticatedApiHandler(async ({ body, tenantContext, user, membership, repository }) => {
    if (!['owner', 'admin'].includes(membership.role)) throw new AppError('fundamental_monitor_forbidden',
      'Fundamental monitoring requires Owner authority.', { statusCode: 403, publicMessage: 'forbidden' })
    if (Object.keys(body).some((key) => !['organizationId', 'symbol', 'checkConfirmed'].includes(key)) || body.checkConfirmed !== true) {
      return { ok: false, statusCode: 400, error: { code: 'fundamental_manual_check_required', message: 'confirm an explicit symbol-specific fundamental check' } }
    }
    const input = requireSymbol(body.symbol)
    if (!input.ok) return input
    const symbol = input.symbol
    if (!getSupportedFundamentalIdentity(symbol)) return { ok: false, statusCode: 400,
      error: { code: 'unsupported_fundamental_monitor_issuer', message: 'this issuer is unavailable for fundamental monitoring' } }
    const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId,
      userId: tenantContext.userId ?? user.id, accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN }
    const accounts = accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })
    const record = await accounts.getLatest({ scope })
    const snapshot = record?.payload?.snapshot
    if (snapshot?.decisionDomain !== DECISION_DOMAIN || snapshot?.accountId !== ACCOUNT_ID
      || snapshot?.evidenceClassification !== 'OWNER_REPORTED_UNVERIFIED'
      || !snapshot.holdings?.some((holding) => holding.symbol === symbol && Number.isFinite(holding.quantity) && holding.quantity > 0)) {
      return { ok: false, statusCode: 422, error: { code: 'fundamental_monitor_holding_required', message: 'a scoped Owner-reported Roth IRA holding is required' } }
    }
    const theses = thesisRepository ?? createInvestmentThesisRepository({ database: repository })
    const [reviewedVersion] = await theses.listVersionHistory({ symbol, scope, limit: 1 })
    const research = reviewedVersion?.payload?.thesis?.exitRule ? await fundamentalService.readResearchEvidence(symbol)
      : { fundamentalEvidence: await fundamentalService.read(symbol), filingDocumentEvidence: null }
    const generatedAt = clock()
    const packet = research.fundamentalEvidence?.symbol === symbol ? research.fundamentalEvidence : null
    const monitoring = buildLongTermFundamentalMonitor({ packet, filingEvidence: research.filingDocumentEvidence, reviewedVersion, generatedAt })
    const event = monitoring.event
    if (!event) return { monitoring, notificationStatus: 'NO_NOTIFICATION', manualCheck: true }
    const notifications = notificationRepository ?? createInAppNotificationRepository({ database: repository })
    const preferences = preferenceRepository ?? createNotificationPreferenceRepository({ database: repository })
    const digest = createHash('sha256').update(JSON.stringify({ ...scope, symbol, eventType: event.kind, accessionNumber: event.accessionNumber })).digest('hex')
    const notification = await createInAppNotification({ notification: {
      id: 'long-term-fundamental-' + digest.slice(0, 32), tenantContext, userId: user.id, category: 'strategy research',
      severity: event.severity, title: symbol + ' fundamental evidence needs review', message: event.reasons.join(' '),
      sourceEventReference: { eventType: event.kind, id: event.accessionNumber }, createdAt: generatedAt,
    }, preferences: await preferences.getPreferences(user.id) }, { repository: notifications, emitEvent: false, now: new Date(generatedAt) })
    return { monitoring, notificationStatus: notification.status, manualCheck: true }
  }, { allowedMethods: ['POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'long-term-fundamental-monitor', ...options })
}

export const handler = createLongTermFundamentalMonitorHandler()
