import { composeQualifiedTradePlan, rankQualifiedTradePlans, buildPortfolioAdmission } from '../opportunities/qualifiedTradePlan/index.js'
import { buildStrategyFamilyRegistry } from '../strategies/registry/index.js'
import { buildDecisionQualityMonitor } from '../analytics/decisionQualityMonitor.js'
import { buildAtlasDecisionContext } from '../ai/atlasDecisionContext.js'
import { resolvePersistedForwardObservationStatuses } from '../opportunities/forwardTest/persistedObservationStatus.js'
import { buildCanonicalPaperOutcomes } from '../analytics/canonicalPaperOutcomes.js'
import { buildLongTermDecisionIntelligence } from './longTermDecisionIntelligence.js'

export const ATLAS_DECISION_INTELLIGENCE_VERSION = 'atlas-decision-intelligence-v1'

const bounded = (values, limit = 5) => (Array.isArray(values) ? values : []).slice(0, limit)
const status = (plans) => plans.some((plan) => plan.market?.freshness === 'STALE') ? 'STALE' : plans.length ? 'AVAILABLE' : 'INSUFFICIENT_DATA'
const assessment = (plan) => ({ strategyId: plan.strategyId, strategyVersion: plan.strategyVersion ?? null, strategyFamily: plan.strategyFamily ?? null, status: plan.decision?.status ?? 'INSUFFICIENT_DATA', suitability: plan.strategy?.suitability ?? 'UNKNOWN', reasons: bounded(plan.decision?.supportingReasons, 3), cautions: bounded(plan.decision?.cautionReasons, 3), blockers: bounded(plan.risk?.rejectionReasons, 3), noTradeReason: plan.decision?.noTradeReason ?? null, evidenceType: plan.strategyEvidence?.type ?? null, evidenceFreshness: plan.market?.freshness ?? 'UNKNOWN', strategyFingerprint: plan.integrity?.strategyFingerprint ?? null })
const unavailableAssessment = (strategy) => ({ strategyId: strategy.strategyId, strategyVersion: strategy.version ?? null, strategyFamily: strategy.familyId ?? null, status: 'INSUFFICIENT_DATA', suitability: 'UNKNOWN', reasons: [], cautions: [], blockers: ['No current evaluated candidate evidence is available.'], noTradeReason: 'No current evaluated candidate evidence is available.', evidenceType: null, evidenceFreshness: 'UNKNOWN', strategyFingerprint: strategy.strategyFingerprint ?? null })

