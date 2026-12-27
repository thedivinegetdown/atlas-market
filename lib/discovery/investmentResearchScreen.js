import { FUND_RESEARCH_SYMBOLS, getFundResearchEvidence } from '../research/fundEvidenceRegistry.js'
import { getFundamentalResearchIdentity } from '../research/fundamentalIssuerRegistry.js'
import { getInvestmentResearchSuitability } from '../research/investmentResearchSuitability.js'
import { BROAD_MARKET_SYMBOLS, broadMarketSnapshotAt, getBroadMarketIdentity } from '../research/broadMarketUniverse.js'
import { REVIEWED_EARNINGS_METHOD } from '../research/operatingBusinessValuation.js'

import { RESEARCH_SCREEN_BATCH_SIZE, RESEARCH_SCREEN_SYMBOLS } from './researchUniverse.js'
import { hasQualifiedCompanyValuation } from '../research/investmentResearchSuitability.js'
import { readComparativeFinancialEvidence } from './longTermCompanyComparison.js'
import { buildInitialFinancialCriteria } from './investmentDiscoveryCycle.js'
export { RESEARCH_SCREEN_BATCH_SIZE, RESEARCH_SCREEN_SYMBOLS }

const INDUSTRIAL_PROFILES = new Set(['OPERATING_COMPANY', 'CAPITAL_INTENSIVE', 'HISTORICAL_EARNINGS'])
const SEC_PAUSE_ISSUES = new Set(['sec_rate_limited', 'sec_rate_limited_without_retry', 'sec_timeout'])
const MINIMUM_SCREEN_PAUSE_SECONDS = 60
const ANNUAL_OPERATING_METRICS = ['revenue', 'operatingIncome', 'operatingCashFlow', 'capitalExpenditure']

function datedObservation(observation, unit) {
  if (!Number.isFinite(observation?.value) || observation.unit !== unit || !observation.end || !observation.sourceUrl) return null
  const { value, start, end, sourceUrl } = observation
  return { value, unit, start: start ?? null, end, sourceUrl }
}

function matchesAnnualFiling(observation, filing, start) {
  return Number.isFinite(observation?.value) && Boolean(start)
    && observation.start === start && observation.end === filing.reportDate
    && observation.accessionNumber === filing.accessionNumber && observation.sourceUrl === filing.sourceUrl
}

