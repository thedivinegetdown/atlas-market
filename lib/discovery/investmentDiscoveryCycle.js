import { broadMarketSnapshotAt } from '../research/broadMarketUniverse.js'
import { DISCOVERY_CYCLE_TARGETS, DISCOVERY_CYCLE_SEC_BUDGET, DISCOVERY_CYCLE_PAGE_BUDGET, DISCOVERY_PAGE_DELAY_MS } from './researchUniverse.js'

const VERSION = 'owner-discovery-cycle-v1'
const STORAGE_KEY = 'atlas.ownerDiscoveryCycle.v1'
const COOLDOWN_MS = 60_000
const SYMBOLS = new Set(DISCOVERY_CYCLE_TARGETS.map(target => target.symbol))
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
export const emptyDiscoveryCycle = () => ({ version: VERSION, status: 'IDLE', results: {}, checked: [], changes: [], qualificationChanges: [], pages: 0, reservedSec: 0,
  reportedSecCeiling: 0, retryAt: null, notice: null, inFlight: false, workerActive: false, startedAt: null, updatedAt: null })
const empty = emptyDiscoveryCycle
const validCount = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max

function currentCandidate(result, target) {
  return (Array.isArray(result?.candidates) ? result.candidates : []).find(candidate => candidate.symbol === target.symbol && (target.universe !== 'top100' || candidate.sourceRank === target.offset + 1))
}

function reusableResults(results, now) {
  const snapshot = broadMarketSnapshotAt(new Date(now).toISOString())
  const broad = results?.top100
  const registered = results?.registered
  return {
    ...(snapshot.status === 'DATED' && broad?.snapshot?.asOf === snapshot.asOf ? { top100: broad } : {}),
    ...(registered ? { registered } : {}),
  }
}

function mergeProgressResults(previous, latest) {
  const combined = { ...previous }
  for (const [universe, result] of Object.entries(latest ?? {})) {
    if (!Array.isArray(result?.candidates)) continue
    const earlier = combined[universe]
    const sameUniverse = universe !== 'top100' || earlier?.snapshot?.asOf === result.snapshot?.asOf
    const candidates = new Map([...(sameUniverse ? earlier?.candidates ?? [] : []), ...result.candidates].map(candidate => [candidate.symbol, candidate]))
    combined[universe] = { ...result, candidates: [...candidates.values()] }
  }
  return combined
}

function reusable(target, results, now) {
  const result = results[target.universe]
  const candidate = currentCandidate(result, target)
  return result?.boundaries?.researchOnly === true && result.boundaries.recommendationAuthority === false
    && result.boundaries.governedTradingAuthority === false && result.boundaries.liveBrokerExecution === 'NEVER'
    && candidate && Date.parse(candidate.evidenceReusableUntil) > now
}

export function nextDiscoveryBatch(checked, maximumCandidates = 2) {
  const done = new Set(checked)
  const index = DISCOVERY_CYCLE_TARGETS.findIndex(target => !done.has(target.symbol))
  if (index < 0) return null
  const first = DISCOVERY_CYCLE_TARGETS[index]
  const second = DISCOVERY_CYCLE_TARGETS[index + 1]
  const targets = [first]
  if (maximumCandidates > 1 && second && second.universe === first.universe && second.offset === first.offset + 1 && !done.has(second.symbol)) targets.push(second)
  return { universe: first.universe, offset: first.offset, limit: targets.length, targets, maxSecRequests: targets.reduce((total, target) => total + target.maxSecRequests, 0) }
}

