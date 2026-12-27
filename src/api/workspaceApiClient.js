import { clientLogger } from '../utils/clientLogger.js'
import { notifySessionExpired, readIdentityAccessToken } from '../auth/identitySession.js'
import { DEFAULT_LONG_TERM_RESEARCH_SYMBOLS } from '../../lib/market/longTermWatchlist.js'
import { LONG_TERM_HOLDING_ALERT_PREFIXES } from '../../lib/investment/investmentWorkflow.js'

const defaultBasePath = '/.netlify/functions'
const diagnosticListeners = new Set()
let diagnostics = {
  apiStatus: 'unknown',
  lastSuccessfulSync: null,
  lastError: null,
}

function emitDiagnostics(nextDiagnostics) {
  diagnostics = {
    ...diagnostics,
    ...nextDiagnostics,
  }
  for (const listener of diagnosticListeners) {
    listener(diagnostics)
  }
}

export const workspaceApiDiagnostics = {
  getSnapshot() {
    return diagnostics
  },
  subscribe(listener) {
    diagnosticListeners.add(listener)
    return () => diagnosticListeners.delete(listener)
  },
}

function buildUrl(path, params = {}) {
  const searchParams = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      searchParams.set(key, value)
    }
  }

  const query = searchParams.toString()
  return `${defaultBasePath}/${path}${query ? `?${query}` : ''}`
}

function getErrorMessage(payload, fallback) {
  return payload?.error?.message ?? fallback
}

async function readJsonResponse(response, fallbackMessage) {
  try {
    return await response.json()
  } catch (error) {
    clientLogger.warn('workspace api returned invalid json', {
      status: response.status,
      error: error instanceof Error ? error.message : 'invalid json',
    })
    return {
      ok: false,
      error: {
        code: 'invalid_json_response',
        message: fallbackMessage,
      },
    }
  }
}