function companyScreen(symbol, packet, issuer = getFundamentalResearchIdentity(symbol), suitability = getInvestmentResearchSuitability(symbol), generatedAt) {
  const bound = packet?.identity?.valid === true && packet.symbol === issuer.tickers[0] && packet.issuer?.cik === issuer.cik
  const filing = bound ? packet.filings?.latest20F ?? packet.filings?.latest10K : null
  const freshFiling = Boolean(filing?.sourceUrl && filing.accessionNumber && filing.reportDate && packet.freshness?.status === 'FRESH')
  const annualStart = packet?.metrics?.revenue?.periods?.annual?.start
  // Filing research has its own scope. Overall packet completeness still gates investment decisions.
  const current = freshFiling && ['AVAILABLE', 'DEGRADED'].includes(packet.status)
    && ANNUAL_OPERATING_METRICS.every((key) => {
      const observation = packet.metrics?.[key]?.periods?.annual
      return observation?.unit === 'USD' && matchesAnnualFiling(observation, filing, annualStart)
    })
  const canScreenFinancialQuality = current && INDUSTRIAL_PROFILES.has(suitability.profile)
  const growth = packet?.growth?.revenue
  const { latest, prior } = growth?.derivation?.inputs ?? {}
  const annualRatio = (observation) => matchesAnnualFiling(observation, filing, annualStart) ? datedObservation(observation, 'percent') : null
  const metrics = canScreenFinancialQuality ? {
    operatingMargin: annualRatio(packet.ratios?.operatingMargin),
    freeCashFlowMargin: annualRatio(packet.ratios?.freeCashFlowMargin),
    revenueGrowth: prior?.unit === 'USD' && prior.sourceUrl && latest?.unit === 'USD' && matchesAnnualFiling(latest, filing, annualStart)
      ? datedObservation({ ...growth, end: latest.end, start: latest.start, sourceUrl: latest.sourceUrl }, 'percent') : null,
    debtToEquity: datedObservation(packet.ratios?.debtToEquity, 'ratio'),
  } : null
  const aligned = metrics && Object.values(metrics).every(Boolean)
  const quality = !canScreenFinancialQuality ? 'NOT_ASSESSED' : !aligned ? 'INSUFFICIENT_EVIDENCE'
    : metrics.operatingMargin.value > 0 && metrics.freeCashFlowMargin.value > 0 && metrics.revenueGrowth.value > 0
      && metrics.debtToEquity.value >= 0 && metrics.debtToEquity.value <= 2 ? 'MEETS_INITIAL_CRITERIA' : 'MISSES_INITIAL_CRITERIA'
  const reasons = []
  if (!bound) reasons.push('Verified issuer identity and SEC evidence are required.')
  else if (!freshFiling) reasons.push('Fresh annual filing evidence is required.')
  else if (!current) reasons.push('Aligned annual revenue, operating income and cash flows from the latest filing are required.')
  else if (!canScreenFinancialQuality) reasons.push(suitability.evidence)
  else if (!aligned) {
    if (!metrics.debtToEquity) reasons.push('Total debt-to-equity is unavailable without complete, aligned debt and equity evidence.')
    if (!metrics.operatingMargin || !metrics.freeCashFlowMargin || !metrics.revenueGrowth) {
      reasons.push('Comparable margins and revenue growth from the latest annual filing are required.')
    }
  }

  return { symbol, issuer: issuer.issuer, cik: issuer.cik, suitability, stage: current ? 'RESEARCH_QUALIFIED' : 'SCREENED', quality, metrics, reasons,
    comparisonEvidence: bound ? readComparativeFinancialEvidence(packet, issuer, generatedAt) : null,
    sourceUrl: filing?.sourceUrl ?? issuer.identityEvidence.sourceUrl, asOf: filing?.reportDate ?? null,
    retrievedAt: bound ? packet.retrievedAt : null, freshness: bound ? packet.freshness?.status ?? 'UNKNOWN' : 'UNKNOWN',
    ...(bound && filing && packet.sourceRetrievalTimes?.submissions ? { filingVerification: {
      accessionNumber: filing.accessionNumber, form: filing.form, filed: filing.filed, periodEnd: filing.reportDate,
      verifiedAt: packet.sourceRetrievalTimes.submissions, sourceUrl: filing.sourceUrl,
    } } : {}) }
}

const SUMMARY_TTL_MS = 6 * 60 * 60 * 1000
const DAY_MS = 86_400_000

function summarizeCyclicalValuation(valuation) {
  if (valuation?.method !== 'CYCLICAL_EQUITY_CASH_FLOW_DCF') return null
  const basis = valuation.basis
  return {
    scenarios: Object.fromEntries(Object.entries(valuation.scenarios).map(([name, scenario]) => [name, {
      assumptions: scenario.assumptions, valuePerShare: scenario.projection.valuePerShare,
      terminalContributionPercent: scenario.projection.terminalContributionPercent,
    }])),
    stress: valuation.stress, sensitivity: valuation.sensitivity, startingMargins: basis.start,
    history: basis.history.map(period => ({
      start: period.start, end: period.end, revenue: period.revenue, earnings: period.netIncome,
      reportedOperatingCashFlow: period.reportedOperatingCashFlow, adjustedOperatingCashFlow: period.operatingCashFlow,
      capitalExpenditure: period.capitalExpenditure, shareBasedCompensation: period.shareBasedCompensation,
      sourceUrl: period.facts.revenue.sourceUrl, cashAdjustment: period.cashAdjustment,
    })),
    trailing: { start: basis.trailing.start, end: basis.trailing.end, revenue: basis.trailing.revenue,
      reportedOperatingCashFlow: basis.trailing.reportedOperatingCashFlow, adjustedOperatingCashFlow: basis.trailing.operatingCashFlow,
      capitalExpenditure: basis.trailing.capitalExpenditure, shareBasedCompensation: basis.trailing.shareBasedCompensation },
    shareCount: basis.dilutedShares.value, cash: basis.cash, debt: basis.debt, shortTermInvestments: basis.shortTermInvestments,
    findings: basis.disclosureReview.findings, limitations: valuation.limitations,
  }
}

