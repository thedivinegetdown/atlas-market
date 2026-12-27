import { AS_TRADED, CORPORATE_ACTION_EVIDENCE_VERSION, commonSplitAdjustedBasis, inspectCorporateActionInterval } from './corporateActionEvidence.js'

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

function reinvestedPosition(events, initialValue, terminalPrice) {
  const dividends = events.filter(event => event.kind === 'CASH_DISTRIBUTION')
  if (!dividends.length || dividends.some(event => !event.reinvestment)) return null
  const purchases = dividends.map(event => ({ purchase: event, effectiveAt: event.reinvestment.at }))
  const steps = [...events, ...purchases].sort((left, right) => Date.parse(left.effectiveAt) - Date.parse(right.effectiveAt))
  const eventTimes = new Set(events.map(event => Date.parse(event.effectiveAt)))
  if (purchases.some(step => eventTimes.has(Date.parse(step.effectiveAt)))) return null
  const cashByAction = new Map()
  let shares = 1
  for (const step of steps) {
    if (step.purchase) {
      shares += cashByAction.get(step.purchase.actionId) / step.purchase.reinvestment.price
    } else if (step.kind === 'SPLIT') {
      shares *= step.value
    } else {
      cashByAction.set(step.actionId, shares * step.amount)
    }
  }
  const percent = (shares * terminalPrice / initialValue - 1) * 100
  return Number.isFinite(percent) ? { percent, timing: dividends[0].reinvestment.timing } : null
}

function verifiedIntervalReturn({ initial, terminal, ledger, observedAt, evaluatedAt, costs }) {
  const action = inspectCorporateActionInterval({ ledger, initial, terminal, observedAt, evaluatedAt })
  const noResult = reason => ({ result: null, coverage: { status: action.status, reason, evidence: action.evidence ?? null } })
  if (!action.splitComplete) return noResult(action.reason)
  const asTraded = ledger.quoteBasis === 'UNADJUSTED_PRICE' && [initial, terminal].every(mark => mark.priceBasis === AS_TRADED)
  const adjusted = ledger.quoteBasis === 'SPLIT_ADJUSTED_PRICE' && commonSplitAdjustedBasis(initial, terminal)
  if (!asTraded && !adjusted) return noResult('QUOTE_BASIS_INCOMPATIBLE')
  let shares = 1
  let cash = 0
  let unpaid = 0
  for (const event of action.events) {
    if (event.kind === 'SPLIT') {
      shares *= event.value
      if (!Number.isInteger(shares) && ledger.fractionalEntitlement !== 'EXACT_FRACTIONAL_SHARES') return noResult('FRACTIONAL_ENTITLEMENT_UNRESOLVED')
    } else {
      cash += shares * event.amount
      // Payment dates alone do not prove the cash was available on that date at observation time.
      if (!event.paymentDate || event.paymentDate >= terminal.asOf.slice(0, 10)) unpaid += shares * event.amount
    }
  }
  const initialValue = adjusted ? initial.value * shares : initial.value
  const terminalValue = terminal.value * shares
  const priceReturnPercent = (terminalValue / initialValue - 1) * 100
  const total = ((terminalValue + cash) / initialValue - 1) * 100
  if (!Number.isFinite(priceReturnPercent) || !Number.isFinite(total)) return noResult('INVALID_CORPORATE_ACTION_RESULT')
  const totalReturnPercent = action.cashComplete ? total : null
  const net = action.cashComplete && costs ? ((terminalValue * (1 - costs.exitBasisPoints / 10_000) + cash)
    / (initialValue * (1 + costs.entryBasisPoints / 10_000)) - 1) * 100 : null
  const reinvested = action.cashComplete && ledger.fractionalEntitlement === 'EXACT_FRACTIONAL_SHARES'
    ? reinvestedPosition(action.events, initialValue, terminal.value) : null
  return { result: { priceReturnPercent, totalReturnPercent, netScenarioPercent: Number.isFinite(net) ? net : null,
    distributionsPerInitialShare: action.cashComplete ? cash : null, unpaidDistributionsPerInitialShare: action.cashComplete ? unpaid : null,
    terminalSharesPerInitialShare: shares, reinvestedReturnPercent: reinvested?.percent ?? null, reinvestmentTiming: reinvested?.timing ?? null,
    reinvestmentReason: !action.cashComplete ? action.reason : !action.events.some(event => event.kind === 'CASH_DISTRIBUTION')
      ? 'NO_DISTRIBUTIONS_TO_REINVEST' : !reinvested ? 'DOCUMENTED_REINVESTMENT_REQUIRED' : null, evidence: action.evidence },
    coverage: { status: action.status, reason: action.reason, evidence: action.evidence } }
}

