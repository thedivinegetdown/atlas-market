import { getBroadMarketIdentity } from '../research/broadMarketUniverse.js'
import { getFundamentalResearchIdentity } from '../research/fundamentalIssuerRegistry.js'
import { requireSymbol } from '../workspace/validators.js'
import { AppError } from '../errors/appError.js'
import { DISCOVERY_CYCLE_TARGETS } from '../discovery/researchUniverse.js'
import { compareFinancialChanges } from '../discovery/investmentDiscoveryCycle.js'
import { screenInvestmentResearch } from '../discovery/investmentResearchScreen.js'
import { getOperatingValuationAssumptions, getValuationAssumptions } from '../research/valuationAssumptions.js'
import { getLongTermCompanyProviderIdentity, toLongTermCompanyPriceEvidence, validatePrice } from './longTermDecisionIntelligence.js'
import { acquireLongTermVtiMark, applyComparableForwardPerformance, buildLongTermForwardObservation, captureLongTermBenchmark, hasAlignedResearchReference, isCurrentResearchMark, LONG_TERM_INVESTMENT_BENCHMARK } from './longTermRecommendationBenchmark.js'
import { evaluateLongTermTotalReturn } from './longTermTotalReturn.js'
import { RESEARCH_OBSERVATION_ACCOUNT, RESEARCH_OBSERVATION_DOMAIN, RESEARCH_OBSERVATION_VERSION,
  RESEARCH_OBSERVATION_BOUNDARIES, RESEARCH_EVIDENCE_ONLY, isResearchObservationEvidence } from './researchObservationContract.js'

const DAY = 86_400_000
const error = (statusCode, code, message) => ({ ok: false, statusCode, error: { code, message } })
const unavailable = () => error(503, 'research_observation_persistence_unavailable', 'Research observation persistence is unavailable.')

export function snapshotResearchCandidate(candidate, now) {
  const current = candidate?.stage === 'RESEARCH_QUALIFIED' && typeof candidate.sourceUrl === 'string' && candidate.sourceUrl.startsWith('https://') && Date.parse(candidate.expiresAt) > Date.parse(now)
    && Date.parse(candidate.asOf) <= Date.parse(now)
    && (candidate.fund || (candidate.freshness === 'FRESH' && Date.parse(candidate.retrievedAt) <= Date.parse(now)))
  const summary = current && candidate.valuationStatus === 'VALUATION_QUALIFIED' ? candidate.valuationSummary : null
  const assumptions = summary?.researchOnly === true ? getOperatingValuationAssumptions(candidate?.symbol) ?? getValuationAssumptions(candidate?.symbol) : getValuationAssumptions(candidate?.symbol)
  const valuationSummary = summary && assumptions?.version === summary.assumptionProfileVersion ? { ...summary, assumptions } : null
  return { symbol: candidate?.symbol, issuer: candidate?.issuer ?? null, cik: candidate?.cik ?? null,
    stage: current ? 'RESEARCH_QUALIFIED' : 'SCREENED', quality: current ? candidate.quality : 'NOT_ASSESSED',
    asOf: candidate?.asOf ?? null, retrievedAt: candidate?.retrievedAt ?? null, expiresAt: candidate?.expiresAt ?? null,
    freshness: candidate?.freshness ?? 'UNKNOWN', sourceUrl: candidate?.sourceUrl ?? null, suitability: candidate?.suitability ?? null,
    comparisonIndustry: candidate?.comparisonIndustry ?? null, cashExpenditureBasis: candidate?.cashExpenditureBasis ?? null,
    metrics: current ? candidate.metrics : null, comparisonEvidence: current ? candidate.comparisonEvidence ?? null : null,
    cashFlowEvidence: current ? candidate.cashFlowEvidence ?? null : null,
    borrowingEvidence: current ? candidate.borrowingEvidence ?? null : null, fund: current ? candidate.fund ?? null : null,
    valuationSummary, valuationStatus: valuationSummary ? 'VALUATION_QUALIFIED' : 'UNAVAILABLE',
    reasons: candidate?.reasons ?? ['Current screening evidence is unavailable.'] }
}

