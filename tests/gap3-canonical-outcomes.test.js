import { describe, expect, it, vi } from 'vitest'
import { buildCanonicalPaperOutcomes, latestCanonicalOutcomes } from '../lib/analytics/canonicalPaperOutcomes.js'
import { reviewPaperPerformance } from '../lib/analytics/paperPerformanceReview.js'
import { createCanonicalPaperLedgerRepository } from '../lib/opportunities/persistence/canonicalPaperLedgerRepository.js'
import { createPaperPerformanceReviewHandler } from '../netlify/functions/paper-performance-review.js'
import { createPaperLearningHandler } from '../netlify/functions/paper-learning.js'

const at = (hour) => `2026-09-24T${String(hour).padStart(2, '0')}:00:00.000Z`
const attribution = (overrides = {}) => ({ strategyFingerprint: 'strategy-a', policyFingerprint: 'policy-a', evaluationFingerprint: 'evaluation-a', experimentId: null, observationId: null, manifestFingerprint: null, ...overrides })
const execution = (overrides = {}) => ({
  executionId: overrides.executionId,
  positionId: overrides.positionId ?? 'position-a',
  executionType: overrides.executionType,
  symbol: overrides.symbol ?? 'AAPL',
  strategyId: overrides.strategyId ?? 'strategy-1',
  quantity: overrides.quantity,
  fees: overrides.fees,
  cashImpact: overrides.cashImpact,
  realizedPnlDelta: overrides.realizedPnlDelta ?? 0,
  evidenceTimestamp: overrides.evidenceTimestamp,
  payload: {
    assetType: 'equity',
    attribution: overrides.attribution ?? attribution(),
    plannedRisk: overrides.plannedRisk,
    valuation: { equity: overrides.equityBefore },
    accountEquityAfter: overrides.equityAfter,
    exitAttribution: overrides.exitAttribution ?? null,
  },
})

function roundTrip({ id = 'a', positionId = `position-${id}`, entryFee = 1, exitFee = 2, pnl = 100, plannedRisk = 20, attrs = attribution(), start = 10 } = {}) {
  return [
    execution({ executionId: `${id}-entry`, positionId, executionType: 'entry', quantity: 10, fees: entryFee, cashImpact: -(1000 + entryFee), plannedRisk, attribution: attrs, evidenceTimestamp: at(start), equityBefore: 100000, equityAfter: 100000 - entryFee }),
    execution({ executionId: `${id}-close`, positionId, executionType: 'close', quantity: 10, fees: exitFee, cashImpact: 1000 + pnl - exitFee, realizedPnlDelta: pnl - entryFee - exitFee, attribution: attrs, evidenceTimestamp: at(start + 1), equityBefore: 100000 + pnl, equityAfter: 100000 + pnl - entryFee - exitFee }),
  ]
}

function historicalFixture() {
  const cutoff = new Date(at(10))
  const [knownEntry, knownClose] = roundTrip({ id: 'known', start: 8 })
  const [lateEntry, lateClose] = roundTrip({ id: 'late-recording', start: 6, pnl: -9_000, attrs: attribution({ policyFingerprint: 'later-policy' }) })
  const [futureEntry, futureClose] = roundTrip({ id: 'later-evidence', start: 10, pnl: -8_000 })
  return [knownEntry, knownClose, lateEntry, lateClose, futureEntry, futureClose].map((row) => ({ ...row,
    createdAt: row === lateClose ? new Date(cutoff.getTime() + 1) : row === knownClose || row === futureClose ? cutoff : row.evidenceTimestamp,
  }))
}