function summarizeNormalizedEarnings(valuation) {
  const { basis, scenarios, stress, sensitivity, limitations } = valuation
  return { scenarios, stress, sensitivity, limitations,
    history: basis.normalizedEarnings, trailingEarnings: basis.trailingNormalizedEarnings,
    cashProxy: basis.cashProxy, referenceEarningsPerShare: basis.referenceEarningsPerShare,
    ...(basis.leaseCashBasis ? { trailingLeasePrincipal: basis.leaseCashBasis.trailing.principal, trailingLeaseAdditions: basis.leaseCashBasis.trailing.additions } : {}),
    shareCount: basis.dilutedShares.value, findings: basis.disclosureReview.findings }
}

export function buildBroadResearchCandidate(symbol, evidence, now) {
  const issuer = getBroadMarketIdentity(symbol)
  const registered = getInvestmentResearchSuitability(symbol)
  const profile = evidence.profile
  const profileLabels = { OPERATING_COMPANY: 'Operating company (SEC SIC)', SPECIALIZED_FINANCIAL: 'Financial institution', REAL_ESTATE: 'Real estate / REIT',
    REGULATED_UTILITY: 'Regulated utility', CAPITAL_INTENSIVE: 'Capital-intensive industry', UNCLASSIFIED: 'Unclassified issuer' }
  const suitability = { ...registered, profile, label: profileLabels[profile] ?? 'Unclassified issuer',
    evidence: 'An applicable industry and reporting profile is required for comparable financial screening.' }
  const candidate = companyScreen(symbol, evidence.packet, issuer, suitability, now)
  const annualAge = (Date.parse(now) - Date.parse(candidate.asOf)) / DAY_MS
  const balanceAge = (Date.parse(now) - Date.parse(candidate.metrics?.debtToEquity?.end)) / DAY_MS
  const sourceTimes = Object.values(evidence.packet?.sourceRetrievalTimes ?? {}).map(Date.parse)
  const sourceCurrent = sourceTimes.length === 2 && sourceTimes.every((time) => Number.isFinite(time) && Date.parse(now) >= time && Date.parse(now) - time < SUMMARY_TTL_MS)
  const metrics = candidate.metrics
  const cashExpenditureBasis = evidence.packet?.metrics?.capitalExpenditure?.comparisonBasis ?? null
  const comparisonIndustry = profile === 'OPERATING_COMPANY' && /^\d{4}$/.test(evidence.sic ?? '') ? evidence.sic.slice(0, 2) : null
  const comparable = profile === 'OPERATING_COMPANY' && comparisonIndustry && cashExpenditureBasis && evidence.packet?.screeningOnly === true
    && candidate.stage === 'RESEARCH_QUALIFIED' && metrics && Object.values(metrics).every(Boolean)
    && sourceCurrent && annualAge >= 0 && annualAge <= 460 && balanceAge >= 0 && balanceAge <= 180 && metrics.debtToEquity.value >= 0
    && evidence.packet?.metrics?.revenue?.periods?.annual?.value > 0
  const criteria = comparable ? buildInitialFinancialCriteria(metrics) : null
  const signals = criteria ? Object.entries(criteria).filter(([, passes]) => !passes).map(([criterion]) => criterion) : []
  const packet = evidence.packet
  const annualFiling = packet?.filings?.latest10K
  const annualStart = packet?.metrics?.revenue?.periods?.annual?.start
  const annualGaps = packet?.identity?.valid ? ANNUAL_OPERATING_METRICS.flatMap((key) => {
    const observation = packet.metrics?.[key]?.periods?.annual
    if (!observation) return [`${key}: annual observation unavailable.`]
    if (observation.unit !== 'USD') return [`${key}: annual USD observation required.`]
    if (!annualFiling || !matchesAnnualFiling(observation, annualFiling, annualStart)) {
      return [`${key}: observation ending ${observation.end ?? 'unknown'} is not aligned to the latest annual filing (${annualFiling?.reportDate ?? 'unavailable'}).`]
    }
    return []
  }) : []
  const cashFlowEvidence = profile === 'OPERATING_COMPANY' && packet?.identity?.valid ? Object.fromEntries(['annual', 'quarterly', 'yearToDate'].map((period) => [period,
    Object.fromEntries(['operatingCashFlow', 'capitalExpenditure', 'freeCashFlow'].map((key) => {
      const observation = packet.metrics?.[key]?.periods?.[period]
      return [key, observation ? { ...datedObservation(observation, 'USD'), concept: observation.concept, accessionNumber: observation.accessionNumber } : null]
    }))])) : null
  const debt = packet?.metrics?.debt
  const borrowingEvidence = packet?.identity?.valid && profile === 'OPERATING_COMPANY' ? Object.fromEntries(Object.entries({
    ...(debt?.components ?? {}), ...(debt?.disclosures ?? {}),
    ...(debt?.faceToCarrying ? { reconciledLongTermDebt: { ...debt.faceToCarrying, concept: 'Face value less unamortized discount and issuance costs' } } : {}),
    totalBorrowing: debt?.periods?.instant,
  }).map(([key, observation]) => [key, observation ? { ...datedObservation(observation, 'USD'), concept: observation.concept, accessionNumber: observation.accessionNumber,
    ...(observation.provenance ? { provenance: observation.provenance } : {}) } : null])) : null
  const interimConcerns = ['quarterly', 'yearToDate'].filter((period) => cashFlowEvidence?.[period]?.freeCashFlow?.value < 0)
    .map((period) => `Reported ${period === 'quarterly' ? 'discrete-quarter' : 'fiscal year-to-date'} operating cash flow less cash expenditure is negative.`)
  const deadlines = [Date.parse(now) + SUMMARY_TTL_MS, Date.parse(evidence.packet?.freshness?.freshThrough),
    ...sourceTimes.map((time) => time + SUMMARY_TTL_MS), Date.parse(candidate.asOf) + 460 * DAY_MS,
    Date.parse(metrics?.debtToEquity?.end) + 180 * DAY_MS].filter(Number.isFinite)
  const researchValuation = evidence.valuation?.status === 'AVAILABLE' && evidence.valuation.boundaries?.researchOnly === true
    && evidence.valuation.boundaries.decisionEligible === false
    && ['OPERATING_CASH_MARGIN_DCF', 'CYCLICAL_EQUITY_CASH_FLOW_DCF', REVIEWED_EARNINGS_METHOD].includes(evidence.valuation.method)
    && Date.parse(evidence.valuation.evidenceExpiresAt) > Date.parse(now)
  const valuationQualified = comparable && (hasQualifiedCompanyValuation(registered, evidence.valuation) || researchValuation)
  if (researchValuation) deadlines.push(Date.parse(evidence.valuation.evidenceExpiresAt))
  const range = evidence.valuation?.intrinsicValueRange
  const valuationSummary = valuationQualified && annualFiling?.sourceUrl && range?.unit === 'USD/share'
    && [range.low, range.base, range.high].every(value => Number.isFinite(value) && value > 0)
    && range.low <= range.base && range.base <= range.high
    ? { range, calculatedAt: now, assumptionProfileVersion: evidence.valuation.assumptionProfileVersion,
      method: evidence.valuation.method ?? evidence.valuation.suitability?.model, sourceUrl: annualFiling.sourceUrl, periodEnd: annualFiling.reportDate,
      ...(researchValuation ? { researchOnly: true, evidenceExpiresAt: evidence.valuation.evidenceExpiresAt } : {}),
      ...(evidence.valuation.method === 'CYCLICAL_EQUITY_CASH_FLOW_DCF' ? { cyclicalModel: summarizeCyclicalValuation(evidence.valuation) } : {}),
      ...(evidence.valuation.method === REVIEWED_EARNINGS_METHOD ? { normalizedEarningsModel: summarizeNormalizedEarnings(evidence.valuation) } : {}),
      sources: [...new Set([annualFiling.sourceUrl, evidence.valuation.basis?.disclosureReview?.current?.sourceUrl, evidence.valuation.basis?.sharesOutstanding?.sourceUrl, evidence.valuation.basis?.priorEps?.sourceUrl,
        ...(evidence.valuation.basis?.leasePeriods ?? []).map(period => period.sourceUrl)].filter(Boolean))] } : null
  const valuationIssues = [...new Set([...(evidence.valuationEligibility?.issues ?? []), ...(!valuationSummary && evidence.valuation ? evidence.valuation.issues ?? [] : []),
    ...(!valuationSummary && evidence.valuation?.status === 'AVAILABLE' && !comparable ? ['aligned_financial_screen_required_for_valuation_qualification'] : []),
    ...(!valuationSummary && valuationQualified ? ['valid_cited_valuation_range_required'] : [])])]
  return { ...candidate, metrics: profile === 'OPERATING_COMPANY' ? candidate.metrics : null,
    stage: comparable ? candidate.stage : 'SCREENED', quality: comparable ? candidate.quality : 'NOT_ASSESSED',
    sourceRank: issuer.sourceRank, cik: issuer.cik, exchange: issuer.exchange,
    comparisonIndustry, comparisonSic: /^\d{4}$/.test(evidence.sic ?? '') ? evidence.sic : null,
    cashExpenditureBasis, cashFlowEvidence, borrowingEvidence,
    score: criteria ? Object.values(criteria).filter(Boolean).length : null, criteria, riskSignals: signals,
    expiresAt: new Date(Math.min(...deadlines)).toISOString(),
    evidenceReusableUntil: sourceCurrent && packet?.identity?.valid ? new Date(Math.min(...sourceTimes) + SUMMARY_TTL_MS).toISOString() : null,
    researchRoute: registered.financialResearch ? `/research/${symbol}` : packet?.identity?.valid && profile === 'OPERATING_COMPANY' ? `/research/${symbol}?view=financial-screen` : null,
    valuationSummary, valuationStatus: valuationSummary ? 'VALUATION_QUALIFIED' : registered.companyDecisionModel && !evidence.valuation ? 'MODEL_AVAILABLE_UNEVALUATED'
      : evidence.valuationEligibility?.classification === 'SPECIALIZED_METHODOLOGY_REQUIRED' ? 'SPECIALIZED_METHODOLOGY_REQUIRED'
        : evidence.valuationEligibility || evidence.valuation ? 'INSUFFICIENT_EVIDENCE' : 'UNAVAILABLE',
    ...(valuationIssues.length ? { valuationIssues } : {}),
    ...(evidence.valuationEligibility ? {
      valuationCapitalClaims: evidence.valuationEligibility.capitalClaims, valuationObligations: evidence.valuationEligibility.obligations,
      valuationLeaseEvidence: { operating: evidence.valuationEligibility.operatingLease, finance: evidence.valuationEligibility.financeLease } } : {}),
    reasons: [...candidate.reasons, ...annualGaps, ...(evidence.issues ?? []), ...(!comparable ? ['A current, comparable operating-company annual and balance-sheet evidence set is required for ranking.'] : []),
      ...(profile !== 'OPERATING_COMPANY' ? ['Industrial profitability, cash-flow and leverage scoring is withheld for this industry.'] : []),
      ...interimConcerns,
      ...(borrowingEvidence && !borrowingEvidence.shortTermBorrowings ? ['No current short-term borrowing or commercial-paper liability observation. Long-term debt and lease liabilities are separately disclosed.'] : []),
      ...(valuationSummary ? [] : ['Current valuation has not qualified.']), 'Liquidity, portfolio compatibility and full filing risk review have not been evaluated.'] }
}