export function acceptedDiscoveryPage(page, batch, now) {
  if (!page || page.universe !== batch.universe || page.offset !== batch.offset || !Array.isArray(page.candidates)
    || page.candidates.length > batch.limit || !['COMPLETE', 'PROVIDER_PAUSED', 'REFRESH_REQUIRED'].includes(page.status)
    || page.boundaries?.researchOnly !== true || page.boundaries.recommendationAuthority !== false || page.boundaries.governedTradingAuthority !== false || page.boundaries.liveBrokerExecution !== 'NEVER'
    || !validCount(page.providerBudget?.maxSecRequests, batch.maxSecRequests) || page.providerBudget.quoteRequests !== 0
    || !Number.isFinite(Date.parse(page.generatedAt)) || Date.parse(page.generatedAt) > now + 60_000) throw Error('Screening returned an invalid page or provider budget.')
  if (batch.universe === 'top100') {
    const snapshot = broadMarketSnapshotAt(new Date(now).toISOString())
    if (page.snapshot?.asOf !== snapshot.asOf || (page.status !== 'REFRESH_REQUIRED' && page.snapshot?.status !== 'DATED')) throw Error('Screening returned a different universe snapshot.')
  }
  if (page.status === 'COMPLETE' && page.candidates.length !== batch.limit) throw Error('Screening returned an incomplete page without a pause.')
  if (page.status === 'PROVIDER_PAUSED' && (!Number.isSafeInteger(page.retryAfterSeconds) || page.retryAfterSeconds <= 0 || page.nextOffset !== batch.offset + page.candidates.length)) throw Error('Screening returned an invalid provider pause.')
  if (page.status === 'REFRESH_REQUIRED' && (batch.universe !== 'top100' || page.candidates.length)) throw Error('Screening returned an invalid snapshot renewal.')
  if (!page.candidates.every((candidate, index) => candidate.symbol === batch.targets[index].symbol
    && (batch.universe !== 'top100' || candidate.sourceRank === batch.targets[index].offset + 1)
    && ['SCREENED', 'RESEARCH_QUALIFIED'].includes(candidate.stage)
    && typeof candidate.sourceUrl === 'string' && candidate.sourceUrl.startsWith('https://')
    && !('recommendation' in candidate) && !('sizing' in candidate) && !('proposedPlan' in candidate))) throw Error('Screening returned mismatched or actionable candidate evidence.')
  return page
}

const MATERIAL_CHANGES = Object.freeze({ operatingMargin: 5, freeCashFlowMargin: 5, revenueGrowth: 5, debtToEquity: 0.25 })
export function compareFinancialChanges(previous, current, now) {
  if (!previous || previous.symbol !== current.symbol || (previous.cik && current.cik && previous.cik !== current.cik) || !previous.comparisonIndustry || !previous.cashExpenditureBasis || previous.comparisonIndustry !== current.comparisonIndustry || previous.cashExpenditureBasis !== current.cashExpenditureBasis
    || previous.stage !== 'RESEARCH_QUALIFIED' || current.stage !== 'RESEARCH_QUALIFIED' || !(Date.parse(current.expiresAt) > now)) return []
  return Object.entries(MATERIAL_CHANGES).flatMap(([name, threshold]) => {
    const before = previous.metrics?.[name]
    const after = current.metrics?.[name]
    if (!Number.isFinite(before?.value) || !Number.isFinite(after?.value) || before.unit !== after.unit || !before.sourceUrl || !after.sourceUrl
      || !(Date.parse(after.end) > Date.parse(before.end)) || !Number.isFinite(Date.parse(before.end)) || Math.abs(after.value - before.value) < threshold) return []
    const annual = observation => {
      const days = (Date.parse(observation.end) - Date.parse(observation.start)) / 86_400_000 + 1
      return observation.unit === 'percent' && days >= 350 && days <= 380
    }
    if (name === 'debtToEquity' ? before.unit !== 'ratio' || before.start != null || after.start != null
      : !annual(before) || !annual(after) || !(Date.parse(after.start) > Date.parse(before.end))) return []
    return [{ symbol: current.symbol, metric: name, previous: before, current: after, comparisonIndustry: current.comparisonIndustry, cashExpenditureBasis: current.cashExpenditureBasis, cik: current.cik ?? null }]
  })
}

