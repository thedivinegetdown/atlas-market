const MAX_EVENTS = 128
const METHOD = 'SPLIT_ADJUSTED_WITH_CASH_DISTRIBUTIONS'

export function normalizeLongTermExecutionCosts(assumptions) {
  const { reference, entryBasisPoints, exitBasisPoints } = assumptions ?? {}
  if (typeof reference !== 'string' || !reference.trim()
    || ![entryBasisPoints, exitBasisPoints].every((value) => Number.isFinite(value) && value >= 0 && value < 10_000)) return null
  return Object.freeze({ reference: reference.trim(), entryBasisPoints, exitBasisPoints })
}

function cashInclusiveReturn({ initial, terminal, ledger, observedAt, evaluatedAt, costs }) {
  const from = Date.parse(initial?.asOf)
  const through = Date.parse(terminal?.asOf)
  const captured = Date.parse(observedAt)
  const evaluated = Date.parse(evaluatedAt)
  const retrieved = Date.parse(ledger?.retrievedAt)
  if (typeof ledger?.source !== 'string' || !ledger.source.trim() || typeof ledger.reference !== 'string' || !ledger.reference.trim()
    || ledger.complete !== true || ledger.fractionalEntitlement === 'UNRESOLVED'
    || [initial, terminal].some(mark => mark?.priceBasis && mark.priceBasis !== 'AS_TRADED_AT_OBSERVATION')
    || ledger.quoteBasis !== 'UNADJUSTED_PRICE'
    || ![from, through, captured, retrieved, evaluated].every(Number.isFinite) || through <= from || captured < through
    || evaluated < captured || retrieved < through || retrieved > evaluated
    || ![initial, terminal].every((mark) => Number.isFinite(mark?.value) && mark.value > 0
      && mark.mic === ledger.mic && mark.currency === ledger.currency && mark.source === ledger.quoteSource)
    || terminal.symbol !== ledger.symbol || !(Date.parse(ledger.coveredFrom) <= from) || !(Date.parse(ledger.coveredThrough) >= through)
    || !Array.isArray(ledger.events) || ledger.events.length > MAX_EVENTS) return null
  const events = [...ledger.events].sort((left, right) => Date.parse(left?.effectiveAt) - Date.parse(right?.effectiveAt))
  const seen = new Set()
  let shares = 1
  let cash = 0
  let priorTime = from
  for (const event of events) {
    const time = Date.parse(event?.effectiveAt)
    const available = Date.parse(event?.availableAt)
    if (!event?.id || !event.reference || seen.has(event.id) || !(time > priorTime && time <= through)
      || !(available <= captured) || !Number.isFinite(event.value) || event.value <= 0) return null
    if (event.kind === 'SPLIT') shares *= event.value
    else if (event.kind === 'CASH_DISTRIBUTION' && event.currency === terminal.currency) cash += shares * event.value
    else return null
    if (!Number.isFinite(shares) || shares <= 0 || !Number.isFinite(cash)) return null
    seen.add(event.id)
    priorTime = time
  }
  const terminalValue = shares * terminal.value
  const priceReturnPercent = (terminalValue / initial.value - 1) * 100
  const totalReturnPercent = ((terminalValue + cash) / initial.value - 1) * 100
  if (!Number.isFinite(priceReturnPercent) || !Number.isFinite(totalReturnPercent)) return null
  const net = costs ? ((terminalValue * (1 - costs.exitBasisPoints / 10_000) + cash)
    / (initial.value * (1 + costs.entryBasisPoints / 10_000)) - 1) * 100 : null
  return { priceReturnPercent, totalReturnPercent, netScenarioPercent: Number.isFinite(net) ? net : null,
    distributionsPerInitialShare: cash, terminalSharesPerInitialShare: shares, evidence: {
      source: ledger.source, reference: ledger.reference, quoteBasis: ledger.quoteBasis, retrievedAt: ledger.retrievedAt,
      coveredFrom: ledger.coveredFrom, coveredThrough: ledger.coveredThrough, fractionalEntitlement: ledger.fractionalEntitlement,
      events: events.map(({ id, reference, kind, value, currency, effectiveAt, availableAt }) => ({ id, reference, kind, value, currency, effectiveAt, availableAt })),
    } }
}

export function evaluateLongTermTotalReturn({ evidence, observation, targetLedger, benchmarkLedger, costAssumptions, evaluatedAt = observation?.observedAt } = {}) {
  const unavailable = { status: 'UNAVAILABLE', reason: 'COMPLETE_CORPORATE_ACTION_EVIDENCE_REQUIRED', method: METHOD,
    target: null, benchmark: null, grossRelativePoints: null, costs: null }
  if (!['TARGET_ONLY', 'COMPARISON_AVAILABLE'].includes(observation?.status)) return unavailable
  const costs = normalizeLongTermExecutionCosts(costAssumptions)
  const target = cashInclusiveReturn({ initial: evidence?.sources?.price, terminal: observation.marks?.target,
    ledger: targetLedger, observedAt: observation.observedAt, evaluatedAt, costs })
  if (!target) return unavailable
  const benchmark = observation.status === 'COMPARISON_AVAILABLE'
    ? cashInclusiveReturn({ initial: evidence?.benchmark?.mark, terminal: observation.marks?.benchmark,
      ledger: benchmarkLedger, observedAt: observation.observedAt, evaluatedAt, costs }) : null
  return { ...unavailable, status: benchmark ? 'COMPARISON_AVAILABLE' : 'TARGET_ONLY', target, benchmark, costs, evaluatedAt,
    reason: benchmark ? null : 'COMPARABLE_BENCHMARK_CORPORATE_ACTION_EVIDENCE_REQUIRED',
    grossRelativePoints: benchmark ? target.totalReturnPercent - benchmark.totalReturnPercent : null }
}

export function reconstructLongTermTotalReturn(evidence, observation, stored) {
  if (stored?.method !== METHOD || !['TARGET_ONLY', 'COMPARISON_AVAILABLE'].includes(stored.status)
    || !Number.isFinite(Date.parse(stored.evaluatedAt))) return null

  function savedLedger(result, mark) {
    if (!result?.evidence || !mark) return null
    return { ...result.evidence, complete: true, symbol: mark.symbol, mic: mark.mic, currency: mark.currency, quoteSource: mark.source }
  }

  const reviewCostPolicyExists = Object.hasOwn(evidence ?? {}, 'executionCostAssumptions')
  const result = evaluateLongTermTotalReturn({ evidence, observation,
    targetLedger: savedLedger(stored.target, observation.marks.target),
    benchmarkLedger: stored.status === 'COMPARISON_AVAILABLE' ? savedLedger(stored.benchmark, observation.marks.benchmark) : null,
    costAssumptions: reviewCostPolicyExists ? evidence.executionCostAssumptions : stored.costs, evaluatedAt: stored.evaluatedAt })
  if (!result.target) return null
  return { ...result, costAssumptionTiming: result.costs ? (reviewCostPolicyExists ? 'SAVE_REVIEW' : 'FORWARD_OBSERVATION') : null }
}