describe('Gap 3 canonical outcome contract', () => {
  it('reconciles a full round trip to canonical cash including both-side fees and immutable R', () => {
    const measurement = buildCanonicalPaperOutcomes(roundTrip())
    expect(measurement.outcomes).toHaveLength(1)
    expect(measurement.outcomes[0]).toMatchObject({ netPnl: 97, grossPnl: 100, costs: { entry: 1, exit: 2, total: 3 }, immutablePlannedRisk: 20, rMultiple: 4.85, pnlReconciliation: { status: 'RECONCILED' } })
  })

  it('allocates reductions into one final outcome without inflating sample size', () => {
    const attrs = attribution()
    const rows = [
      execution({ executionId: 'partial-entry', executionType: 'entry', quantity: 10, fees: 1, cashImpact: -1001, plannedRisk: 20, attribution: attrs, evidenceTimestamp: at(10), equityBefore: 100000, equityAfter: 99999 }),
      execution({ executionId: 'partial-reduction', executionType: 'reduction', quantity: 4, fees: 1, cashImpact: 439, realizedPnlDelta: 38.6, attribution: attrs, evidenceTimestamp: at(11), equityBefore: 100100, equityAfter: 100098.6 }),
      execution({ executionId: 'partial-close', executionType: 'close', quantity: 6, fees: 1, cashImpact: 659, realizedPnlDelta: 58.4, attribution: attrs, evidenceTimestamp: at(12), equityBefore: 100100, equityAfter: 100097 }),
    ]
    const measurement = buildCanonicalPaperOutcomes(rows)
    const review = reviewPaperPerformance(measurement.outcomes, { cohortIsolation: true, equityChronology: measurement.equityChronology })
    expect(measurement.outcomes[0]).toMatchObject({ netPnl: 97, reductionExecutionIds: ['partial-reduction'], quantityReconciliation: { status: 'RECONCILED' } })
    expect(review.sample.completedTrades).toBe(1)
  })

  it('keeps winner and loser outcomes separate across positions and uses latest N', () => {
    const measurement = buildCanonicalPaperOutcomes([...roundTrip({ id: 'winner', pnl: 100, start: 8 }), ...roundTrip({ id: 'loser', pnl: -50, start: 12 })])
    expect(measurement.outcomes.map((outcome) => outcome.netPnl)).toEqual([97, -53])
    expect(latestCanonicalOutcomes(measurement, 1).map((outcome) => outcome.id)).toEqual(['paper-outcome-loser-entry'])
  })

  it('reconstructs only executions whose recording and source timestamps were visible at the exact cutoff', () => {
    const rows = historicalFixture()
    const measurement = buildCanonicalPaperOutcomes(rows, { asOf: at(10) })
    expect(measurement.outcomes.map(({ id }) => id)).toEqual(['paper-outcome-known-entry'])
    expect(measurement.history).toMatchObject({ asOf: at(10), latest: false, returnedCount: 4 })
    expect(measurement.equityChronology.status).toBe('COMPLETE')
    expect(measurement.equityChronology.points.map(({ executionId }) => executionId)).not.toContain('late-recording-close')
    expect(measurement.equityChronology.points.map(({ executionId }) => executionId)).not.toContain('later-evidence-close')
    expect(buildCanonicalPaperOutcomes(rows).outcomes).toHaveLength(3)
  })

  it('withholds historical account drawdown when an execution lacks a verifiable recording time', () => {
    const rows = historicalFixture()
    rows[3].createdAt = null
    const measurement = buildCanonicalPaperOutcomes(rows, { asOf: at(10) })
    expect(measurement.history).toMatchObject({ status: 'INCOMPLETE', latest: false })
    expect(measurement.outcomes).toHaveLength(1)
    const review = reviewPaperPerformance(measurement.outcomes, { asOf: at(10), equityChronology: measurement.equityChronology })
    expect(review.performance).toMatchObject({ netRealizedPnl: 97, drawdownStatus: 'UNAVAILABLE', maximumDrawdownPct: null })
  })

  it('fails R closed when immutable entry risk is missing', () => {
    const outcome = buildCanonicalPaperOutcomes(roundTrip({ plannedRisk: null })).outcomes[0]
    expect(outcome).toMatchObject({ immutablePlannedRisk: null, rMultiple: null })
  })

  it('excludes missing and mixed immutable attribution from comparable metrics', () => {
    const missing = buildCanonicalPaperOutcomes(roundTrip({ attrs: attribution({ strategyFingerprint: null }) }))
    expect(missing.comparableOutcomes).toEqual([])
    expect(missing.excludedOutcomes[0].reason).toBe('ATTRIBUTION_MISSING')
    const mixedRows = roundTrip()
    mixedRows[0].payload.attribution.strategyFingerprint = 'strategy-a'
    mixedRows.push(execution({ executionId: 'scale-entry', executionType: 'entry', quantity: 1, fees: 0, cashImpact: -100, plannedRisk: 2, attribution: attribution({ strategyFingerprint: 'strategy-b' }), evidenceTimestamp: at(10), equityBefore: 100000, equityAfter: 100000 }))
    mixedRows.sort((left, right) => Date.parse(left.evidenceTimestamp) - Date.parse(right.evidenceTimestamp))
    const mixed = buildCanonicalPaperOutcomes(mixedRows)
    expect(mixed.outcomes[0].attribution.status).toBe('MIXED')
    expect(reviewPaperPerformance(mixed.outcomes, { cohortIsolation: true, equityChronology: mixed.equityChronology }).sample.completedTrades).toBe(0)
  })

  it('derives peak, drawdown, and recovery only from complete canonical account equity chronology', () => {
    const outcomes = buildCanonicalPaperOutcomes([...roundTrip({ id: 'one', start: 8 }), ...roundTrip({ id: 'two', pnl: -10000, start: 12 })])
    const review = reviewPaperPerformance(outcomes.outcomes, { cohortIsolation: true, equityChronology: { status: 'COMPLETE', points: [100000, 120000, 90000, 110000, 125000].map((equity, index) => ({ equity, index, timestamp: at(index + 1) })) } })
    expect(review.performance).toMatchObject({ drawdownStatus: 'AVAILABLE', maximumDrawdownPct: 25, accountEquityDrawdown: { maximumDrawdownPeakEquity: 120000, troughEquity: 90000, recoveryStatus: 'RECOVERED', endingEquity: 125000 } })
    const unavailable = reviewPaperPerformance(outcomes.outcomes, { cohortIsolation: true, equityChronology: { status: 'INCOMPLETE', points: [] } })
    expect(unavailable.performance).toMatchObject({ drawdownStatus: 'UNAVAILABLE', maximumDrawdownPct: null })
  })

  it('keeps exact manifest cohorts isolated from unrelated experiment, account, and tenant input', () => {
    const edge = attribution({ experimentId: 'EDGE.2', observationId: 'edge-a', manifestFingerprint: 'manifest-a' })
    const other = attribution({ experimentId: 'BREAKOUT.1', observationId: 'breakout-a', manifestFingerprint: 'manifest-b' })
    const measurement = buildCanonicalPaperOutcomes([...roundTrip({ id: 'edge', attrs: edge, start: 8 }), ...roundTrip({ id: 'other', attrs: other, start: 12 })])
    const exact = measurement.outcomes.filter((outcome) => outcome.forwardObservation?.experimentId === 'EDGE.2' && outcome.forwardObservation?.manifestFingerprint === 'manifest-a')
    expect(exact).toHaveLength(1)
    expect(exact[0].attribution.status).toBe('MIXED')
    expect(measurement.comparableOutcomes.map((outcome) => outcome.experimentId)).toEqual(['BREAKOUT.1'])
    expect(reviewPaperPerformance(measurement.outcomes, { cohortIsolation: true, equityChronology: measurement.equityChronology }).status).toBe('INSUFFICIENT_SAMPLE')
  })

  it('reads history beyond the former default cap and returns the actual latest N records', async () => {
    const rows = Array.from({ length: 205 }, (_, index) => ({ id: `execution-${String(index).padStart(3, '0')}`, organization_id: 'org-a', team_workspace_id: 'team-a', account_id: 'paper-a', user_id: 'user-a', position_id: `position-${index}`, execution_type: 'entry', symbol: 'AAPL', side: 'buy', quantity: 1, fill_price: 1, fees: 0, cash_impact: -1, realized_pnl_delta: 0, evidence_timestamp: at(1), engine_version: 'test', payload: {}, created_at: new Date(Date.UTC(2026, 8, 1, 0, index)).toISOString() }))
    const database = {
      connected: true,
      transaction: async (callback) => callback(database),
      query: async (sql, params) => {
        if (!String(sql).includes('atlas_paper_executions')) throw new Error('unexpected query')
        const scoped = rows.filter((row) => row.organization_id === params[0] && row.team_workspace_id === params[1] && row.account_id === params[2] && row.user_id === params[3])
        return String(sql).includes('ORDER BY created_at DESC') ? { rows: scoped.slice(-(params[4] ?? scoped.length)) } : { rows: scoped }
      },
    }
    const repository = createCanonicalPaperLedgerRepository({ database })
    const scope = { tenantContext: { organizationId: 'org-a', teamWorkspaceId: 'team-a', userId: 'user-a' }, accountId: 'paper-a', userId: 'user-a' }
    const complete = await repository.readExecutionHistory(scope)
    const latest = await repository.readExecutionHistory({ ...scope, limit: 5 })
    expect(complete).toMatchObject({ history: { status: 'COMPLETE', returnedCount: 205 }, executions: expect.any(Array) })
    expect(latest).toMatchObject({ history: { status: 'WINDOWED', returnedCount: 5, hasEarlier: true, latest: true } })
    expect(latest.executions.map((row) => row.executionId)).toEqual(['execution-200', 'execution-201', 'execution-202', 'execution-203', 'execution-204'])
  })
})