// Qualification is a research classification. Only compare new, issuer-bound
// filing periods with fresh evidence; an outage or stale cache is not a change
// in the business or its investment eligibility.
export function compareQualificationChanges(previous, current, now) {
  if (!previous?.cik || previous.cik !== current.cik || previous.symbol !== current.symbol
    || !(Date.parse(current.asOf) > Date.parse(previous.asOf)) || current.freshness !== 'FRESH'
    || !(Date.parse(current.evidenceReusableUntil) > now) || !(Date.parse(current.expiresAt) > now)
    || ![previous, current].every(candidate => ['SCREENED', 'RESEARCH_QUALIFIED'].includes(candidate.stage)
      && candidate.sourceUrl?.startsWith('https://www.sec.gov/Archives/edgar/data/'))) return []
  const changes = ['stage', 'valuationStatus'].filter(field => previous[field] && current[field] && previous[field] !== current[field])
  return changes.map(field => ({ symbol: current.symbol, cik: current.cik, field,
    previous: { value: previous[field], asOf: previous.asOf, sourceUrl: previous.sourceUrl },
    current: { value: current[field], asOf: current.asOf, sourceUrl: current.sourceUrl },
    reasons: current.reasons ?? [] }))
}

export function mergeDiscoveryPage(state, page, now) {
  const previous = state.results[page.universe]
  const locals = previous?.candidates ?? []
  const bySymbol = new Map(locals.map(candidate => [candidate.symbol, candidate]))
  const changes = [...state.changes]
  const qualificationChanges = [...(state.qualificationChanges ?? [])]
  for (const candidate of page.candidates) {
    changes.push(...compareFinancialChanges(bySymbol.get(candidate.symbol), candidate, now))
    qualificationChanges.push(...compareQualificationChanges(bySymbol.get(candidate.symbol), candidate, now))
    bySymbol.set(candidate.symbol, candidate)
  }
  return { ...state, results: { ...state.results, [page.universe]: { ...page, candidates: [...bySymbol.values()] } },
    checked: [...new Set([...state.checked, ...page.candidates.map(candidate => candidate.symbol)])], changes,
    qualificationChanges, reportedSecCeiling: state.reportedSecCeiling + page.providerBudget.maxSecRequests }
}

export function selectResearchGroupLeaders(candidates) {
  const groups = new Map()
  for (const candidate of candidates.filter(candidate => Number.isFinite(candidate.score) && candidate.comparisonIndustry && candidate.cashExpenditureBasis)) {
    const key = `${candidate.comparisonIndustry}:${candidate.cashExpenditureBasis}`
    const existing = groups.get(key)
    if (!existing || candidate.score > existing.score || (candidate.score === existing.score && candidate.sourceRank < existing.sourceRank)) groups.set(key, candidate)
  }
  return [...groups.values()].sort((a, b) => a.sourceRank - b.sourceRank || a.symbol.localeCompare(b.symbol))
}

export function buildInitialFinancialCriteria(metrics) {
  if (!metrics || !['operatingMargin', 'freeCashFlowMargin', 'revenueGrowth', 'debtToEquity'].every(key => Number.isFinite(metrics[key]?.value))
    || metrics.debtToEquity.value < 0) return null
  return { operatingProfit: metrics.operatingMargin.value > 0, positiveFreeCashFlow: metrics.freeCashFlowMargin.value > 0,
    revenueGrowth: metrics.revenueGrowth.value > 0, leverage: metrics.debtToEquity.value <= 2 }
}

export function newDiscoveryCycle(previousResults, now) {
  const results = reusableResults(previousResults, now)
  const checked = DISCOVERY_CYCLE_TARGETS.filter(target => reusable(target, results, now)).map(target => target.symbol)
  return { ...empty(), results, checked, startedAt: now }
}

