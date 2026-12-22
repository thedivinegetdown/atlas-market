import { describe, expect, it, vi } from 'vitest'
import { buildLongTermForwardObservation, readBoundBenchmarkMark, summarizeLongTermForwardPrices } from '../lib/intelligence/longTermRecommendationBenchmark.js'
import { createLongTermRecommendationRepository } from '../lib/intelligence/longTermRecommendationRepository.js'

const now = '2026-11-30T15:01:00Z'
const initialPrice = { value: 100, source: 'twelvedata', dataStatus: 'LIVE', mic: 'XNAS', currency: 'USD', asOf: '2026-11-27T15:00:00Z' }
const targetMark = { symbol: 'AAPL', ...initialPrice, value: 110, asOf: '2026-11-30T15:00:30Z' }
const benchmarkMark = { symbol: 'VTI', mic: 'ARCX', currency: 'USD', value: 210, source: 'twelvedata', dataStatus: 'LIVE', asOf: '2026-11-30T15:00:35Z' }
const evidence = { symbol: 'AAPL', decisionDomain: 'LONG_TERM_INVESTMENT', eligibility: 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW',
  decision: { recommendation: 'WAIT' }, sources: { price: initialPrice },
  benchmark: { status: 'CAPTURED_AT_SAVE_REVIEW', mark: { ...benchmarkMark, value: 200, asOf: '2026-11-27T15:00:05Z' } } }

