import { isResearchObservationEvidence, isResearchObservationScope } from './researchObservationContract.js'
import { VTI_IDENTITY } from '../research/fundEvidenceRegistry.js'
import { reconstructLongTermTotalReturn } from './longTermTotalReturn.js'
import { getLongTermCompanyProviderIdentity, identifiedSource } from './longTermCompanyQuoteEvidence.js'
import { LONG_TERM_QUOTE_AGE_MS } from './longTermPortfolioPricing.js'
import { commonSplitAdjustedBasis } from './corporateActionEvidence.js'
import { retainedCorporateActions } from './retainedCorporateActions.js'

export const LONG_TERM_INVESTMENT_BENCHMARK = VTI_IDENTITY

const BENCHMARK_PROVIDER_IDENTITY = Object.freeze({ exchange: 'NYSE', compatibleMics: Object.freeze(['ARCX']),
  responseExchanges: Object.freeze(['NYSE ARCA']) })

const BENCHMARK_PRICE_WINDOW_MS = LONG_TERM_QUOTE_AGE_MS
const MINIMUM_MARK_INTERVAL_MS = 24 * 60 * 60_000
const PRICE_ONLY = 'PRICE_ONLY_QUOTE_COMPARISON'
const hasSource = identifiedSource

export function isCurrentResearchMark(symbol, mark, now) {
  const mics = symbol === LONG_TERM_INVESTMENT_BENCHMARK.symbol ? [LONG_TERM_INVESTMENT_BENCHMARK.mic]
    : getLongTermCompanyProviderIdentity(symbol)?.compatibleMics
  const age = Date.parse(now) - Date.parse(mark?.asOf)
  return Boolean(mark?.symbol === symbol && mics?.includes(mark.mic) && mark.currency === 'USD'
    && mark.dataStatus === 'LIVE' && identifiedSource(mark.source) && Number.isFinite(mark.value) && mark.value > 0
    && Number.isFinite(age) && age >= 0 && age <= BENCHMARK_PRICE_WINDOW_MS)
}

export function hasAlignedResearchReference(evidence, now = evidence?.observedAt) {
  const symbol = evidence?.symbol
  const target = evidence?.sources?.price
  const benchmark = evidence?.benchmark?.mark
  return Boolean(symbol && symbol !== LONG_TERM_INVESTMENT_BENCHMARK.symbol
    && evidence.benchmark?.status === 'CAPTURED_AT_SAVE_REVIEW'
    && isCurrentResearchMark(symbol, target, now) && isCurrentResearchMark(LONG_TERM_INVESTMENT_BENCHMARK.symbol, benchmark, now)
    && Math.abs(Date.parse(target.asOf) - Date.parse(benchmark.asOf)) <= BENCHMARK_PRICE_WINDOW_MS)
}

export async function captureLongTermBenchmark({ marketDataService, targetPrice, clock }) {
  const targetAge = Date.parse(clock()) - Date.parse(targetPrice?.asOf)
  if (targetPrice?.dataStatus !== 'LIVE' || !Number.isFinite(targetAge) || targetAge < 0 || targetAge > BENCHMARK_PRICE_WINDOW_MS) return null
  const mark = await acquireLongTermVtiMark({ marketDataService, clock })
  return mark && Math.abs(Date.parse(mark.asOf) - Date.parse(targetPrice.asOf)) <= BENCHMARK_PRICE_WINDOW_MS ? mark : null
}

export async function acquireLongTermVtiMark({ marketDataService, clock }) {
  let quote
  try {
    quote = await marketDataService.getQuote(LONG_TERM_INVESTMENT_BENCHMARK.symbol, {
      assetType: 'etf', providerIdentity: BENCHMARK_PROVIDER_IDENTITY, strictResearchQuote: true,
    })
  } catch {
    return null
  }
  return readVtiMark(quote, clock())
}

export function readBoundBenchmarkMark(quote, { now, targetPrice } = {}) {
  const mark = readVtiMark(quote, now)
  return mark && Math.abs(Date.parse(mark.asOf) - Date.parse(targetPrice?.asOf)) <= BENCHMARK_PRICE_WINDOW_MS ? mark : null
}