export function summarizeDiscoveryCycle(state, now) {
  const checked = new Set(state.checked)
  const candidates = DISCOVERY_CYCLE_TARGETS.flatMap(target => {
    const candidate = checked.has(target.symbol) && currentCandidate(state.results[target.universe], target)
    return candidate ? [candidate] : []
  })
  const current = candidates.filter(candidate => Date.parse(candidate.expiresAt) > now)
  const qualified = current.filter(candidate => candidate.stage === 'RESEARCH_QUALIFIED')
  return { total: DISCOVERY_CYCLE_TARGETS.length, screened: candidates.length, broadScreened: candidates.filter(candidate => Number.isInteger(candidate.sourceRank)).length,
    researchQualified: qualified.length, valuationQualified: qualified.filter(candidate => candidate.valuationStatus === 'VALUATION_QUALIFIED').length,
    additionalEvidence: candidates.length - qualified.length, expiredOrUnavailable: candidates.length - current.length,
    groupLeaders: selectResearchGroupLeaders(qualified), changes: state.changes, qualificationChanges: state.qualificationChanges ?? [] }
}

function restore(storage, identityKey, now) {
  if (!identityKey || !storage) return empty()
  try {
    const saved = JSON.parse(storage.getItem(STORAGE_KEY) ?? 'null')
    const state = saved?.state
    if (saved?.identityKey !== identityKey || state?.version !== VERSION || !Array.isArray(state.checked) || !state.checked.every(symbol => SYMBOLS.has(symbol))
      || !Array.isArray(state.changes) || !state.results || Object.entries(state.results).some(([universe, result]) => result && (!['top100', 'registered'].includes(universe) || !Array.isArray(result.candidates) || result.candidates.length > 100 || result.candidates.some(candidate => !candidate || typeof candidate.symbol !== 'string'))) || !['IDLE', 'RUNNING', 'PAUSED', 'CANCELLED', 'COMPLETE', 'BLOCKED'].includes(state.status)
      || !validCount(state.pages, DISCOVERY_CYCLE_PAGE_BUDGET) || !validCount(state.reservedSec, DISCOVERY_CYCLE_SEC_BUDGET)
      || !validCount(state.reportedSecCeiling, state.reservedSec)) return empty()
    if (state.checked.some(symbol => {
      const target = DISCOVERY_CYCLE_TARGETS.find(entry => entry.symbol === symbol)
      return !currentCandidate(state.results[target.universe], target)
    })) return empty()
    if (state.status === 'CANCELLED' || state.status === 'COMPLETE') return { ...state, inFlight: false, workerActive: false,
      retryAt: state.inFlight ? Math.max(state.retryAt ?? 0, now + COOLDOWN_MS) : state.retryAt }
    if (state.status === 'RUNNING' || state.inFlight || state.workerActive) return { ...state, status: 'PAUSED', inFlight: false, workerActive: false,
      retryAt: state.inFlight ? Math.max(state.retryAt ?? 0, now + COOLDOWN_MS) : state.retryAt, notice: 'The previous session was interrupted. Resume to continue within the remaining budget.' }
    return state
  } catch { return empty() }
}

