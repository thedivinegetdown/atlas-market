import { reviewPaperPerformance } from './paperPerformanceReviewEngine.js'
import { buildPaperLearningEvidence } from './paperLearning/paperLearningEngine.js'
import { buildStrategyFamilyRegistry } from '../strategies/registry/index.js'

export const DECISION_QUALITY_MONITOR_VERSION = 'decision-quality-monitor-v1'

const number = (value) => value === null || value === undefined || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null
const average = (values) => values.reduce((total, value) => total + value, 0) / values.length
const median = (values) => { const sorted = [...values].sort((left, right) => left - right); const middle = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2 }
const plannedLoss = (record = {}) => number(record.immutablePlannedRisk ?? record.qualifiedTradePlan?.risk?.maximumPlannedLoss ?? record.tradePlan?.risk?.maximumPlannedLoss ?? record.orderPlan?.maximumPlannedLoss)
const completed = (record = {}) => record.paperTradingOnly !== false && (record.status === 'SIMULATED_FILLED' || record.executionStatus === 'simulated' || record.decisionGate?.execution === 'filled') && (record.accountingStatus ?? record.accountingUpdate?.status ?? record.accountingUpdateSnapshot?.status) === 'position_closed' && number(record.netPnl ?? record.realizedPnl) != null
const maturityStrength = (status) => status === 'ESTABLISHED' ? 'STRONG' : ['DEVELOPING', 'EARLY'].includes(status) ? 'MODERATE' : 'WEAK'

export function summarizePaperRiskMultiples(records, expectedOutcomes = records.length) {
  const values = records.map((record) => ({ outcome: number(record.netPnl ?? record.realizedPnl), risk: plannedLoss(record) }))
    .filter(({ outcome, risk }) => outcome != null && risk != null && risk > 0)
    .map(({ outcome, risk }) => outcome / risk).filter(Number.isFinite).map((value) => Number(value.toFixed(4)))
  if (values.length !== expectedOutcomes || values.length !== records.length || values.length === 0) return {
    status: 'UNAVAILABLE', reason: 'Compatible completed outcomes with reconciled P&L and immutable entry risk are required.', validOutcomes: values.length, metrics: null,
  }
  return { status: 'AVAILABLE', validOutcomes: values.length, metrics: { averageR: Number(average(values).toFixed(4)), medianR: Number(median(values).toFixed(4)), positiveRCount: values.filter((value) => value > 0).length, negativeRCount: values.filter((value) => value < 0).length, bestR: Math.max(...values), worstR: Math.min(...values) } }
}

function familyGrouping(records, registry, options) {
  const byFamily = new Map()
  for (const record of records) {
    const strategyId = record.strategyId
    const familyId = registry.strategies.find((entry) => entry.strategyId === strategyId)?.familyId
    if (!familyId) continue
    byFamily.set(familyId, [...(byFamily.get(familyId) ?? []), record])
  }
  return [...byFamily].sort(([left], [right]) => left.localeCompare(right)).map(([familyId, rows]) => {
    const review = reviewPaperPerformance(rows, options)
    return { familyId, sampleSize: review.sample.completedTrades, sampleMaturity: review.sample.status, performance: review.performance }
  })
}