function readVtiMark(quote, now) {
  const benchmark = LONG_TERM_INVESTMENT_BENCHMARK
  const seen = Date.parse(quote?.provenance?.observedAt)
  const age = Date.parse(now) - seen
  if (quote?.symbol !== benchmark.symbol || quote?.instrumentIdentity?.mic !== benchmark.mic
    || (quote.researchQuote === true && (quote.marketOpen !== true || quote.priceBasis !== 'AS_TRADED_AT_OBSERVATION'
      || quote.provenance?.sourceTimestampStatus !== 'VALID' || quote.provenance.sourceObservedAt !== quote.provenance.observedAt))
    || quote?.instrumentIdentity?.currency !== benchmark.currency || quote?.provenance?.dataStatus !== 'LIVE'
    || quote?.provenance?.fallbackUsed !== false || !hasSource(quote.provenance.provider)
    || !Number.isFinite(quote.price) || quote.price <= 0
    || !Number.isFinite(age) || age < 0 || age > BENCHMARK_PRICE_WINDOW_MS) return null
  return Object.freeze({ symbol: benchmark.symbol, value: quote.price, asOf: quote.provenance.observedAt,
    source: quote.provenance.provider, mic: benchmark.mic, currency: benchmark.currency, dataStatus: 'LIVE',
    ...(quote.priceBasis ? { priceBasis: quote.priceBasis } : {}) })
}