export function evaluateLongTermTotalReturn({ evidence, observation, targetLedger, benchmarkLedger, costAssumptions, evaluatedAt = observation?.observedAt } = {}) {
  const unavailable = { status: 'UNAVAILABLE', reason: 'COMPLETE_CORPORATE_ACTION_EVIDENCE_REQUIRED', method: METHOD,
    target: null, benchmark: null, grossRelativePoints: null, costs: null }
  if (!['TARGET_ONLY', 'COMPARISON_AVAILABLE'].includes(observation?.status)) return unavailable
  const costs = normalizeLongTermExecutionCosts(costAssumptions)
  function evaluate(initial, terminal, ledger) {
    const parameters = { initial, terminal, ledger, observedAt: observation.observedAt, evaluatedAt, costs }
    return ledger?.version != null ? verifiedIntervalReturn(parameters)
      : { result: cashInclusiveReturn(parameters), coverage: null }
  }
  const root = evidence?.sources?.price
  // Reviewed recommendations bind the security at the record level. Preserve
  // that legacy mark while supplying its verified identity to the calculation.
  const initial = root && !root.symbol && evidence?.symbol === observation.symbol ? { ...root, symbol: evidence.symbol } : root
  const target = evaluate(initial, observation.marks?.target, targetLedger)
  const benchmark = observation.status === 'COMPARISON_AVAILABLE'
    ? evaluate(evidence?.benchmark?.mark, observation.marks?.benchmark, benchmarkLedger) : null
  const corporateActionCoverage = target.coverage || benchmark?.coverage
    ? { target: target.coverage, benchmark: benchmark?.coverage ?? null } : null
  const bothCash = Number.isFinite(target.result?.totalReturnPercent) && Number.isFinite(benchmark?.result?.totalReturnPercent)
  const bothReinvested = Number.isFinite(target.result?.reinvestedReturnPercent) && Number.isFinite(benchmark?.result?.reinvestedReturnPercent)
    && target.result.reinvestmentTiming === benchmark.result.reinvestmentTiming
  return { ...unavailable, status: target.result ? benchmark?.result ? 'COMPARISON_AVAILABLE' : 'TARGET_ONLY' : 'UNAVAILABLE',
    target: target.result, benchmark: benchmark?.result ?? null, costs, evaluatedAt,
    reason: target.coverage?.reason ?? (!target.result ? unavailable.reason : bothCash ? null : 'COMPARABLE_BENCHMARK_CORPORATE_ACTION_EVIDENCE_REQUIRED'),
    grossRelativePoints: bothCash ? target.result.totalReturnPercent - benchmark.result.totalReturnPercent : null,
    ...(corporateActionCoverage ? { corporateActionCoverage, reinvestedRelativePoints: bothReinvested
      ? target.result.reinvestedReturnPercent - benchmark.result.reinvestedReturnPercent : null } : {}) }
}

export function reconstructLongTermTotalReturn(evidence, observation, stored) {
  if (stored?.method !== METHOD || !['TARGET_ONLY', 'COMPARISON_AVAILABLE', 'UNAVAILABLE'].includes(stored.status)
    || !Number.isFinite(Date.parse(stored.evaluatedAt))) return null

  function savedLedger(result, mark) {
    if (!result?.evidence || !mark) return null
    if (result.evidence.version === CORPORATE_ACTION_EVIDENCE_VERSION) return result.evidence
    if (result.evidence.version != null) return null
    return { ...result.evidence, complete: true, symbol: mark.symbol, mic: mark.mic, currency: mark.currency, quoteSource: mark.source }
  }

  const reviewCostPolicyExists = Object.hasOwn(evidence ?? {}, 'executionCostAssumptions')
  const result = evaluateLongTermTotalReturn({ evidence, observation,
    targetLedger: savedLedger(stored.target ?? stored.corporateActionCoverage?.target, observation.marks.target),
    benchmarkLedger: savedLedger(stored.benchmark ?? stored.corporateActionCoverage?.benchmark, observation.marks.benchmark),
    costAssumptions: reviewCostPolicyExists ? evidence.executionCostAssumptions : stored.costs, evaluatedAt: stored.evaluatedAt })
  if (!result.target && !result.benchmark && !result.corporateActionCoverage) return null
  return { ...result, costAssumptionTiming: result.costs ? (reviewCostPolicyExists ? 'SAVE_REVIEW' : 'FORWARD_OBSERVATION') : null }
}