export function buildDecisionQualityMonitor({ outcomes = [], performanceReview = null, equityChronology, history, registry = buildStrategyFamilyRegistry(), generatedAt = new Date().toISOString() } = {}, options = {}) {
  const comparable = outcomes.filter((record) => completed(record) && record.attribution?.status === 'COMPLETE' && record.cohortKey)
  const cohortKeys = [...new Set(comparable.map((record) => record.cohortKey))]
  const completedOutcomes = cohortKeys.length > 1 ? [] : comparable
  const review = performanceReview ?? reviewPaperPerformance(outcomes, { ...options, asOf: generatedAt, cohortIsolation: true, equityChronology })
  const learning = buildPaperLearningEvidence(review)
  const fingerprints = [...new Set(comparable.map((record) => record.attribution?.strategyFingerprint ?? record.qualifiedTradePlan?.integrity?.strategyFingerprint ?? record.strategyFingerprint ?? null).filter(Boolean))]
  const policyFingerprints = [...new Set(comparable.map((record) => record.attribution?.policyFingerprint ?? record.qualifiedTradePlan?.integrity?.policyFingerprint ?? record.policyFingerprint ?? null).filter(Boolean))]
  const experimentIds = [...new Set(comparable.map((record) => record.experimentId ?? record.forwardObservation?.experimentId ?? null).filter(Boolean))]
  const compatibilityStatus = cohortKeys.length > 1 ? 'INCOMPATIBLE_HISTORY' : cohortKeys.length === 1 ? 'COMPATIBLE' : 'UNAVAILABLE'
  const performance = review.performance ?? {}
  return Object.freeze({
    version: DECISION_QUALITY_MONITOR_VERSION,
    generatedAt,
    status: review.sample?.status ?? 'INSUFFICIENT_SAMPLE',
    overall: { completedOutcomes: review.sample?.completedTrades ?? 0, wins: review.sample?.wins ?? 0, losses: review.sample?.losses ?? 0, winRate: performance.winRate ?? 0, averageWin: performance.averageWin ?? 0, averageLoss: performance.averageLoss ?? 0, expectancy: performance.expectancyPerTrade ?? 0, grossPnL: performance.grossProfit ?? 0, netPnL: performance.netRealizedPnl ?? 0, profitFactor: performance.profitFactor ?? 0, largestWin: performance.largestWin ?? 0, largestLoss: performance.largestLoss ?? 0, drawdownStatus: performance.drawdownStatus ?? 'UNAVAILABLE', maxDrawdown: performance.maximumDrawdownPct ?? null, recoveryFactor: performance.recoveryFactor ?? null },
    rNormalized: performanceReview?.rNormalized ?? summarizePaperRiskMultiples(completedOutcomes),
    groupings: { byStrategyId: review.strategies ?? [], byStrategyFamily: familyGrouping(completedOutcomes, registry, options), byExperimentId: experimentIds.map((experimentId) => ({ experimentId, compatibilityStatus: experimentIds.length === 1 ? 'COMPATIBLE' : 'SEPARATE_COHORT' })), byRegime: { trend: review.trendRegimes ?? [], volatility: review.volatilityRegimes ?? [], risk: review.riskRegimes ?? [] }, byTqBand: (review.qualityBands ?? []).map((group) => ({ ...group, evidenceStrength: maturityStrength(group.status) })), byDecisionStatus: review.evaluationStatuses ?? [], byPolicyFingerprint: policyFingerprints.map((fingerprint) => ({ policyFingerprint: fingerprint, compatibilityStatus: policyFingerprints.length === 1 ? 'COMPATIBLE' : 'INCOMPATIBLE_HISTORY' })) },
    tqCalibration: { status: learning.qualityCalibration?.status ?? 'INSUFFICIENT_DATA', groups: learning.qualityCalibration?.groups ?? [], descriptiveOnly: true },
    recentTrend: review.recentTrend === 'DETERIORATING' ? 'DEGRADING' : review.recentTrend ?? 'INSUFFICIENT_SAMPLE',
    compatibility: { status: compatibilityStatus, strategyFingerprints: fingerprints, policyFingerprints, cohortKeys, excludedMissingAttribution: outcomes.filter((record) => completed(record) && record.attribution?.status !== 'COMPLETE').length, reason: compatibilityStatus === 'INCOMPATIBLE_HISTORY' ? 'Outcomes with incompatible immutable fingerprints are excluded from pooled metrics.' : null },
    history: history ?? { status: 'UNKNOWN', latest: null },
    evidenceSeparation: { generalPaperHistory: true, edge2ForwardEvidence: review.forwardObservation ?? null, edge2Status: review.forwardObservation?.status ?? 'UNAVAILABLE' },
    boundaries: { readOnly: true, paperTradingOnly: true, automaticOptimization: false, automaticStrategyChanges: false, automaticExecution: false, empiricalConfidence: 'UNAVAILABLE' },
  })
}