// Bounded instance-local public evidence summaries. No portfolio or tenant data
// is stored here. Concurrent requests share the same serialized SEC acquisition.
export function createBroadMarketScreen({ fundamentalService, clock = () => new Date().toISOString() }) {
  const cache = new Map()
  let tail = Promise.resolve()
  let pausedUntil = 0
  return function screen(offset, limit = RESEARCH_SCREEN_BATCH_SIZE) {
    const run = tail.then(async () => {
      const now = clock()
      const snapshot = broadMarketSnapshotAt(now)
      const candidates = []
      let pause = null
      let cacheHits = 0
      let issuerAcquisitions = 0
      for (const symbol of BROAD_MARKET_SYMBOLS.slice(offset, offset + (limit === 1 ? 1 : RESEARCH_SCREEN_BATCH_SIZE))) {
        if (snapshot.status !== 'DATED') break
        const cached = cache.get(symbol)
        if (cached && Date.parse(cached.evidenceReusableUntil) > Date.parse(clock())) {
          cacheHits += 1
          candidates.push(Date.parse(cached.expiresAt) > Date.parse(clock()) ? cached : { ...cached, stage: 'SCREENED', quality: 'NOT_ASSESSED', score: null, criteria: null, valuationStatus: 'UNAVAILABLE', valuationSummary: null, valuationIssues: ['screening_evidence_expired'] })
          continue
        }
        const identity = getBroadMarketIdentity(symbol)
        if (identity.screeningBlocked) {
          const restrictedUntil = new Date(Date.parse(snapshot.asOf) + (snapshot.maxAgeDays + 1) * DAY_MS).toISOString()
          candidates.push({ ...buildBroadResearchCandidate(symbol, { profile: 'UNCLASSIFIED', issues: ['screening_identity_restricted'] }, now),
            expiresAt: restrictedUntil, evidenceReusableUntil: restrictedUntil })
          continue
        }
        if (pausedUntil > Date.parse(clock())) {
          pause = { pausedSymbol: symbol, retryAfterSeconds: Math.ceil((pausedUntil - Date.parse(clock())) / 1000) }
          break
        }
        issuerAcquisitions += 1
        const evidence = await fundamentalService.readScreeningPacket(symbol)
        if (evidence.issues?.some((issue) => SEC_PAUSE_ISSUES.has(issue))) {
          const retryAfterSeconds = Math.max(MINIMUM_SCREEN_PAUSE_SECONDS, evidence.packet?.retryAfterSeconds ?? 0)
          pausedUntil = Date.parse(clock()) + retryAfterSeconds * 1000
          pause = { pausedSymbol: symbol, retryAfterSeconds }
          break
        }
        const candidate = buildBroadResearchCandidate(symbol, evidence, clock())
        const snapshotDeadline = Date.parse(snapshot.asOf) + (snapshot.maxAgeDays + 1) * DAY_MS
        candidate.expiresAt = new Date(Math.min(Date.parse(candidate.expiresAt), snapshotDeadline)).toISOString()
        if (candidate.evidenceReusableUntil) {
          candidate.evidenceReusableUntil = new Date(Math.min(Date.parse(candidate.evidenceReusableUntil), snapshotDeadline)).toISOString()
          cache.set(symbol, candidate)
        }
        candidates.push(candidate)
      }
      const following = offset + candidates.length
      return { universe: 'top100', snapshot, candidates, offset, generatedAt: clock(), status: snapshot.status !== 'DATED' ? 'REFRESH_REQUIRED' : pause ? 'PROVIDER_PAUSED' : 'COMPLETE', ...pause,
        nextOffset: snapshot.status === 'DATED' && following < BROAD_MARKET_SYMBOLS.length ? following : null,
        universeSize: BROAD_MARKET_SYMBOLS.length, maxCandidatesPerRequest: RESEARCH_SCREEN_BATCH_SIZE,
        providerBudget: { cacheHits, issuerAcquisitions, maxSecRequests: issuerAcquisitions * 2, quoteRequests: 0 },
        boundaries: { researchOnly: true, ranked: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } }
    })
    tail = run.catch(() => undefined)
    return run
  }
}