export async function buildDecisionIntelligence({ tenantContext = {}, accountId, selectedPlanId = null, evidenceRepository, ledgerRepository, evaluations, positions, account, executions, correlationEvidence = null, marketContext = null, observationStatuses, observationStatusResolver = resolvePersistedForwardObservationStatuses, longTermEvidence = null, generatedAt = new Date().toISOString() } = {}) {
  if (!tenantContext.organizationId || !tenantContext.userId || !accountId) throw new Error('tenant and account scope are required for decision intelligence')
  const scope = { tenantContext, accountId, userId: tenantContext.userId }
  const loadedEvaluations = evaluations ?? await evidenceRepository?.listPaperEvaluations?.(scope) ?? []
  const ledgerAccount = account ? { account, positions: positions ?? [] } : await ledgerRepository?.getOrCreateAccount?.(scope) ?? { account: null, positions: positions ?? null }
  const executionHistory = executions
    ? { executions, history: { status: 'PROVIDED', returnedCount: executions.length, latest: true } }
    : await ledgerRepository?.readExecutionHistory?.(scope)
      ?? { executions: await ledgerRepository?.listExecutions?.(scope) ?? [], history: { status: 'UNKNOWN', latest: null } }
  const loadedExecutions = executionHistory.executions
  const outcomeMeasurement = buildCanonicalPaperOutcomes(loadedExecutions, { history: executionHistory.history })
  const resolvedObservationStatuses = observationStatuses ?? await observationStatusResolver({ evidenceRepository, ledgerRepository, executions: loadedExecutions, ...scope })
  const plans = bounded(loadedEvaluations, 20).map((evaluation) => composeQualifiedTradePlan({ evaluation }, { generatedAt: evaluation.evaluatedAt ?? generatedAt }))
  const registry = buildStrategyFamilyRegistry()
  const admissions = plans.map((plan) => buildPortfolioAdmission({ plan, positions: positions ?? ledgerAccount.positions, account: ledgerAccount.account ?? {}, registry, correlationEvidence, generatedAt }))
  const ranking = rankQualifiedTradePlans({ plans, portfolioAdmissions: admissions })
  const decisionQuality = buildDecisionQualityMonitor({ outcomes: outcomeMeasurement.outcomes, equityChronology: outcomeMeasurement.equityChronology, history: outcomeMeasurement.history, registry, generatedAt })
  const selectedPlan = plans.find((plan) => plan.planId === selectedPlanId) ?? null
  const topQualifiedPlans = bounded(ranking.qualified, 5)
  const watchPlans = bounded(ranking.watch, 5)
  const planAssessments = plans.map(assessment)
  const assessedStrategyIds = new Set(planAssessments.map((entry) => entry.strategyId))
  const strategyAssessments = bounded([...planAssessments, ...registry.strategies.filter((entry) => !assessedStrategyIds.has(entry.strategyId)).map(unavailableAssessment)], 20)
  const noTradeReasons = bounded(strategyAssessments.filter((entry) => entry.status === 'NO_TRADE').map((entry) => ({ strategyId: entry.strategyId, reason: entry.noTradeReason })), 8)
  const copilotContext = buildAtlasDecisionContext({ plans, ranking, portfolioAdmissions: admissions, strategyRegistry: registry, decisionQuality, marketContext, observationStatuses: resolvedObservationStatuses, strategyAssessments, selectedPlanId, generatedAt })
  const longTermDecision = longTermEvidence ? buildLongTermDecisionIntelligence({ ...longTermEvidence, generatedAt }) : null
  return Object.freeze({
    version: ATLAS_DECISION_INTELLIGENCE_VERSION,
    identity: { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId ?? null, userId: tenantContext.userId, accountId, generatedAt },
    market: { status: marketContext?.evidenceAvailability?.sectorLeadership === 'UNAVAILABLE' ? 'DEGRADED' : status(plans), freshness: plans.some((plan) => plan.market?.freshness === 'STALE') ? 'STALE' : marketContext?.benchmarks?.[0]?.freshness ?? plans[0]?.market?.freshness ?? 'UNAVAILABLE', provenance: marketContext?.provenance ?? plans[0]?.market?.provenance ?? null, context: marketContext },
    opportunities: { topQualifiedPlans, watchPlans, qualifiedCount: ranking.qualified.length, watchCount: ranking.watch.length, blockedCount: admissions.filter((admission) => admission.admissionStatus === 'BLOCKED').length, emptyQualifiedState: topQualifiedPlans.length === 0 ? 'NO_QUALIFIED_OPPORTUNITIES' : null, noTradeReasons },
    ranking,
    portfolio: { admissions: bounded(admissions, 10), exposure: { accountEquity: ledgerAccount.account?.equity ?? null, openPositionCount: Array.isArray(ledgerAccount.positions) ? ledgerAccount.positions.length : null, status: Array.isArray(ledgerAccount.positions) ? 'AVAILABLE' : 'UNAVAILABLE' } },
    strategy: { registry, selectableStrategyIds: registry.selectableStrategyIds },
    strategyAssessments,
    observations: bounded(resolvedObservationStatuses, 8),
    decisionQuality: { status: decisionQuality.status, overall: decisionQuality.overall, rNormalized: decisionQuality.rNormalized, recentTrend: decisionQuality.recentTrend, tqCalibration: decisionQuality.tqCalibration, compatibility: decisionQuality.compatibility, history: decisionQuality.history, groupings: { byStrategyId: bounded(decisionQuality.groupings.byStrategyId, 5), byExperimentId: bounded(decisionQuality.groupings.byExperimentId, 5), byRegime: { trend: bounded(decisionQuality.groupings.byRegime.trend, 5) }, byTqBand: bounded(decisionQuality.groupings.byTqBand, 5) } },
    selectedDecision: selectedPlan ? { plan: selectedPlan, admission: admissions.find((admission) => admission.planId === selectedPlan.planId) ?? null } : null,
    decisionDomains: Object.freeze({ SWING_TRADE: Object.freeze({ status: status(plans), accountId, paperOnly: true }),
      LONG_TERM_INVESTMENT: longTermDecision ?? Object.freeze({ status: 'NOT_REQUESTED', recommendation: 'INSUFFICIENT_EVIDENCE' }) }),
    copilotContext,
    evidence: { availability: { evaluations: loadedEvaluations.length ? 'AVAILABLE' : 'UNAVAILABLE', portfolio: Array.isArray(ledgerAccount.positions) ? 'AVAILABLE' : 'UNAVAILABLE', decisionQuality: loadedExecutions.length ? 'AVAILABLE' : 'UNAVAILABLE', correlation: correlationEvidence?.status ? 'AVAILABLE' : 'UNAVAILABLE' }, empiricalConfidence: 'UNAVAILABLE', fingerprints: plans.map((plan) => ({ planId: plan.planId, evidenceFingerprint: plan.integrity?.evidenceFingerprint ?? null, strategyFingerprint: plan.integrity?.strategyFingerprint ?? null, policyFingerprint: plan.integrity?.policyFingerprint ?? null })) },
    boundaries: { paperOnly: true, humanReviewRequired: true, liveExecutionDisabled: true, deterministicAuthority: true, empiricalConfidence: 'UNAVAILABLE', executableActionsExposed: false },
  })
}