export function compareResearchObservations(previous, current, now) {
  const financialChanges = compareFinancialChanges(previous, current, Date.parse(now)).map(change => ({
    ...change, direction: (change.metric === 'debtToEquity' ? change.current.value < change.previous.value
      : change.current.value > change.previous.value) ? 'IMPROVED' : 'DETERIORATED',
  }))
  const before = previous.valuationSummary
  const after = current.valuationSummary
  const valuationChange = before && after && before.assumptionProfileVersion === after.assumptionProfileVersion
    && before.method === after.method && Date.parse(after.periodEnd) > Date.parse(before.periodEnd)
    && before.range?.unit === after.range?.unit && Number.isFinite(before.range?.base) && Number.isFinite(after.range?.base)
    ? { previous: before, current: after, baseChange: after.range.base - before.range.base } : null
  const thesisChange = current.thesis && previous.thesis && current.thesis.contentFingerprint !== previous.thesis.contentFingerprint
    && Date.parse(current.thesis.reviewedAt) > Date.parse(previous.thesis.reviewedAt)
    ? { previous: previous.thesis, current: current.thesis } : null
  return { financialChanges, valuationChange, thesisChange, previousStage: previous.stage, currentStage: current.stage,
    valuationStatusChanged: previous.valuationStatus !== current.valuationStatus,
    comparableFinancialEvidence: Boolean(previous.comparisonIndustry && previous.comparisonIndustry === current.comparisonIndustry
      && previous.cashExpenditureBasis && previous.cashExpenditureBasis === current.cashExpenditureBasis && previous.stage === 'RESEARCH_QUALIFIED' && current.stage === 'RESEARCH_QUALIFIED') }
}

async function readTargetMark(symbol, marketDataService, clock, initial) {
  if (symbol === LONG_TERM_INVESTMENT_BENCHMARK.symbol) return acquireLongTermVtiMark({ marketDataService, clock })
  const identity = getLongTermCompanyProviderIdentity(symbol)
  if (!identity || (initial && !identity.compatibleMics.includes(initial.mic))) return null
  try {
    const quote = toLongTermCompanyPriceEvidence(await marketDataService.getQuote(symbol, {
      providerIdentity: initial ? { ...identity, compatibleMics: [initial.mic] } : identity, strictResearchQuote: true,
    }))
    return validatePrice(symbol, quote, clock()) ? { symbol, value: quote.price, source: quote.provenance.provider,
      asOf: quote.provenance.asOf, mic: quote.instrumentIdentity.mic, currency: quote.instrumentIdentity.currency,
      dataStatus: quote.provenance.dataStatus, ...(quote.priceBasis ? { priceBasis: quote.priceBasis } : {}) } : null
  } catch {
    return null
  }
}

// A warm handler can reuse public, server-verified marks with their original timestamps.
export function createResearchReferenceQuoteReader({ marketDataService, clock }) {
  const entries = new Map()
  return async symbol => {
    const existing = entries.get(symbol)
    if (existing?.pending) return existing.pending
    if (isCurrentResearchMark(symbol, existing?.mark, clock())) return existing.mark
    const pending = readTargetMark(symbol, marketDataService, clock)
    entries.set(symbol, { pending })
    const mark = await pending
    if (isCurrentResearchMark(symbol, mark, clock())) entries.set(symbol, { mark })
    else entries.delete(symbol)
    return mark
  }
}

const comparativeConflict = () => error(409, 'research_comparative_baseline_conflict', 'The original standalone reference is immutable and cannot be replaced with a comparative reference.')
const comparativeUnavailable = () => error(409, 'research_comparative_quotes_required', 'Fresh, time-aligned candidate and VTI quotes are required. No comparative reference was saved.')