describe('historical paper reports', () => {
  it.each([createPaperPerformanceReviewHandler, createPaperLearningHandler])('replays scoped history before calculating results', async (createHandler) => {
    const readExecutionHistory = vi.fn(async () => ({ executions: historicalFixture(), history: { status: 'COMPLETE', returnedCount: 6, latest: true } }))
    const getForwardObservationManifest = vi.fn()
    const user = { id: 'user-a', status: 'active' }
    const handler = createHandler({ env: { NODE_ENV: 'test' }, ledgerRepository: { persistenceMode: 'postgresql', readExecutionHistory },
      opportunityRepository: { getForwardObservationManifest },
      authProvider: { authenticate: async () => ({ ok: true, user, session: { userId: user.id, status: 'active', expiresAt: '2099-01-01T00:00:00Z' } }) },
      authorizationService: { assert: () => ({ allowed: true }) },
      organizationMembershipRepository: { getMembership: async () => ({ organizationId: 'org-a', userId: user.id, role: 'viewer', status: 'active' }) },
      repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() },
    })
    const request = { httpMethod: 'GET', headers: { authorization: 'Bearer test-token' },
      queryStringParameters: { organizationId: 'org-a', accountId: 'paper-portfolio', asOf: '2026-09-24T06:00:00-04:00' } }
    for (const asOf of ['2026-09-24', '2026-09-24T10:00:00', '2026-02-30T10:00:00Z']) {
      expect((await handler({ ...request, queryStringParameters: { ...request.queryStringParameters, asOf } })).statusCode).toBe(400)
    }
    expect(readExecutionHistory).not.toHaveBeenCalled()
    const response = await handler(request)
    expect(response.statusCode).toBe(200)
    const { data } = JSON.parse(response.body)
    expect(data).toMatchObject({ asOf: at(10), sample: { completedTrades: 1 },
      history: { status: 'COMPLETE', returnedCount: 4, latest: false, asOf: at(10) }, forwardObservation: null })
    if (createHandler === createPaperPerformanceReviewHandler) {
      expect(data.rNormalized).toMatchObject({ status: 'AVAILABLE', validOutcomes: 1, metrics: { averageR: 4.85 } })
      const latest = JSON.parse((await handler({ ...request, queryStringParameters: {
        organizationId: 'org-a', accountId: 'paper-portfolio', asOf: at(12),
      } })).body).data
      expect(latest.cohortIsolation.status).toBe('INCOMPATIBLE')
      expect(latest.rNormalized).toMatchObject({ status: 'UNAVAILABLE', metrics: null })
      expect(readExecutionHistory).toHaveBeenCalledTimes(2)
    } else expect(readExecutionHistory).toHaveBeenCalledOnce()
    expect(data.outcomeContract.equityChronology.points.map(({ executionId }) => executionId)).not.toContain('late-recording-close')
    expect(getForwardObservationManifest).not.toHaveBeenCalled()
    expect(readExecutionHistory).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'paper-portfolio', userId: user.id,
      tenantContext: expect.objectContaining({ organizationId: 'org-a' }) }))
  })
})
