import { getBroadMarketIdentity } from '../research/broadMarketUniverse.js'
import { getFundResearchIdentity } from '../research/fundEvidenceRegistry.js'

export const CORPORATE_ACTION_EVIDENCE_VERSION = 'corporate-action-interval-v1'
export const AS_TRADED = 'AS_TRADED_AT_OBSERVATION'
export const SPLIT_ADJUSTED = 'SPLIT_ADJUSTED'
export const REINVESTMENT_TIMING = 'PAYMENT_DATE_DOCUMENTED_TRADE'

const MAX_EVENTS = 128
const positive = value => Number.isFinite(value) && value > 0
const shortText = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256
const dateOnly = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString().slice(0, 10) === value
const instant = value => typeof value === 'string' && dateOnly(value.slice(0, 10)) && /^T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value.slice(10))
  ? Date.parse(value) : NaN
const newYorkDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
const coverageStates = new Set(['COMPLETE', 'PARTIAL', 'UNKNOWN'])
const distributionTypes = new Set(['ORDINARY', 'SPECIAL', 'FUND_DISTRIBUTION'])

export function corporateActionSourceUrl(value) {
  if (typeof value !== 'string' || value.length > 512) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

function sameSecurity(evidence, mark) {
  const canonical = getFundResearchIdentity(mark?.symbol) ?? getBroadMarketIdentity(mark?.symbol)
  const acceptedMic = canonical?.mic === 'XNAS' ? ['XNAS', 'XNGS'].includes(mark?.mic) : canonical?.mic === mark?.mic
  return Boolean(canonical && acceptedMic && evidence?.symbol === mark.symbol && evidence.mic === mark.mic
    && evidence.currency === mark.currency && mark.currency === 'USD')
}

function normalizeReinvestment(reinvestment, event, mark, observed, through) {
  const at = instant(reinvestment?.at)
  const sourceUrl = corporateActionSourceUrl(reinvestment?.sourceUrl)
  if (reinvestment?.timing !== REINVESTMENT_TIMING || !dateOnly(event.paymentDate) || !positive(reinvestment.price)
    || !sourceUrl || !sameSecurity(reinvestment, mark) || !Number.isFinite(at)
    || at <= instant(event.effectiveAt) || at > through || newYorkDate.format(at) !== event.paymentDate
    || !(instant(reinvestment.availableAt) >= at && instant(reinvestment.availableAt) <= observed)
    || reinvestment.priceBasis !== AS_TRADED) return null
  return { timing: REINVESTMENT_TIMING, at: reinvestment.at, availableAt: reinvestment.availableAt,
    symbol: mark.symbol, mic: mark.mic, currency: mark.currency, priceBasis: AS_TRADED, price: reinvestment.price, sourceUrl }
}

function normalizeEvent(event, mark, observed, retrieved, through) {
  const sourceUrl = corporateActionSourceUrl(event?.sourceUrl)
  const revision = event?.revision
  const effective = instant(event?.effectiveAt)
  const supplied = instant(event?.availableAt)
  const acquired = instant(event?.retrievedAt)
  if (!sameSecurity(event, mark) || !shortText(event.id) || !shortText(event.actionId) || !shortText(event.source)
    || !sourceUrl || !Number.isFinite(effective) || !dateOnly(event.effectiveDate) || !(supplied <= observed && supplied <= acquired && acquired <= retrieved)
    || !['ORIGINAL', 'CORRECTED'].includes(revision?.status)
    || (revision.status === 'CORRECTED' ? !shortText(revision.replacesId) || revision.replacesId === event.id : revision.replacesId != null)) return null
  const detail = { symbol: mark.symbol, mic: mark.mic, currency: mark.currency, id: event.id, actionId: event.actionId,
    kind: event.kind, effectiveAt: event.effectiveAt, effectiveDate: event.effectiveDate, source: event.source, sourceUrl,
    retrievedAt: event.retrievedAt, availableAt: event.availableAt, revision: { status: revision.status, ...(revision.replacesId ? { replacesId: revision.replacesId } : {}) } }
  const dateSourceUrl = corporateActionSourceUrl(event.dateSourceUrl)
  if (dateSourceUrl) detail.dateSourceUrl = dateSourceUrl
  if (event.recordDate != null && !dateOnly(event.recordDate)) return null
  if (event.recordDate) detail.recordDate = event.recordDate
  if (event.kind === 'SPLIT') {
    const { numerator, denominator, tradingDate } = event
    if (![numerator, denominator].every(value => Number.isSafeInteger(value) && value > 0) || numerator === denominator
      || !dateOnly(tradingDate) || tradingDate < event.effectiveDate || newYorkDate.format(effective) !== tradingDate) return null
    return { ...detail, numerator, denominator, tradingDate, value: numerator / denominator }
  }
  const { distributionType, exDate, paymentDate, amount } = event
  if (event.kind !== 'CASH_DISTRIBUTION' || !distributionTypes.has(distributionType) || event.amountBasis !== 'AS_TRADED_PER_SHARE'
    || !positive(amount) || exDate !== event.effectiveDate || newYorkDate.format(effective) !== exDate
    || (paymentDate != null && (!dateOnly(paymentDate) || paymentDate < exDate || (event.recordDate && paymentDate < event.recordDate)))) return null
  const reinvestment = normalizeReinvestment(event.reinvestment, event, mark, observed, through)
  return { ...detail, distributionType, exDate, paymentDate: paymentDate ?? null, amount, amountBasis: 'AS_TRADED_PER_SHARE', value: amount,
    ...(reinvestment ? { reinvestment } : {}) }
}

function hasConflict(events) {
  const ids = new Set()
  const actions = new Set()
  const economicKeys = new Set()
  const splits = new Set(events.filter(event => event.kind === 'SPLIT').map(event => instant(event.effectiveAt)))
  for (const event of events) {
    const key = event.kind === 'SPLIT' ? 'split:' + event.tradingDate : event.distributionType + ':' + event.exDate
    if (ids.has(event.id) || actions.has(event.actionId) || economicKeys.has(key)
      || (event.kind !== 'SPLIT' && splits.has(instant(event.effectiveAt)))) return true
    ids.add(event.id)
    actions.add(event.actionId)
    economicKeys.add(key)
  }
  return events.some(event => ids.has(event.revision.replacesId))
}

export function inspectCorporateActionInterval({ ledger, initial, terminal, observedAt, evaluatedAt }) {
  const invalid = { status: 'UNVERIFIED', reason: 'INVALID_OR_CONFLICTING_CORPORATE_ACTION_EVIDENCE', events: [] }
  if (ledger?.version !== CORPORATE_ACTION_EVIDENCE_VERSION) return invalid
  const from = instant(initial?.asOf)
  const through = instant(terminal?.asOf)
  const observed = instant(observedAt)
  const evaluated = instant(evaluatedAt)
  const retrieved = instant(ledger.retrievedAt)
  const sourceUrl = corporateActionSourceUrl(ledger.sourceUrl)
  const { shareBasis, cashDistributions } = ledger.coverage ?? {}
  if (!sameSecurity(ledger, initial) || !sameSecurity(ledger, terminal) || ![initial, terminal].every(mark => positive(mark?.value) && mark.source === ledger.quoteSource)
    || !shortText(ledger.source) || !shortText(ledger.reference) || !shortText(ledger.quoteSource) || !sourceUrl
    || ![from, through, observed, evaluated, retrieved].every(Number.isFinite) || !(from < through && through <= observed && observed <= evaluated)
    || retrieved > evaluated || !coverageStates.has(shareBasis) || !coverageStates.has(cashDistributions)
    || !Array.isArray(ledger.events) || ledger.events.length > MAX_EVENTS) return invalid
  const events = ledger.events.map(event => normalizeEvent(event, terminal, observed, retrieved, through))
  if (events.some(event => !event || !(instant(event.effectiveAt) > from && instant(event.effectiveAt) <= through)) || hasConflict(events)) return invalid
  events.sort((a, b) => instant(a.effectiveAt) - instant(b.effectiveAt) || a.actionId.localeCompare(b.actionId))
  const covering = instant(ledger.coveredFrom) <= from && instant(ledger.coveredThrough) >= through
    && instant(ledger.coveredThrough) <= retrieved && retrieved >= through
  const splitComplete = covering && shareBasis === 'COMPLETE'
  const cashComplete = covering && cashDistributions === 'COMPLETE'
  const evidence = { version: ledger.version, symbol: terminal.symbol, mic: terminal.mic, currency: terminal.currency,
    source: ledger.source, sourceUrl, reference: ledger.reference, quoteSource: ledger.quoteSource, quoteBasis: ledger.quoteBasis,
    retrievedAt: ledger.retrievedAt, coveredFrom: covering ? ledger.coveredFrom : null, coveredThrough: covering ? ledger.coveredThrough : null,
    coverage: { shareBasis: splitComplete ? 'COMPLETE' : 'PARTIAL', cashDistributions: cashComplete ? 'COMPLETE' : 'PARTIAL' },
    fractionalEntitlement: ledger.fractionalEntitlement, events }
  return { status: splitComplete && cashComplete ? 'COMPLETE' : 'PARTIAL',
    reason: !splitComplete ? 'COMPLETE_SHARE_BASIS_COVERAGE_REQUIRED' : !cashComplete ? 'COMPLETE_DISTRIBUTION_COVERAGE_REQUIRED' : null,
    evidence, events, splitComplete, cashComplete }
}

export function commonSplitAdjustedBasis(initial, terminal) {
  const left = initial?.splitAdjustment
  const right = terminal?.splitAdjustment
  return initial?.priceBasis === SPLIT_ADJUSTED && terminal?.priceBasis === SPLIT_ADJUSTED
    && left?.verified === true && right?.verified === true && shortText(left.reference)
    && left.reference.toLowerCase() !== 'unknown' && left.reference === right.reference
    && left.adjustedThrough === right.adjustedThrough && Number.isFinite(instant(terminal.asOf))
    && instant(right.adjustedThrough) === instant(terminal.asOf)
}