export async function handleResearchObservation({ event, input, scope: originalScope, records, membership, user,
  fundamentalService, broadScreen, thesisRepository, marketDataService, clock, readReferenceQuote, corporateActionEvidenceReader, readCorporateActionEvidence }) {
  const scope = { ...originalScope, accountId: RESEARCH_OBSERVATION_ACCOUNT, decisionDomain: RESEARCH_OBSERVATION_DOMAIN }
  const read = event.httpMethod === 'GET'
  const observe = !read && input.operation === 'observe'
  const allowed = read ? ['organizationId', 'view', 'symbol', 'recordId'] : observe
    ? ['organizationId', 'view', 'symbol', 'operation', 'recordId', 'observationConfirmed']
    : ['organizationId', 'view', 'symbol', 'operation', 'reviewConfirmed', 'requireAlignedBenchmark']
  const target = DISCOVERY_CYCLE_TARGETS.find(item => item.symbol === input.symbol)
  if (Object.keys(input).some(key => !allowed.includes(key))
    || (!read && !['start', 'observe'].includes(input.operation))
    || (input.requireAlignedBenchmark !== undefined && typeof input.requireAlignedBenchmark !== 'boolean')) return error(400, 'invalid_research_observation_parameters', 'Select a registered research issuer and supported operation.')
  if (records.researchObservationAvailable === false) return unavailable()
  if (read && input.symbol === undefined && input.recordId === undefined) return {
    records: await records.listResearchBaselines({ scope }), readOnly: true, boundaries: RESEARCH_OBSERVATION_BOUNDARIES }
  const validation = requireSymbol(input.symbol)
  if (!validation.ok) return validation
  const symbol = validation.symbol
  const comparative = input.requireAlignedBenchmark === true
  if (comparative && symbol === LONG_TERM_INVESTMENT_BENCHMARK.symbol) return error(400, 'research_self_comparison_not_supported', 'VTI supports a standalone reference; a comparative reference requires another issuer.')
  if (!read && (!target || target.symbol === 'SPCX') && !observe) return error(400, 'invalid_research_observation_parameters', 'Select a registered research issuer and supported operation.')
  if (!read && !['owner', 'admin'].includes(membership.role)) throw new AppError('research_observation_forbidden',
    'Research observation capture requires Owner authority.', { statusCode: 403, publicMessage: 'forbidden' })
  if (!read && (observe ? input.observationConfirmed !== true : input.reviewConfirmed !== true))
    return error(400, 'research_observation_confirmation_required', 'Explicit human confirmation is required.')
  const boundaries = RESEARCH_OBSERVATION_BOUNDARIES
  let record
  if (input.recordId !== undefined || observe) {
    if (typeof input.recordId !== 'string' || !/^long-term-research-[a-f0-9]{32}$/.test(input.recordId)) return error(400, 'invalid_research_record_id', 'A research baseline identifier is required.')
    record = await records.findReviewed({ recordId: input.recordId, symbol, scope })
    if (!record || !isResearchObservationEvidence(record.payload?.evidence)) return error(404, 'research_baseline_not_found', 'Research baseline unavailable.')
  }
  if (read) return record ? { observations: await records.listObservations({ recordId: record.id, symbol, scope }), readOnly: true, boundaries }
    : { records: await records.listHistory({ symbol, scope, limit: 1 }), readOnly: true, boundaries }

  const baseline = record?.payload?.evidence
  const previousRows = observe ? await records.listObservations({ recordId: record.id, symbol, scope }) : []
  const startTime = Date.parse(clock())
  if (observe) {
    if (!(startTime - Date.parse(baseline.observedAt) >= DAY)) return error(409, 'research_observation_too_early', 'Capture requires at least 24 hours after the original observation.')
    const duplicate = previousRows.find(row => row.payload?.observationDate === new Date(startTime).toISOString().slice(0, 10))
    if (duplicate) return { observation: duplicate.payload.observation, savedObservation: duplicate, idempotent: true, boundaries }
  } else {
    const existing = (await records.listHistory({ symbol, scope, limit: 1 }))[0]
    if (existing) {
      if (comparative && !hasAlignedResearchReference(existing.payload?.evidence)) return comparativeConflict()
      return { savedRecord: existing, idempotent: true, boundaries }
    }
  }

  const identity = target?.universe === 'top100' ? getBroadMarketIdentity(symbol) : getFundamentalResearchIdentity(symbol)
  const sameIssuer = !observe || (baseline.research.cik ? identity?.cik === baseline.research.cik : Boolean(baseline.research.fund && !identity))
  const eligibleTarget = target && target.symbol !== 'SPCX' && sameIssuer
  const page = !eligibleTarget ? { status: 'RESTRICTED' } : target.universe === 'top100' ? await broadScreen(target.offset, 1)
    : await screenInvestmentResearch({ offset: target.offset, limit: 1, fundamentalService, now: clock(), clock })
  const screenedCandidate = page.status === 'COMPLETE' && page.boundaries?.researchOnly === true && page.boundaries?.recommendationAuthority === false
    && page.boundaries?.governedTradingAuthority === false && page.boundaries?.liveBrokerExecution === 'NEVER' && page.candidates?.[0]?.symbol === symbol ? page.candidates[0] : null
  const candidate = screenedCandidate ? { ...screenedCandidate, cik: identity?.cik ?? screenedCandidate.cik ?? null } : null
  if (page.status === 'PROVIDER_PAUSED') return error(503, 'research_provider_paused', 'Financial evidence acquisition is paused by the provider. No retry was attempted.')
  let snapshot = snapshotResearchCandidate(candidate ?? { symbol, reasons: !eligibleTarget ? ['Issuer is no longer eligible for current research acquisition. The original baseline is preserved.'] : undefined }, clock())
  if (!observe && snapshot.stage !== 'RESEARCH_QUALIFIED') return error(422, 'research_baseline_ineligible', 'Current research-qualified evidence is required to start observation.')
  const versions = await thesisRepository.listVersionHistory({ symbol, scope: { ...scope, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }, limit: 1 })
  const thesis = versions[0]?.payload
  const thesisReference = thesis?.symbol === symbol && thesis.contentFingerprint && Date.parse(thesis.reviewedAt) <= Date.parse(clock())
    ? { versionId: thesis.versionId, contentFingerprint: thesis.contentFingerprint, reviewedAt: thesis.reviewedAt } : null
  const targetMark = eligibleTarget && (!observe || baseline.sources?.price)
    ? comparative && readReferenceQuote ? await readReferenceQuote(symbol) : await readTargetMark(symbol, marketDataService, clock, baseline?.sources?.price) : null
  const benchmarkMark = targetMark && symbol !== 'VTI' && (!observe || baseline.benchmark?.mark)
    ? comparative && readReferenceQuote ? await readReferenceQuote('VTI') : await captureLongTermBenchmark({ marketDataService, targetPrice: targetMark, clock }) : null
  const observedAt = clock()
  snapshot = { ...snapshotResearchCandidate(candidate ?? { symbol }, observedAt), thesis: thesisReference }
  if (!observe) {
    if (snapshot.stage !== 'RESEARCH_QUALIFIED') return error(409, 'research_baseline_stale', 'Research evidence expired before capture.')
    const mark = isCurrentResearchMark(symbol, targetMark, observedAt) ? targetMark : null
    const benchmark = symbol === 'VTI' ? { status: 'NOT_APPLICABLE_SELF_COMPARISON' }
      : mark && isCurrentResearchMark('VTI', benchmarkMark, observedAt) ? { ...LONG_TERM_INVESTMENT_BENCHMARK, status: 'CAPTURED_AT_SAVE_REVIEW', mark: benchmarkMark } : { status: 'UNAVAILABLE' }
    const evidence = { version: RESEARCH_OBSERVATION_VERSION, accountId: scope.accountId, decisionDomain: scope.decisionDomain,
      eligibility: snapshot.stage, executionCostAssumptions: null, symbol, observedAt, research: snapshot, sources: { price: mark }, benchmark, boundaries,
      ...(comparative ? { requireAlignedBenchmark: true } : {}) }
    if (comparative && !hasAlignedResearchReference(evidence)) return comparativeUnavailable()
    const saved = await records.saveResearchBaseline({ evidence, scope, reviewedByUserId: user.id, reviewedAt: observedAt, reviewConfirmed: true })
    if (saved?.code === 'research_comparative_baseline_conflict') return comparativeConflict()
    if (saved?.code === 'research_comparative_quotes_required') return comparativeUnavailable()
    return saved ? { savedRecord: saved.record, idempotent: saved.idempotent, boundaries } : unavailable()
  }

  let observation = buildLongTermForwardObservation({ evidence: baseline, targetMark, benchmarkMark, observedAt })
  if (observation.status === 'INSUFFICIENT_EVIDENCE') observation = { ...observation, classification: RESEARCH_EVIDENCE_ONLY, status: RESEARCH_EVIDENCE_ONLY }
  else if (typeof corporateActionEvidenceReader === 'function') {
    const periods = [{ symbol, initial: baseline.sources.price, terminal: observation.marks.target }]
    if (observation.marks.benchmark) periods.push({ symbol: LONG_TERM_INVESTMENT_BENCHMARK.symbol, initial: baseline.benchmark.mark, terminal: observation.marks.benchmark })
    const ledgers = await readCorporateActionEvidence(corporateActionEvidenceReader, periods, observedAt)
    observation = applyComparableForwardPerformance(baseline, observation, evaluateLongTermTotalReturn({ evidence: baseline, observation,
      targetLedger: ledgers?.[symbol], benchmarkLedger: ledgers?.VTI, evaluatedAt: clock() }))
  }
  const previous = previousRows[0]?.payload?.observation?.research ?? baseline.research
  observation = { ...observation, researchOnly: true, research: snapshot, changes: compareResearchObservations(previous, snapshot, observedAt), boundaries }
  const saved = await records.saveObservation({ recommendationRecord: record, observation, scope })
  return saved ? { observation: saved.record.payload.observation, savedObservation: saved.record, idempotent: saved.idempotent, boundaries } : unavailable()
}