export function createWorkspaceApiClient({ fetchImpl, accessTokenProvider = readIdentityAccessToken } = {}) {
  let csrfState = null

  function clearCsrfState() {
    csrfState = null
  }

  async function readPaperReport(path, asOf, fallbackMessage) {
    const report = await request(path, { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', asOf }, fallbackMessage)
    if (asOf && (report?.history?.latest !== false || report.history.asOf !== asOf || report.forwardObservation != null)) {
      throw new Error('The server did not confirm the historical report cutoff.')
    }
    if (!asOf && report?.history?.asOf) throw new Error('The server did not return the latest paper report.')
    return report
  }

  async function establishCsrf(transport, accessToken) {
    if (!accessToken) throw new Error('Authentication is required before a mutation')
    if (csrfState?.accessToken === accessToken && csrfState.expiresAt > Date.now() + 5_000) return csrfState.token
    const response = await transport(buildUrl('csrf-token'), {
      method: 'GET',
      headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
    })
    const payload = await readJsonResponse(response, 'Unable to establish request protection')
    if (!response.ok || !payload?.data?.token) throw new Error(getErrorMessage(payload, 'Unable to establish request protection'))
    csrfState = { accessToken, token: payload.data.token, expiresAt: new Date(payload.data.expiresAt).getTime() }
    return csrfState.token
  }

  async function request(path, params, fallbackMessage, options = {}) {
    const transport = fetchImpl ?? globalThis.fetch
    if (typeof transport !== 'function') {
      throw new Error('Workspace API is unavailable')
    }

    const tokenResult = accessTokenProvider?.()
    const accessToken = tokenResult && typeof tokenResult.then === 'function' ? await tokenResult : tokenResult
    if (csrfState && csrfState.accessToken !== accessToken) clearCsrfState()
    const method = options.method ?? 'GET'
    const mutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)

    async function send(csrfToken) {
      const response = await transport(buildUrl(path, params), {
        method,
        headers: {
          accept: 'application/json',
          ...(options.body ? { 'content-type': 'application/json' } : {}),
          ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      })
      return { response, payload: await readJsonResponse(response, fallbackMessage) }
    }

    let result = await send(mutation ? await establishCsrf(transport, accessToken) : null)
    if (mutation && result.response.status === 403 && ['csrf_invalid', 'csrf_expired'].includes(result.payload?.error?.code)) {
      clearCsrfState()
      result = await send(await establishCsrf(transport, accessToken))
    }
    const { response, payload } = result

    if (response.status === 401) notifySessionExpired()

    if (!response.ok || payload?.ok === false) {
      const message = getErrorMessage(payload, fallbackMessage)
      const errorCode = payload?.error?.code
      clientLogger.warn('workspace api request failed', {
        path,
        status: response.status,
        code: errorCode,
        message,
      })
      emitDiagnostics({
        apiStatus: 'degraded',
        lastError: message,
      })
      const error = new Error(message)
      error.code = errorCode
      throw error
    }

    emitDiagnostics({
      apiStatus: 'healthy',
      lastSuccessfulSync: new Date().toISOString(),
      lastError: null,
    })
    return payload.data
  }

  return {
    clearCsrfState,
    async askAtlasCopilot({ question, requestCategory }) {
      const response = await request('atlas-ai-chat', {}, 'Unable to load Atlas Copilot', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', question, requestCategory },
      })
      return response.atlasAi
    },
    async analyzeInvestmentResearch(symbol, focus) {
      const response = await request('atlas-ai-chat', {}, 'Investment research analysis is unavailable', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', requestCategory: 'investment_research', ...(Array.isArray(symbol) ? { symbols: symbol } : { symbol }), ...(focus ? { focus } : {}) },
      })
      return response.investmentResearchAdvisory
    },
    getWatchlist(group = 'core', { refresh = false } = {}) {
      if (refresh) return request('watchlist-refresh', {}, 'Unable to refresh Watchlist prices', {
        method: 'POST', body: { organizationId: 'org-atlas-local', group },
      })
      return request('watchlist', { group }, 'Unable to load watchlist')
    },

    getHealth() {
      return request('health', {}, 'Unable to load system health')
    },

    getMarketOverview(symbol, timeframe = '1D', { skipQuote = false } = {}) {
      return request('market-overview', { symbol, timeframe, ...(skipQuote ? { skipQuote: 'true' } : {}) }, 'Unable to load market overview')
    },

    getResearchHistory(symbol, { skipQuote = false } = {}) {
      return request('research-history', { symbol, organizationId: 'org-atlas-local', ...(skipQuote ? { skipQuote: 'true' } : {}) }, 'Unable to load provisional Research')
    },

    async getFundamentalEvidence(symbol) {
      const response = await request('fundamental-evidence', { symbol, organizationId: 'org-atlas-local' }, 'Unable to load fundamental evidence')
      return response.fundamentalEvidence
    },

    getFundamentalResearchEvidence(symbol, { includeQuarterly = false } = {}) {
      return request('fundamental-evidence', { symbol, organizationId: 'org-atlas-local', ...(includeQuarterly ? { includeQuarterly: 'true' } : {}) }, 'Unable to load fundamental research evidence')
    },

    getInvestmentThesisVersions(symbol, accountId = 'fidelity-roth-ira') {
      return request('investment-theses', { symbol, organizationId: 'org-atlas-local', accountId }, 'Unable to load investment thesis history')
    },

    saveReviewedInvestmentThesis({ symbol, accountId = 'fidelity-roth-ira', reviewFingerprint, assumptionProfileVersion }) {
      return request('investment-theses', {}, 'Unable to save investment thesis', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', symbol, accountId, reviewConfirmed: true,
          expectedReviewFingerprint: reviewFingerprint, expectedAssumptionProfileVersion: assumptionProfileVersion },
      })
    },

    getInvestmentAccountContext(decisionDomain) {
      return request('investment-account-contexts', { organizationId: 'org-atlas-local', decisionDomain }, 'Unable to load investment account context')
    },

    async getLongTermDecisionIntelligence(symbol) {
      const response = await request('long-term-decision-intelligence', { symbol, organizationId: 'org-atlas-local' }, 'Unable to load long-term Decision Intelligence')
      return { ...response.longTermDecisionIntelligence, recommendationReview: response.recommendationReview }
    },

    async getLongTermRecommendationRecords(symbol) {
      const response = await request('long-term-recommendation-records', { symbol, organizationId: 'org-atlas-local' }, 'Unable to load recommendation history')
      return response.records ?? []
    },

    async getLongTermReviewCoverage() {
      const response = await request('long-term-recommendation-records', { view: 'coverage', organizationId: 'org-atlas-local' }, 'Unable to load investment review coverage')
      const coverage = response.reviewCoverage
      if (response.readOnly !== true || response.accountId !== 'fidelity-roth-ira' || response.decisionDomain !== 'LONG_TERM_INVESTMENT'
        || !Array.isArray(coverage?.counts) || !Number.isFinite(Date.parse(coverage.from)) || !Number.isFinite(Date.parse(coverage.through))) {
        throw new Error('Investment review coverage is unavailable')
      }
      return coverage
    },

    saveLongTermRecommendationRecord({ symbol, expectedReviewFingerprint }) {
      return request('long-term-recommendation-records', {}, 'Unable to save recommendation review', { method: 'POST',
        body: { organizationId: 'org-atlas-local', symbol, reviewConfirmed: true, expectedReviewFingerprint } })
    },

    async getLongTermForwardObservations({ symbol, recordId }) {
      const response = await request('long-term-recommendation-records', { symbol, recordId, organizationId: 'org-atlas-local' }, 'Unable to load forward observations')
      return response.observations ?? []
    },

    captureLongTermForwardObservation({ symbol, recordId }) {
      return request('long-term-recommendation-records', {}, 'Unable to capture a forward observation', { method: 'POST',
        body: { organizationId: 'org-atlas-local', symbol, recordId, operation: 'observe', observationConfirmed: true } })
    },

    async getResearchObservationRecords(symbol) {
      const response = await request('long-term-recommendation-records', { view: 'research', ...(symbol ? { symbol } : {}), organizationId: 'org-atlas-local' }, 'Unable to load research baseline')
      return response.records ?? []
    },

    startResearchObservation(symbol, { requireAlignedBenchmark = false } = {}) {
      return request('long-term-recommendation-records', {}, 'Unable to start research observation', { method: 'POST',
        body: { organizationId: 'org-atlas-local', view: 'research', symbol, operation: 'start', reviewConfirmed: true,
          ...(requireAlignedBenchmark ? { requireAlignedBenchmark: true } : {}) } })
    },

    async getResearchObservations({ symbol, recordId }) {
      const response = await request('long-term-recommendation-records', { view: 'research', symbol, recordId, organizationId: 'org-atlas-local' }, 'Unable to load research observations')
      return response.observations ?? []
    },

    captureResearchObservation({ symbol, recordId }) {
      return request('long-term-recommendation-records', {}, 'Unable to capture research observation', { method: 'POST',
        body: { organizationId: 'org-atlas-local', view: 'research', symbol, recordId, operation: 'observe', observationConfirmed: true } })
    },

    checkLongTermHolding(symbol, checkType) {
      return request('long-term-fundamental-monitor', {}, 'Unable to check the holding', { method: 'POST',
        body: { organizationId: 'org-atlas-local', symbol, checkConfirmed: true, checkType } })
    },

    async getLongTermMonitoringSchedules() {
      const response = await request('long-term-fundamental-monitor', { organizationId: 'org-atlas-local' }, 'Unable to load monitoring schedules')
      if (response.readOnly !== true || response.accountId !== 'fidelity-roth-ira' || response.decisionDomain !== 'LONG_TERM_INVESTMENT'
        || !Array.isArray(response.schedules)) throw new Error('Monitoring schedules are unavailable')
      return response
    },

    enrollLongTermMonitoringSchedule({ symbol, checkType }) {
      return request('long-term-fundamental-monitor', {}, 'Unable to enroll monitoring schedule', { method: 'POST',
        body: { organizationId: 'org-atlas-local', scheduleOperation: 'enroll', symbol, checkType, scheduleConfirmed: true } })
    },

    withdrawLongTermMonitoringSchedule(scheduleId) {
      return request('long-term-fundamental-monitor', {}, 'Unable to withdraw monitoring schedule', { method: 'POST',
        body: { organizationId: 'org-atlas-local', scheduleOperation: 'withdraw', scheduleId } })
    },

    async getLongTermHoldingNotifications() {
      const response = await request('in-app-notifications', { organizationId: 'org-atlas-local', limit: 50 }, 'Unable to load saved alerts')
      return (response.notifications ?? []).filter((item) => Object.values(LONG_TERM_HOLDING_ALERT_PREFIXES)
        .some((prefix) => item.id?.startsWith(prefix)))
    },

    async getLongTermOpportunityDiscovery(symbols = DEFAULT_LONG_TERM_RESEARCH_SYMBOLS) {
      const response = await request('long-term-opportunity-discovery', { symbols: symbols.join(','), organizationId: 'org-atlas-local' }, 'Unable to load long-term opportunity research')
      return response.longTermOpportunityDiscovery
    },

    async evaluateOpportunityQuotes() {
      const response = await request('long-term-opportunity-quotes', {}, 'Unable to evaluate current opportunity prices', {
        method: 'POST', body: { organizationId: 'org-atlas-local', operation: 'evaluate-quotes' },
      })
      return response.opportunityQuoteEvaluation
    },

    async screenInvestmentResearch(offset = 0, universe = 'registered', limit = 2) {
      const response = await request('long-term-opportunity-discovery', { mode: 'screen', offset: String(offset), organizationId: 'org-atlas-local',
        ...(universe === 'top100' ? { universe } : {}), ...(limit === 1 ? { limit: '1' } : {}) },
        'Unable to screen investment research')
      return response.investmentResearchScreen
    },

    getDurableDiscovery() {
      return request('long-term-discovery-jobs', { organizationId: 'org-atlas-local' }, 'Unable to load server discovery state')
    },

    async getDiscoveryChangeNotifications() {
      const response = await request('in-app-notifications', { organizationId: 'org-atlas-local', limit: 100, discoveryChanges: 'true' }, 'Unable to load investment research notifications')
      return (response.notifications ?? []).filter(item => item.researchChange)
    },

    controlDurableDiscovery(operation, parameters = {}) {
      return request('long-term-discovery-jobs', {}, 'Unable to update server discovery', { method: 'POST',
        body: { organizationId: 'org-atlas-local', operation, ...parameters } })
    },

    saveInvestmentAccountContext({ decisionDomain, asOfDate, cashUsd, totalContributionsUsd, holdings, fractionalPlanningSymbols, vtiTargetAllocationPercent, combinedIssuerLimitPercent }) {
      return request('investment-account-contexts', {}, 'Unable to save investment account context', { method: 'POST',
        body: { organizationId: 'org-atlas-local', decisionDomain, asOfDate, cashUsd, totalContributionsUsd, holdings, fractionalPlanningSymbols,
          vtiTargetAllocationPercent, combinedIssuerLimitPercent, reviewConfirmed: true } })
    },

    getStrategySuitability(symbol, timeframe = '1D') {
      return request('strategy-suitability', { symbol, timeframe }, 'Unable to load strategy suitability')
    },

    getTradeQuality(candidate, timeframe = '1D') {
      return request('trade-quality', {
        symbol: candidate?.symbol,
        asOf: candidate?.evaluatedAt,
        scannerSource: candidate?.scannerName,
        opportunityId: candidate?.opportunityId ?? candidate?.id,
        strategyId: candidate?.strategyId,
        timeframe,
      }, 'Unable to evaluate trade quality')
    },

    saveReviewedOpportunity(qualitySnapshot) {
      return request('opportunity-intelligence', {}, 'Unable to save reviewed opportunity', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', reviewState: qualitySnapshot?.reviewState ?? 'saved', reviewReference: { symbol: qualitySnapshot?.symbol, opportunityId: qualitySnapshot?.opportunityId, strategyId: qualitySnapshot?.strategyId } },
      })
    },

    getDailyBriefing(symbol = 'SPY', timeframe = '1D') {
      return request('daily-briefing', { symbol, timeframe, organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load daily briefing')
    },
    runForwardObservation() {
      return request('forward-observation', {}, 'Unable to run governed forward observation', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio' },
      })
    },
    runPaperEvaluation() {
      return request('paper-evaluation', {}, 'Unable to run paper evaluation', { method: 'POST', body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', symbol: 'SPY' } })
    },
    simulateApprovedPaperTrades() {
      return request('paper-order-simulation', {}, 'Unable to simulate approved paper trades', { method: 'POST', body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio' } })
    },

    getSignal(symbol) {
      return request('signals', { symbol, organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load signal')
    },

    getRiskSummary(symbol) {
      return request('risk-summary', { symbol, organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load risk summary')
    },

    getDecision(symbol) {
      return request('decision', { symbol, organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load decision intelligence')
    },
    async getDecisionIntelligence(planId) {
      const response = await request('decision-intelligence', { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', planId }, 'Unable to load decision intelligence')
      if (!response?.decisionIntelligence || typeof response.decisionIntelligence !== 'object') {
        throw new Error('Decision intelligence response is unavailable')
      }
      return response.decisionIntelligence
    },

    getPortfolioSummary() {
      return request('paper-workspace-projection', { organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load portfolio summary')
    },
    getPaperPerformanceReview({ asOf } = {}) {
      return readPaperReport('paper-performance-review', asOf, 'Unable to load paper performance review')
    },
    getPaperLearningEvidence({ asOf } = {}) {
      return readPaperReport('paper-learning', asOf, 'Unable to load paper learning evidence')
    },
    getPaperExitPositions() {
      return request('paper-position-exit', { organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load simulated paper positions')
    },
    exitPaperPosition(positionId, quantity) {
      return request('paper-position-exit', {}, 'Unable to simulate paper position exit', { method: 'POST', body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', positionId, quantity, confirmed: true, paperTrading: true } })
    },

    getEquityCurve() {
      return request('equity-curve', { organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load equity curve')
    },

    getJournalSummary(filters = {}) {
      return request('paper-workspace-projection', { ...filters, view: 'journal', organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load journal')
    },

    getOrders() {
      return request('orders', { organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load orders')
    },

    getPositions() {
      return request('positions', { organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load positions')
    },

    getAlerts() {
      return request('alert-configurations', { organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load alerts')
    },

    createAlert(payload) {
      return request('alert-configurations', {}, 'Unable to create alert', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', action: 'create', alert: payload },
      })
    },

    updateAlert(payload) {
      return request('alert-configurations', {}, 'Unable to update alert', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', action: 'update', id: payload.id, alert: payload },
      })
    },

    deleteAlert(id) {
      return request('alert-configurations', {}, 'Unable to delete alert', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', action: 'delete', id },
      })
    },

    evaluateAlerts(context = {}) {
      return request('alert-configurations', {}, 'Unable to evaluate alerts', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', action: 'evaluate', context },
      })
    },

    getScanners() {
      return request('scanner-configurations', { organizationId: 'org-atlas-local', accountId: 'paper-portfolio' }, 'Unable to load scanners')
    },

    createScanner(payload) {
      return request('scanner-configurations', {}, 'Unable to create scanner', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', action: 'create', scanner: payload },
      })
    },

    updateScanner(payload) {
      return request('scanner-configurations', {}, 'Unable to update scanner', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', action: 'update', id: payload.id, scanner: payload },
      })
    },

    deleteScanner(id) {
      return request('scanner-configurations', {}, 'Unable to delete scanner', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', action: 'delete', id },
      })
    },

    evaluateScanners() {
      return request('scanner-configurations', {}, 'Unable to evaluate scanners', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', action: 'evaluate' },
      })
    },

    submitPaperOrder(payload) {
      return request('submit-paper-order', {}, 'Unable to submit paper order', {
        method: 'POST',
        body: {
          organizationId: 'org-atlas-local',
          accountId: 'paper-portfolio',
          paperTrading: true,
          ...payload,
        },
      })
    },

    cancelPaperOrder(orderId) {
      return request('cancel-paper-order', {}, 'Unable to cancel paper order', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', orderId },
      })
    },

    recalculatePortfolio() {
      return request('recalculate-portfolio', {}, 'Unable to recalculate portfolio', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', paperTrading: true },
      })
    },

    startGovernedReviewPreparation(idempotencyKey) {
      return request('governed-review-prepare', {}, 'Unable to start governed review preparation', {
        method: 'POST',
        body: { organizationId: 'org-atlas-local', accountId: 'paper-portfolio', idempotencyKey },
      })
    },

    getGovernedReviewPreparationStatus(preparationId) {
      return request('governed-review-status', { preparationId, organizationId: 'org-atlas-local' }, 'Unable to get preparation status')
    },

    discoverGovernedReviewPreparation(idempotencyKey) {
      return request('governed-review-status', { organizationId: 'org-atlas-local', idempotencyKey }, 'Unable to discover governed review preparation')
    },

    diagnoseGovernedReview() {
      return request('governed-review-diag', {}, 'Unable to diagnose governed review')
    },
  }
}

export const workspaceApiClient = createWorkspaceApiClient()

export function clearWorkspaceCsrfState() {
  workspaceApiClient.clearCsrfState()
}
