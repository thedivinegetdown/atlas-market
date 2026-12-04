import { describe, expect, it } from 'vitest'
import { buildDecisionQualityMonitor, summarizePaperRiskMultiples } from '../lib/analytics/decisionQualityMonitor.js'

function outcome(pnl, index, extra = {}) {
  const qualifiedTradePlan = extra.qualifiedTradePlan ?? { risk: { maximumPlannedLoss: 100 }, integrity: { strategyFingerprint: 'strategy-a', policyFingerprint: 'policy-a' } }
  const strategyFingerprint = qualifiedTradePlan.integrity?.strategyFingerprint ?? 'strategy-a'
  const policyFingerprint = qualifiedTradePlan.integrity?.policyFingerprint ?? 'policy-a'
  const experimentId = extra.experimentId ?? null
  const observationId = experimentId ? `${experimentId}-observation` : null
  const manifestFingerprint = experimentId ? `${experimentId}-manifest` : null
  const attribution = { status: 'COMPLETE', strategyFingerprint, policyFingerprint, evaluationFingerprints: [`evaluation-${index}`], experimentId, observationId, manifestFingerprint }
  const cohortKey = JSON.stringify([strategyFingerprint, policyFingerprint, experimentId, observationId, manifestFingerprint])
  return { id: `outcome-${index}`, status: 'SIMULATED_FILLED', accountingStatus: 'position_closed', realizedPnl: pnl, netPnl: pnl, immutablePlannedRisk: qualifiedTradePlan.risk?.maximumPlannedLoss ?? null, attribution, cohortKey, paperTradingOnly: true, strategyId: 'index-pullback-v1', simulatedAt: `2026-08-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`, tradeQuality: { band: 'STRONG', score: 85 }, regime: { trendRegime: 'BULL' }, evaluationStatus: 'APPROVED_FOR_PAPER_REVIEW', qualifiedTradePlan, ...extra }
}

describe('decision quality monitor', () => {
  it('reuses completed performance metrics and derives valid R from immutable planned loss', () => {
    const monitor = buildDecisionQualityMonitor({ outcomes: [outcome(100, 0), outcome(-50, 1), outcome(200, 2), outcome(-100, 3), outcome(0, 4)], generatedAt: '2026-08-27T00:00:00.000Z' })
    expect(monitor.overall).toMatchObject({ completedOutcomes: 5, wins: 2, losses: 2, expectancy: 30, profitFactor: 2 })
    expect(monitor.rNormalized).toMatchObject({ status: 'AVAILABLE', metrics: { averageR: 0.3, medianR: 0, bestR: 2, worstR: -1 } })
    expect(monitor.groupings.byStrategyFamily[0].familyId).toBe('trend-pullback')
  })
  it('keeps R unavailable and trend conservative without complete immutable risk evidence', () => {
    const monitor = buildDecisionQualityMonitor({ outcomes: [outcome(100, 0, { qualifiedTradePlan: {}, immutablePlannedRisk: null })], generatedAt: '2026-08-27T00:00:00.000Z' })
    expect(monitor.status).toBe('INSUFFICIENT_SAMPLE'); expect(monitor.rNormalized.status).toBe('UNAVAILABLE'); expect(monitor.recentTrend).toBe('INSUFFICIENT_DATA')
  })
  it('withholds pooled R when one or more reviewed outcomes were excluded from normalization', () => {
    expect(summarizePaperRiskMultiples([outcome(100, 0)], 2)).toMatchObject({ status: 'UNAVAILABLE', validOutcomes: 1, metrics: null })
  })
  it('does not silently merge incompatible fingerprints or mutate outcomes', () => {
    const outcomes = [outcome(50, 0), outcome(-20, 1, { qualifiedTradePlan: { risk: { maximumPlannedLoss: 100 }, integrity: { strategyFingerprint: 'strategy-b', policyFingerprint: 'policy-b' } } })]; const before = JSON.stringify(outcomes)
    const monitor = buildDecisionQualityMonitor({ outcomes, generatedAt: '2026-08-27T00:00:00.000Z' })
    expect(monitor.compatibility.status).toBe('INCOMPATIBLE_HISTORY'); expect(monitor.boundaries.automaticOptimization).toBe(false); expect(JSON.stringify(outcomes)).toBe(before)
  })
  it('keeps frozen experiment attribution separate', () => {
    const monitor = buildDecisionQualityMonitor({ outcomes: [outcome(50, 0, { experimentId: 'EDGE.2' }), outcome(-20, 1, { experimentId: 'BREAKOUT.1' })], generatedAt: '2026-08-27T00:00:00.000Z' })
    expect(monitor.groupings.byExperimentId).toEqual([{ experimentId: 'EDGE.2', compatibilityStatus: 'SEPARATE_COHORT' }, { experimentId: 'BREAKOUT.1', compatibilityStatus: 'SEPARATE_COHORT' }])
  })
})