export function buildLongTermForwardObservation({ evidence, targetMark, benchmarkMark = null, observedAt } = {}) {
  const research = isResearchObservationEvidence(evidence)
  const base = { ...(research ? { researchOnly: true } : {}), classification: PRICE_ONLY, status: 'INSUFFICIENT_EVIDENCE', observedAt,
    decisionAction: evidence?.decision?.recommendation ?? null, symbol: evidence?.symbol ?? null,
    targetReturnPercent: null, benchmarkReturnPercent: null, relativeReturnPoints: null,
    boundaries: Object.freeze({ actualOwnerInvestment: false, simulatedFill: false, dividendsIncluded: false,
      corporateActionsIncluded: false, executionCostsIncluded: false, automaticExecution: false, liveBrokerExecution: 'NEVER' }) }
  const initial = evidence?.sources?.price
  const initialTime = Date.parse(initial?.asOf)
  const targetTime = Date.parse(targetMark?.asOf)
  const now = Date.parse(observedAt)
  if (!initial?.mic || initial.currency !== 'USD') return Object.freeze({ ...base, reason: 'decision_time_quote_identity_required' })
  if ((!research && (evidence?.eligibility !== 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW' || evidence?.decisionDomain !== 'LONG_TERM_INVESTMENT'))
    || (research && !(initialTime <= Date.parse(evidence.observedAt) && targetTime > Date.parse(evidence.observedAt)))
    || targetMark?.symbol !== evidence?.symbol || (initial?.symbol && initial.symbol !== evidence.symbol) || initial?.dataStatus !== 'LIVE' || targetMark?.dataStatus !== 'LIVE'
    || targetMark?.mic !== initial.mic || targetMark?.currency !== initial.currency
    || !hasSource(initial?.source) || targetMark?.source !== initial.source || ![initial?.value, targetMark?.value].every((value) => Number.isFinite(value) && value > 0)
    || ![initialTime, targetTime, now].every(Number.isFinite) || targetTime > now || now - targetTime > BENCHMARK_PRICE_WINDOW_MS
    || targetTime - initialTime < MINIMUM_MARK_INTERVAL_MS) return Object.freeze({ ...base, reason: 'qualified_forward_target_quote_required' })
  if (!Number.isFinite(targetMark.value / initial.value * 100)) return Object.freeze({ ...base, reason: 'invalid_forward_return' })
  const initialBenchmark = evidence.benchmark?.status === 'CAPTURED_AT_SAVE_REVIEW' ? evidence.benchmark.mark : null
  const { symbol, mic, currency } = LONG_TERM_INVESTMENT_BENCHMARK
  const benchmarkAligned = [initialBenchmark, benchmarkMark].every((mark) => mark?.symbol === symbol && mark.mic === mic
    && mark.currency === currency && mark.dataStatus === 'LIVE') && hasSource(initialBenchmark.source) && initialBenchmark.source === benchmarkMark.source
    && [initialBenchmark.value, benchmarkMark.value].every((value) => Number.isFinite(value) && value > 0)
    && Math.abs(Date.parse(initialBenchmark.asOf) - initialTime) <= BENCHMARK_PRICE_WINDOW_MS
    && Math.abs(Date.parse(benchmarkMark.asOf) - targetTime) <= BENCHMARK_PRICE_WINDOW_MS
    && Date.parse(benchmarkMark.asOf) <= now
    && now - Date.parse(benchmarkMark.asOf) <= BENCHMARK_PRICE_WINDOW_MS
    && Number.isFinite((benchmarkMark.value / initialBenchmark.value - 1) * 100)
  const observation = Object.freeze({ ...base, status: benchmarkAligned ? 'COMPARISON_AVAILABLE' : 'TARGET_ONLY',
    reason: benchmarkAligned ? null : evidence.benchmark?.status === 'NOT_APPLICABLE_SELF_COMPARISON'
      ? 'self_comparison_not_applicable' : 'aligned_decision_and_observation_benchmark_marks_required',
    marks: Object.freeze({ target: targetMark, benchmark: benchmarkAligned ? benchmarkMark : null }),
  })
  return applyComparableForwardPerformance(evidence, observation)
}

function splitAdjustedReturn(initial, terminal) {
  if (!commonSplitAdjustedBasis(initial, terminal)) return null
  const result = (terminal.value / initial.value - 1) * 100
  return Number.isFinite(result) ? result : null
}

export function applyComparableForwardPerformance(evidence, observation, performance = null) {
  const price = (role, initial, terminal) => {
    const review = performance?.corporateActionCoverage?.[role]
    if (review?.status === 'UNVERIFIED' || ['FRACTIONAL_ENTITLEMENT_UNRESOLVED', 'QUOTE_BASIS_INCOMPATIBLE'].includes(review?.reason)) return null
    return performance?.[role]?.priceReturnPercent ?? splitAdjustedReturn(initial, terminal)
  }
  const target = price('target', evidence?.sources?.price, observation.marks?.target)
  const benchmark = price('benchmark', evidence?.benchmark?.mark, observation.marks?.benchmark)
  const reference = evidence?.sources?.price
  const original = reference && !reference.symbol && evidence?.symbol === observation.symbol ? { ...reference, symbol: evidence.symbol } : reference
  const targetActions = performance?.corporateActionCoverage?.target
    ?? retainedCorporateActions(original, observation.marks?.target, observation.observedAt)
  const benchmarkActions = performance?.corporateActionCoverage?.benchmark
    ?? retainedCorporateActions(evidence?.benchmark?.mark, observation.marks?.benchmark, observation.observedAt)
  return Object.freeze({ ...observation, targetReturnPercent: target, benchmarkReturnPercent: benchmark,
    relativeReturnPoints: Number.isFinite(target) && Number.isFinite(benchmark) ? target - benchmark : null,
    priceComparability: !Number.isFinite(target) ? 'TARGET_BASIS_UNVERIFIED'
      : observation.marks?.benchmark && !Number.isFinite(benchmark) ? 'BENCHMARK_BASIS_UNVERIFIED' : 'COMPARABLE',
    ...(performance ? { performance } : {}),
    ...(targetActions || benchmarkActions ? { corporateActionEvidence: { target: targetActions, benchmark: benchmarkActions } } : {}) })
}

function sampledDrawdown(openingValue, values) {
  if (values.length < 2) return null
  let peak = openingValue
  let lowest = 0
  for (const value of values) {
    peak = Math.max(peak, value)
    lowest = Math.min(lowest, (value / peak - 1) * 100)
  }
  return lowest
}

function matchingActionEvents(next, prior, earlierTime, splitsOnly = false) {
  if (!next || !prior || next.source !== prior.source || next.quoteBasis !== prior.quoteBasis) return false
  const includes = event => !splitsOnly || event.kind === 'SPLIT'
  const earlier = prior.events.filter(includes)
  const prefix = next.events.filter(event => includes(event) && Date.parse(event.effectiveAt) <= earlierTime)
  return prefix.length === earlier.length && prefix.every((event, index) => {
    const previous = earlier[index]
    return event.id === previous.id && event.kind === previous.kind && event.value === previous.value
      && event.currency === previous.currency && event.reference === previous.reference
      && event.revision?.status === previous.revision?.status && event.revision?.replacesId === previous.revision?.replacesId
      && event.sourceUrl === previous.sourceUrl && Date.parse(event.effectiveAt) === Date.parse(previous.effectiveAt)
      && Date.parse(event.availableAt) === Date.parse(previous.availableAt)
  })
}

function priceSeriesComparable(samples) {
  return samples.every((sample, index) => {
    if (!Number.isFinite(sample.targetReturnPercent)) return false
    if (index === 0) return true
    const previous = samples[index - 1]
    const earlier = previous.performance?.target?.evidence
    const current = sample.performance?.target?.evidence
    if (!earlier && !current) return true
    return matchingActionEvents(current, earlier, Date.parse(previous.marks.target.asOf), true)
  })
}

function quoteBasisAgrees(left, right) {
  return left?.priceBasis === right?.priceBasis && left?.splitAdjustment?.reference === right?.splitAdjustment?.reference
    && left?.splitAdjustment?.adjustedThrough === right?.splitAdjustment?.adjustedThrough
    && left?.splitAdjustment?.verified === right?.splitAdjustment?.verified
}

function cashInclusiveSummary(samples) {
  const latest = samples.at(-1)
  const performance = latest?.performance
  if (!Number.isFinite(performance?.target?.totalReturnPercent)) return null
  const compatible = samples.every(({ performance: current }, index) => {
    const actions = current?.target?.evidence
    if (!actions || !Number.isFinite(current.target.totalReturnPercent)) return false
    if (index === 0) return true
    const previous = samples[index - 1]
    return matchingActionEvents(actions, previous.performance?.target?.evidence, Date.parse(previous.marks.target.asOf))
  })
  const targetNet = performance.target.netScenarioPercent
  const benchmarkNet = performance.benchmark?.netScenarioPercent ?? null
  const executionCostScenario = Number.isFinite(targetNet) && performance.costs ? {
    ...performance.costs,
    assumptionTiming: performance.costAssumptionTiming,
    targetReturnPercent: targetNet,
    benchmarkReturnPercent: benchmarkNet,
    relativeReturnPoints: Number.isFinite(benchmarkNet) ? targetNet - benchmarkNet : null,
  } : null
  return {
    asOf: latest.marks.target.asOf,
    targetReturnPercent: performance.target.totalReturnPercent,
    benchmarkReturnPercent: performance.benchmark?.totalReturnPercent ?? null,
    relativeReturnPoints: performance.grossRelativePoints,
    executionCostScenario,
    sampledDrawdownPercent: compatible ? sampledDrawdown(100, samples.map(({ performance: current }) => 100 + current.target.totalReturnPercent)) : null,
  }
}

export function summarizeLongTermForwardPrices(record, observations) {
  const review = record?.payload
  const reviewTime = Date.parse(review?.reviewedAt ?? record?.created_at)
  const evidence = review?.evidence
  const research = isResearchObservationScope(review) && isResearchObservationEvidence(evidence)
  const base = { classification: PRICE_ONLY, status: 'INSUFFICIENT_OBSERVATIONS', targetCount: 0, comparisonCount: 0,
    excludedCount: 0, latest: null, samples: [], sampledDrawdownPercent: null, cashInclusive: null, waitComparison: null, observationLimit: research ? 370 : 25 }
  if (!record?.id || !Number.isFinite(reviewTime) || (!research && (review?.decisionDomain !== 'LONG_TERM_INVESTMENT' || review?.accountId !== 'fidelity-roth-ira')) || evidence?.symbol !== review.symbol || !Array.isArray(observations)) return base

  const pricesByTime = new Map()
  const conflictingTimes = new Set()
  const batch = (research ? observations.filter(row => row.payload?.observation?.classification === PRICE_ONLY) : observations).slice(0, base.observationLimit)
  for (const row of batch) {
    const payload = row?.payload
    if (payload?.recordId !== record.id || payload.accountId !== review.accountId || payload.decisionDomain !== review.decisionDomain
      || payload.symbol !== review.symbol || payload.observation?.classification !== PRICE_ONLY) continue
    const { marks, observedAt } = payload.observation
    const targetTime = Date.parse(marks?.target?.asOf)
    if (!(targetTime > reviewTime)) continue
    const aligned = buildLongTermForwardObservation({ evidence, targetMark: marks?.target, benchmarkMark: marks?.benchmark, observedAt })
    if (aligned.status === 'INSUFFICIENT_EVIDENCE' || conflictingTimes.has(targetTime)) continue
    const previous = pricesByTime.get(targetTime)
    if (!previous) {
      pricesByTime.set(targetTime, { ...aligned, performance: reconstructLongTermTotalReturn(evidence, aligned, payload.observation.performance) })
    } else if (previous.marks.target.value !== aligned.marks.target.value || !quoteBasisAgrees(previous.marks.target, aligned.marks.target)) {
      pricesByTime.delete(targetTime)
      conflictingTimes.add(targetTime)
    } else if (previous.marks.benchmark?.value !== aligned.marks.benchmark?.value || previous.marks.benchmark?.asOf !== aligned.marks.benchmark?.asOf
      || !quoteBasisAgrees(previous.marks.benchmark, aligned.marks.benchmark)) {
      // The target mark is identical, but the benchmark observation is ambiguous.
      // Keep the supported standalone move and withhold relative/total-return conclusions.
      const standalone=buildLongTermForwardObservation({evidence,targetMark:previous.marks.target,observedAt:previous.observedAt})
      pricesByTime.set(targetTime,{...standalone,performance:null})
    } else if (previous.performance) {
      // A duplicate quote cannot establish which corporate-action evidence was retained.
      pricesByTime.set(targetTime, { ...previous, performance: null })
    }
  }
  const ordered = [...pricesByTime.entries()].sort(([left], [right]) => left - right)
    .map(([, value]) => applyComparableForwardPerformance(evidence, value, value.performance))
  const latest = ordered.at(-1)
  if (!latest) return { ...base, excludedCount: batch.length }
  const cashInclusive = cashInclusiveSummary(ordered)
  const cashInclusiveReturn = cashInclusive?.targetReturnPercent
  const investmentReturn = cashInclusiveReturn ?? latest.targetReturnPercent
  // Compare the same initial capital over the same window, with an assumed zero return on cash.
  const waitComparison = latest.decisionAction === 'WAIT' && Number.isFinite(investmentReturn) ? {
    basis: cashInclusiveReturn == null ? 'PRICE_ONLY' : 'CASH_INCLUSIVE',
    asOf: latest.marks.target.asOf,
    cashReturnPercent: 0,
    investmentMinusCashPoints: investmentReturn,
    netInvestmentMinusCashPoints: cashInclusive?.executionCostScenario?.targetReturnPercent ?? null,
  } : null
  return { ...base, status: 'SAMPLED', targetCount: ordered.length, comparisonCount: ordered.filter(({ relativeReturnPoints }) => Number.isFinite(relativeReturnPoints)).length,
    excludedCount: batch.length - ordered.length, latest: { asOf: latest.marks.target.asOf, targetReturnPercent: latest.targetReturnPercent,
      benchmarkReturnPercent: latest.benchmarkReturnPercent, relativeReturnPoints: latest.relativeReturnPoints },
    samples: ordered, sampledDrawdownPercent: priceSeriesComparable(ordered)
      ? sampledDrawdown(100, ordered.map(({ targetReturnPercent }) => 100 + targetReturnPercent)) : null,
    cashInclusive, waitComparison }
}

export function summarizeResearchHorizons(record, observations) {
  if (!isResearchObservationEvidence(record?.payload?.evidence)) return []
  const reviewTime = Date.parse(record.payload.reviewedAt)
  const { samples } = summarizeLongTermForwardPrices(record, observations)
  return [7, 30, 90, 365].map(days => {
    const sample = samples.find(item => Date.parse(item.marks.target.asOf) >= reviewTime + days * 86_400_000)
    const totalRelative = sample?.performance?.grossRelativePoints ?? null
    const priceRelative = sample?.relativeReturnPoints ?? null
    const relative = totalRelative ?? priceRelative
    return { days, elapsedDays: sample ? Math.floor((Date.parse(sample.marks.target.asOf) - reviewTime) / 86_400_000) : null,
      asOf: sample?.marks.target.asOf ?? null, targetReturnPercent: sample?.targetReturnPercent ?? null,
      benchmarkReturnPercent: sample?.benchmarkReturnPercent ?? null, totalReturnPercent: sample?.performance?.target?.totalReturnPercent ?? null,
      benchmarkTotalReturnPercent: sample?.performance?.benchmark?.totalReturnPercent ?? null,
      priceRelativePoints:priceRelative,totalRelativePoints:totalRelative,
      comparisonBasis:totalRelative!=null?'CASH_INCLUSIVE':priceRelative!=null?'PRICE_ONLY':null,
      comparisonOutcome:Number.isFinite(relative)?relative>0?'ABOVE_BENCHMARK':relative<0?'BELOW_BENCHMARK':'MATCHED_BENCHMARK':null }
  })
}