function fundScreen(symbol, now) {
  const fund = getFundResearchEvidence(symbol, now)
  const current = [fund.feeFreshness, fund.holdingsFreshness].every(({ status }) => ['RECENT', 'AGING'].includes(status))
  return { symbol, issuer: fund.identity.issuer, suitability: getInvestmentResearchSuitability(symbol),
    stage: current ? 'RESEARCH_QUALIFIED' : 'SCREENED',
    quality: 'NOT_ASSESSED', metrics: null, reasons: current ? [] : ['The fund fee or holdings snapshot needs review.'],
    sourceUrl: fund.holdings.sourceUrl, asOf: fund.holdings.asOfDate, retrievedAt: null, freshness: fund.holdingsFreshness.status,
    expiresAt: current ? new Date(Math.min(Date.parse(fund.feeFreshness.usableThrough), Date.parse(fund.holdingsFreshness.usableThrough))).toISOString() : null,
    evidenceReusableUntil: current ? new Date(Math.min(Date.parse(now) + SUMMARY_TTL_MS, Date.parse(fund.feeFreshness.usableThrough), Date.parse(fund.holdingsFreshness.usableThrough))).toISOString() : null, valuationStatus: 'UNAVAILABLE',
    fund: { index: fund.indexName, indexSourceUrl: fund.indexSourceUrl, expensePercent: fund.expensePercent,
      feeSourceUrl: fund.feeSourceUrl, holdingsSourceUrl: fund.holdings.sourceUrl, holdingsCoverage: fund.holdings.coverage,
      disclosedWeightPercent: fund.shownWeightPercent } }
}