describe('long-term forward price evidence', () => {
  it('reconstructs sampled drawdown and benchmark coverage from forward marks and excludes mismatched records', () => {
    const review = { id: 'saved-a', payload: { accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', symbol: 'AAPL',
      reviewedAt: '2026-11-27T15:00:30Z', evidence } }
    function saved(day, value, benchmarkValue, recordId = 'saved-a') {
      const asOf = `2026-11-${day}T15:00:00Z`
      return { payload: { accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', symbol: 'AAPL', recordId,
        observation: { classification: 'PRICE_ONLY_QUOTE_COMPARISON', observedAt: asOf, targetReturnPercent: 999, decisionAction: 'WAIT',
          marks: { target: { ...targetMark, asOf, value }, benchmark: benchmarkValue == null ? null : { ...benchmarkMark, asOf, value: benchmarkValue } } } } }
    }
    const result = summarizeLongTermForwardPrices(review, [saved(30, 99, null), saved(28, 110, 205), saved(29, 200, 220, 'other-id'),
      saved(27, 98, 203), null])
    expect(result).toMatchObject({ status: 'SAMPLED', targetCount: 2, comparisonCount: 1, excludedCount: 3,
      latest: { asOf: '2026-11-30T15:00:00Z', relativeReturnPoints: null } })
    expect(result.latest.targetReturnPercent).toBeCloseTo(-1)
    expect(result.sampledDrawdownPercent).toBeCloseTo(-10)
    expect(result.waitComparison).toMatchObject({ basis: 'PRICE_ONLY', asOf: '2026-11-30T15:00:00Z', cashReturnPercent: 0 })
    expect(result.waitComparison.investmentMinusCashPoints).toBeCloseTo(-1)
    const duplicate = summarizeLongTermForwardPrices(review, [saved(30, 99, 209), saved(30, 111, 210)])
    expect(duplicate).toMatchObject({ status: 'INSUFFICIENT_OBSERVATIONS', excludedCount: 2, waitComparison: null })
    const sameTarget=saved(30,110,210),differentBenchmarkTime=saved(30,110,210)
    differentBenchmarkTime.payload.observation.marks.benchmark.asOf='2026-11-30T14:59:55Z'
    const ambiguous=summarizeLongTermForwardPrices(review,[sameTarget,differentBenchmarkTime])
    expect(ambiguous).toMatchObject({status:'SAMPLED',targetCount:1,comparisonCount:0,latest:{benchmarkReturnPercent:null,relativeReturnPoints:null}})
    expect(ambiguous.latest.targetReturnPercent).toBeCloseTo(10)
    const buyReview = { ...review, payload: { ...review.payload, evidence: { ...evidence, decision: { recommendation: 'BUY' } } } }
    expect(summarizeLongTermForwardPrices(buyReview, [saved(30, 110, null)])).toMatchObject({ status: 'SAMPLED', waitComparison: null })
    const unrelated = summarizeLongTermForwardPrices(review, [saved(30, 110, null, 'other-id')])
    expect(unrelated).toMatchObject({ status: 'INSUFFICIENT_OBSERVATIONS', waitComparison: null })
  })

  it('calculates target and aligned benchmark moves for an immutable reviewed record', () => {
    const before = JSON.stringify(evidence)
    const result = buildLongTermForwardObservation({ evidence, targetMark, benchmarkMark, observedAt: now })
    expect(result).toMatchObject({ status: 'COMPARISON_AVAILABLE', classification: 'PRICE_ONLY_QUOTE_COMPARISON', decisionAction: 'WAIT',
      boundaries: { actualOwnerInvestment: false, simulatedFill: false, dividendsIncluded: false, corporateActionsIncluded: false, liveBrokerExecution: 'NEVER' } })
    expect(result.targetReturnPercent).toBeCloseTo(10)
    expect(result.benchmarkReturnPercent).toBeCloseTo(5)
    expect(result.relativeReturnPoints).toBeCloseTo(5)
    expect(JSON.stringify(evidence)).toBe(before)
  })

  it('recomputes saved cash-inclusive figures from dated corporate-action evidence for accepted history rows', () => {
    const account = { accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', symbol: 'AAPL' }
    const review = { id: 'saved-a', payload: { ...account, reviewedAt: '2026-11-27T15:00:30Z', evidence } }
    const target = { ...targetMark, value: 55 }
    const corporateActions = { source: 'issuer fixture', reference: 'filings 1 and 2', quoteBasis: 'UNADJUSTED_PRICE',
      coveredFrom: initialPrice.asOf, coveredThrough: target.asOf, retrievedAt: now,
      events: [{ id: 'split', kind: 'SPLIT', reference: 'filing 1', value: 2, effectiveAt: '2026-11-28T12:00:00Z', availableAt: '2026-11-27T18:00:00Z' },
        { id: 'cash', kind: 'CASH_DISTRIBUTION', reference: 'filing 2', currency: 'USD', value: 1,
          effectiveAt: '2026-11-29T12:00:00Z', availableAt: '2026-11-28T18:00:00Z' }] }
    const saved = (adjustments) => ({ payload: { ...account, recordId: review.id, observation: {
      classification: 'PRICE_ONLY_QUOTE_COMPARISON', observedAt: now, marks: { target, benchmark: benchmarkMark },
      performance: { status: 'TARGET_ONLY', method: 'SPLIT_ADJUSTED_WITH_CASH_DISTRIBUTIONS', evaluatedAt: now,
        target: { totalReturnPercent: 999, priceReturnPercent: 999, evidence: adjustments } },
    } } })
    const observation = saved(corporateActions)
    const summary = summarizeLongTermForwardPrices(review, [observation])
    const [sample] = summary.samples
    expect(sample.targetReturnPercent).toBeCloseTo(-45)
    expect(sample.performance.target.priceReturnPercent).toBeCloseTo(10)
    expect(sample.performance.target.totalReturnPercent).toBeCloseTo(12)
    expect(sample.performance.benchmark).toBeNull()
    expect(summary.waitComparison).toMatchObject({ basis: 'CASH_INCLUSIVE', asOf: target.asOf, cashReturnPercent: 0 })
    expect(summary.waitComparison.investmentMinusCashPoints).toBeCloseTo(12)
    observation.payload.observation.performance.costs = { reference: 'legacy capture', entryBasisPoints: 99, exitBasisPoints: 88 }
    const legacy = summarizeLongTermForwardPrices(review, [observation]).cashInclusive.executionCostScenario
    expect(legacy).toMatchObject({ assumptionTiming: 'FORWARD_OBSERVATION', entryBasisPoints: 99, exitBasisPoints: 88 })
    const reviewed = (executionCostAssumptions) => ({ ...review, payload: { ...review.payload,
      evidence: { ...evidence, executionCostAssumptions } } })
    const pinned = summarizeLongTermForwardPrices(reviewed({ reference: 'review model', entryBasisPoints: 10, exitBasisPoints: 20 }), [observation])
    expect(pinned.cashInclusive.executionCostScenario).toMatchObject({ assumptionTiming: 'SAVE_REVIEW', entryBasisPoints: 10, exitBasisPoints: 20 })
    expect(pinned.waitComparison.netInvestmentMinusCashPoints).toBeCloseTo(11.668331668)
    const unconfigured = summarizeLongTermForwardPrices(reviewed(null), [observation])
    expect(unconfigured.cashInclusive.executionCostScenario).toBeNull()
    expect(unconfigured.waitComparison.netInvestmentMinusCashPoints).toBeNull()
    expect(summarizeLongTermForwardPrices(review, [observation, observation]).samples[0].performance).toBeNull()
    const lateEvidence = { ...corporateActions, events: [...corporateActions.events.slice(0, 1),
      { ...corporateActions.events[1], availableAt: '2026-12-01T12:00:00Z' }] }
    const lateSummary = summarizeLongTermForwardPrices(review, [saved(lateEvidence)])
    expect(lateSummary.samples[0].performance).toBeNull()
    expect(lateSummary.waitComparison.basis).toBe('PRICE_ONLY')
    expect(lateSummary.waitComparison.investmentMinusCashPoints).toBeCloseTo(-45)
    expect(observation.payload.observation.performance.target.totalReturnPercent).toBe(999)
  })

  it('compares cash-inclusive returns and measures drawdown only across compatible action evidence', () => {
    const account = { accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', symbol: 'AAPL' }
    const review = { id: 'saved-a', payload: { ...account, reviewedAt: '2026-11-27T15:00:30Z', evidence } }
    const firstTime = '2026-11-28T15:00:30Z'
    const split = { id: 'split', kind: 'SPLIT', reference: 'split disclosure', value: 2,
      effectiveAt: '2026-11-29T12:00:00Z', availableAt: '2026-11-27T18:00:00Z' }
    const distribution = { id: 'cash', kind: 'CASH_DISTRIBUTION', reference: 'distribution disclosure', currency: 'USD', value: 1,
      effectiveAt: '2026-11-30T12:00:00Z', availableAt: '2026-11-28T18:00:00Z' }
    const ledger = (from, through, events, retrievedAt) => ({ source: 'issuer fixture', reference: 'dated action ledger',
      quoteBasis: 'UNADJUSTED_PRICE', coveredFrom: from, coveredThrough: through, events, retrievedAt })
    function saved(target, benchmark, actions, benchmarkActions = null) {
      const observedAt = benchmark?.asOf ?? target.asOf
      return { payload: { ...account, recordId: review.id, observation: {
        classification: 'PRICE_ONLY_QUOTE_COMPARISON', observedAt, marks: { target, benchmark },
        performance: actions ? { status: benchmarkActions ? 'COMPARISON_AVAILABLE' : 'TARGET_ONLY',
          method: 'SPLIT_ADJUSTED_WITH_CASH_DISTRIBUTIONS', evaluatedAt: observedAt,
          target: { evidence: ledger(initialPrice.asOf, target.asOf, actions, observedAt) },
          benchmark: benchmarkActions ? { evidence: ledger(evidence.benchmark.mark.asOf, benchmark.asOf, benchmarkActions, observedAt) } : null,
        } : null,
      } } }
    }
    const first = { ...targetMark, asOf: firstTime, value: 120 }
    const latest = { ...targetMark, value: 54 }
    const latestRow = saved(latest, benchmarkMark, [split, distribution], [{ ...distribution, id: 'vti-cash', value: 2 }])
    const summary = summarizeLongTermForwardPrices(review, [latestRow, saved(first, null, [])])
    expect(summary.sampledDrawdownPercent).toBeCloseTo(-55)
    expect(summary.cashInclusive.targetReturnPercent).toBeCloseTo(10)
    expect(summary.cashInclusive.benchmarkReturnPercent).toBeCloseTo(6)
    expect(summary.cashInclusive.relativeReturnPoints).toBeCloseTo(4)
    expect(summary.cashInclusive.sampledDrawdownPercent).toBeCloseTo((110 / 120 - 1) * 100)

    const differentActions = saved(latest, null, [{ ...distribution, id: 'older-distribution',
      effectiveAt: '2026-11-28T12:00:00Z', availableAt: '2026-11-27T18:00:00Z' }, split, distribution])
    expect(summarizeLongTermForwardPrices(review, [differentActions, saved(first, null, [])]).cashInclusive.sampledDrawdownPercent).toBeNull()
    expect(summarizeLongTermForwardPrices(review, [latestRow, saved(first, null, null)]).cashInclusive.sampledDrawdownPercent).toBeNull()
    const earlyCash={...distribution,id:'earlier-cash',effectiveAt:'2026-11-28T12:00:00Z',availableAt:'2026-11-27T18:00:00Z'}
    const revisedReference=saved(latest,null,[{...earlyCash,reference:'substituted action reference'},split,distribution])
    expect(summarizeLongTermForwardPrices(review,[revisedReference,saved(first,null,[earlyCash])]).cashInclusive.sampledDrawdownPercent).toBeNull()
  })

  it('keeps missing original benchmark evidence explicit and rejects non-forward or substituted target quotes', () => {
    expect(buildLongTermForwardObservation({ evidence: { ...evidence, benchmark: { status: 'NOT_CAPTURED' } },
      targetMark, benchmarkMark, observedAt: now })).toMatchObject({ status: 'TARGET_ONLY', benchmarkReturnPercent: null, relativeReturnPoints: null })
    for (const invalid of [{ ...targetMark, asOf: initialPrice.asOf }, { ...targetMark, asOf: '2026-11-30T15:01:01Z' },
      { ...targetMark, source: 'alternate' }, { ...targetMark, symbol: 'MSFT' }, { ...targetMark, dataStatus: 'STALE' },
      { ...targetMark, mic: 'XNYS' }, { ...targetMark, currency: 'CAD' }]) {
      expect(buildLongTermForwardObservation({ evidence, targetMark: invalid, benchmarkMark, observedAt: now })).toMatchObject({
        status: 'INSUFFICIENT_EVIDENCE', targetReturnPercent: null,
      })
    }
    expect(buildLongTermForwardObservation({ evidence: { ...evidence, sources: { price: { ...initialPrice, mic: undefined } } },
      targetMark, benchmarkMark, observedAt: now })).toMatchObject({ status: 'INSUFFICIENT_EVIDENCE', reason: 'decision_time_quote_identity_required' })
    expect(buildLongTermForwardObservation({ evidence: { ...evidence, sources: { price: { ...initialPrice, source: 'unknown' } } },
      targetMark: { ...targetMark, source: 'unknown' }, benchmarkMark, observedAt: now })).toMatchObject({ status: 'INSUFFICIENT_EVIDENCE' })
    expect(buildLongTermForwardObservation({evidence:{...evidence,sources:{price:{...initialPrice,value:Number.MIN_VALUE}}},targetMark,benchmarkMark,observedAt:now})).toMatchObject({status:'INSUFFICIENT_EVIDENCE',reason:'invalid_forward_return'})
  })

  it('requires a source-observed NYSE Arca USD quote with fresh, aligned provenance', () => {
    const quote = { symbol: 'VTI', price: 210, instrumentIdentity: { mic: 'ARCX', currency: 'USD' },
      provenance: { provider: 'twelvedata', dataStatus: 'LIVE', observedAt: benchmarkMark.asOf, fallbackUsed: false } }
    expect(readBoundBenchmarkMark(quote, { now, targetPrice: targetMark })).toEqual(benchmarkMark)
    expect(readBoundBenchmarkMark({ ...quote, instrumentIdentity: { mic: 'XNYS', currency: 'USD' } }, { now, targetPrice: targetMark })).toBeNull()
    expect(readBoundBenchmarkMark({ ...quote, provenance: { ...quote.provenance, fallbackUsed: true } }, { now, targetPrice: targetMark })).toBeNull()
    expect(readBoundBenchmarkMark({ ...quote, provenance: { ...quote.provenance, observedAt: '2026-11-30T14:59:00Z' } }, { now, targetPrice: targetMark })).toBeNull()
  })

  it('appends at most one scoped observation per source day without editing the recommendation', async () => {
    const recordId = 'long-term-recommendation-0123456789abcdef0123456789abcdef'
    const scope = { organizationId: 'org-a', teamWorkspaceId: 'team-a', userId: 'owner-a', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }
    const recommendationRecord = { id: recordId, payload: { kind: 'long-term-recommendation-record-v1', evidence,
      accountId: scope.accountId, decisionDomain: scope.decisionDomain, symbol: evidence.symbol } }
    const observation = buildLongTermForwardObservation({ evidence, targetMark, benchmarkMark, observedAt: now })
    const stored = { id: 'observation-1', payload: { observation } }
    const query = vi.fn().mockResolvedValueOnce({ rows: [recommendationRecord] }).mockResolvedValueOnce({ rows: [recommendationRecord] }).mockResolvedValueOnce({ rows: [stored] })
      .mockResolvedValueOnce({ rows: [recommendationRecord] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [stored] }).mockResolvedValueOnce({ rows: [] })
    const repository = createLongTermRecommendationRepository({ database: { connected: true, query } })
    expect(await repository.findReviewed({ recordId, symbol: 'AAPL', scope })).toEqual(recommendationRecord)
    expect(await repository.saveObservation({ recommendationRecord, observation, scope })).toMatchObject({ idempotent: false })
    expect(await repository.saveObservation({ recommendationRecord, observation, scope })).toMatchObject({ idempotent: true, record: stored })
    expect(query.mock.calls[0][1]).toEqual([recordId, 'org-a', 'team-a', 'owner-a', 'long-term-recommendation-record-v1', 'fidelity-roth-ira', 'LONG_TERM_INVESTMENT', 'AAPL'])
    expect(query.mock.calls[2][0]).toContain('ON CONFLICT (id) DO NOTHING')
    expect(query.mock.calls[2][1][0]).toBe(query.mock.calls[4][1][0])
    expect(query.mock.calls[2][1][1]).toMatchObject({ kind: 'long-term-recommendation-observation-v1', recordId, observationDate: '2026-11-30' })
    expect(await repository.saveObservation({recommendationRecord,observation,scope:{...scope,userId:'other-owner'}})).toBeNull()
    expect(query.mock.calls.map(([sql]) => sql).join('\n')).not.toMatch(/UPDATE atlas_operator_actions|DO UPDATE/i)
  })
})