// The controller owns one foreground cycle, across workspace navigation. The
// transport can also be supplied by a future approved private worker; that
// worker still needs durable scope/lease and deployment-wide budget admission.
export function createInvestmentDiscoveryCycle({ identityKey, requestPage, storage, now = Date.now, wait = delay,
  withLock = async run => run(), onProgress = () => {} }) {
  let state = restore(storage, identityKey, now())
  let active = false
  let disposed = false
  const listeners = new Set()
  function publish(next) {
    if (disposed) return
    state = { ...next, updatedAt: now() }
    try { if (identityKey && storage) storage.setItem(STORAGE_KEY, JSON.stringify({ identityKey, state })) } catch { /* Session memory still retains the current run. */ }
    onProgress({ results: state.results, retryAt: state.retryAt })
    listeners.forEach(listener => listener())
  }
  async function loop() {
    while (!disposed && state.status === 'RUNNING') {
      const batch = nextDiscoveryBatch(state.checked)
      if (!batch) { publish({ ...state, status: 'COMPLETE', notice: 'Discovery cycle complete.' }); return }
      if (state.pages >= DISCOVERY_CYCLE_PAGE_BUDGET || state.reservedSec + batch.maxSecRequests > DISCOVERY_CYCLE_SEC_BUDGET) {
        publish({ ...state, status: 'BLOCKED', notice: 'Cycle request budget reached. Start a new cycle to reuse still-valid results.' }); return
      }
      publish({ ...state, inFlight: true, pages: state.pages + 1, reservedSec: state.reservedSec + batch.maxSecRequests })
      try {
        const page = acceptedDiscoveryPage(await requestPage(batch.offset, batch.universe, batch.limit), batch, now())
        if (disposed) return
        const merged = mergeDiscoveryPage(state, page, now())
        if (page.status === 'PROVIDER_PAUSED') publish({ ...merged, inFlight: false, status: state.status === 'CANCELLED' ? 'CANCELLED' : 'PAUSED',
          retryAt: now() + Math.max(COOLDOWN_MS, page.retryAfterSeconds * 1_000), notice: 'SEC acquisition paused. Resume after the indicated cooldown.' })
        else if (page.status === 'REFRESH_REQUIRED') publish({ ...merged, inFlight: false, status: 'BLOCKED', notice: 'The dated market universe requires a sourced refresh.' })
        else publish({ ...merged, inFlight: false })
      } catch {
        if (!disposed) publish({ ...state, inFlight: false, status: state.status === 'CANCELLED' ? 'CANCELLED' : 'PAUSED', retryAt: now() + COOLDOWN_MS,
          notice: 'A screening page failed or could not be verified. No automatic retry was attempted.' })
      }
      if (!disposed && state.status === 'RUNNING' && nextDiscoveryBatch(state.checked)) await wait(DISCOVERY_PAGE_DELAY_MS)
    }
  }
  async function launch() {
    if (active || disposed || !identityKey) return
    active = true
    try {
      await withLock(async () => { if (!disposed && state.status === 'RUNNING') await loop() })
      if (!disposed && state.status === 'RUNNING') publish({ ...state, status: 'PAUSED', notice: 'Another browser tab is screening. Resume after it finishes.' })
    } catch {
      if (!disposed && state.status === 'RUNNING') publish({ ...state, status: 'PAUSED', notice: 'Discovery could not acquire its foreground execution lock.' })
    } finally { active = false; if (!disposed) publish({ ...state, workerActive: false }) }
  }
  function start(progress = {}) {
    progress = progress ?? {}
    if (active || disposed || !identityKey || state.status === 'RUNNING' || Math.max(state.retryAt ?? 0, progress.retryAt ?? 0) > now()) return false
    const results = reusableResults(mergeProgressResults(state.results, progress.results), now())
    const checked = DISCOVERY_CYCLE_TARGETS.filter(target => reusable(target, results, now())).map(target => target.symbol)
    const next = { ...empty(), results, checked, status: 'RUNNING', workerActive: true, startedAt: now() }
    if (broadMarketSnapshotAt(new Date(now()).toISOString()).status !== 'DATED') {
      publish({ ...next, status: 'BLOCKED', workerActive: false, notice: 'The dated market universe requires a sourced refresh.' }); return false
    }
    publish(next)
    void launch()
    return true
  }
  function resume() {
    if (active || disposed || !identityKey || state.status !== 'PAUSED' || (state.retryAt ?? 0) > now()) return false
    publish({ ...state, status: 'RUNNING', workerActive: true, retryAt: null, notice: null })
    void launch()
    return true
  }
  function pause() { if (state.status === 'RUNNING') publish({ ...state, status: 'PAUSED', notice: 'Paused. Any already-requested page may finish.' }) }
  function cancel() { if (['RUNNING', 'PAUSED'].includes(state.status)) publish({ ...state, status: 'CANCELLED', notice: 'Cancelled. Any already-requested page may finish.' }) }
  function activate() { disposed = false }
  function dispose() { disposed = true; listeners.clear() }
  return { getSnapshot: () => state, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) }, start, resume, pause, cancel, activate, dispose }
}