export async function screenInvestmentResearch({ offset, limit = RESEARCH_SCREEN_BATCH_SIZE, fundamentalService, now, clock = () => now }) {
  const batch = RESEARCH_SCREEN_SYMBOLS.slice(offset, offset + (limit === 1 ? 1 : RESEARCH_SCREEN_BATCH_SIZE))
  const candidates = []
  let pause = null
  let issuerAcquisitions = 0
  for (const symbol of batch) {
    if (FUND_RESEARCH_SYMBOLS.includes(symbol)) {
      candidates.push(fundScreen(symbol, now))
      continue
    }
    issuerAcquisitions += 1
    const packet = await fundamentalService.read(symbol)
    if (packet?.issues?.some((issue) => SEC_PAUSE_ISSUES.has(issue))) {
      pause = { pausedSymbol: symbol, retryAfterSeconds: Math.max(MINIMUM_SCREEN_PAUSE_SECONDS, packet.retryAfterSeconds ?? 0) }
      break
    }
    const candidate = companyScreen(symbol, packet, undefined, undefined, clock())
    const evaluatedAt = Date.parse(clock())
    const sourceTimes = Object.values(packet?.sourceRetrievalTimes ?? {}).map(Date.parse)
    const current = packet?.identity?.valid && sourceTimes.length === 2 && sourceTimes.every(time => Number.isFinite(time) && time <= evaluatedAt && evaluatedAt - time < SUMMARY_TTL_MS)
    const reusableUntil = current ? new Date(Math.min(...sourceTimes) + SUMMARY_TTL_MS).toISOString() : null
    const deadlines = [Date.parse(reusableUntil), Date.parse(packet?.freshness?.freshThrough)].filter(Number.isFinite)
    const expiresAt = current && deadlines.length === 2 ? new Date(Math.min(...deadlines)).toISOString() : null
    // Keep annual filing qualification separate from the acquisition deadline.
    // Automated cycle summaries require a current deadline; the established
    // registered research view still represents the filed-period assessment.
    candidates.push({ ...candidate, expiresAt, evidenceReusableUntil: reusableUntil, valuationStatus: 'UNAVAILABLE' })
  }

  const following = offset + candidates.length
  return { universe: 'registered', generatedAt: clock(), candidates, offset, status: pause ? 'PROVIDER_PAUSED' : 'COMPLETE', ...pause,
    nextOffset: following < RESEARCH_SCREEN_SYMBOLS.length ? following : null,
    universeSize: RESEARCH_SCREEN_SYMBOLS.length, maxCandidatesPerRequest: RESEARCH_SCREEN_BATCH_SIZE,
    providerBudget: { cacheHits: 0, issuerAcquisitions, maxSecRequests: issuerAcquisitions * 2, quoteRequests: 0 },
    boundaries: { researchOnly: true, ranked: false, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } }
}
