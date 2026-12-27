import { LONG_TERM_QUOTE_AGE_MS } from '../intelligence/longTermPortfolioPricing.js'
import { LONG_TERM_ACTION_POLICY_DEFINITION } from '../intelligence/longTermActionPolicyDefinition.js'
import { broadMarketProfile } from './broadMarketUniverse.js'

const DAY_MS = 86_400_000
const SOURCE_TTL_MS = 6 * 60 * 60 * 1000
const SCENARIOS = ['bear', 'base', 'bull']
const CASH_FLOW_KEYS = ['revenue', 'operatingIncome', 'netIncome', 'operatingCashFlow', 'capitalExpenditure', 'shareBasedCompensation']
const ANNUAL_KEYS = [...CASH_FLOW_KEYS, 'dilutedEps', 'weightedAverageDilutedShares']
const positive = (value) => Number.isFinite(value) && value > 0
const rounded = (value) => Number(value.toFixed(6))
const days = (start, end) => (Date.parse(end) - Date.parse(start)) / DAY_MS + 1
const followingDay = (date) => Number.isFinite(Date.parse(date)) ? new Date(Date.parse(date) + DAY_MS).toISOString().slice(0, 10) : null

function alignedFact(point, filing, period, unit) {
  return point && typeof filing?.sourceUrl === 'string' && filing.sourceUrl.startsWith('https://www.sec.gov/Archives/edgar/data/')
    && Number.isFinite(point.value) && point.unit === unit && point.start === period.start && point.end === period.end
    && point.accessionNumber === filing?.accessionNumber && point.sourceUrl === filing.sourceUrl && point.filed === filing.filed && point.form === filing.form
}

function alignedFacts(metrics, keys, pick, filing, period) {
  const facts = Object.fromEntries(keys.map((key) => [key, pick(metrics[key])]))
  return keys.every((key) => alignedFact(facts[key], filing, period,
    key === 'dilutedEps' ? 'USD/shares' : key === 'weightedAverageDilutedShares' ? 'shares' : 'USD')) ? facts : null
}

function cashSummary(values) {
  const { revenue, operatingIncome, netIncome, operatingCashFlow, capitalExpenditure, shareBasedCompensation } = values
  if (![revenue, operatingIncome, netIncome, operatingCashFlow, capitalExpenditure, shareBasedCompensation].every(Number.isFinite)
    || !positive(revenue) || capitalExpenditure < 0 || shareBasedCompensation < 0) return null
  const freeCashFlow = operatingCashFlow - capitalExpenditure
  const equityCashFlowProxy = freeCashFlow - shareBasedCompensation
  return { revenue, operatingIncome, netIncome, operatingCashFlow, capitalExpenditure, shareBasedCompensation,
    freeCashFlow, equityCashFlowProxy, operatingMargin: operatingIncome / revenue, cashFlowMargin: equityCashFlowProxy / revenue }
}

function valuesOf(facts) {
  return Object.fromEntries(Object.entries(facts).map(([key, point]) => [key, point.value]))
}

function collectBasis(packet) {
  const annual = packet.filings?.latest10K
  const interim = packet.filings?.latest10Q
  const metrics = packet.metrics ?? {}
  const latest = metrics.revenue?.periods?.annual
  const prior = metrics.revenue?.history?.annual?.[1]
  const ytd = metrics.revenue?.periods?.yearToDate
  const priorYtd = metrics.revenue?.priorYearToDate
  if (![annual, interim, latest, prior, ytd, priorYtd].every(Boolean)
    || ![latest, prior, ytd, priorYtd].every((period) => Number.isFinite(Date.parse(period.start)) && Number.isFinite(Date.parse(period.end)))) return { issue: 'aligned_annual_and_comparative_ytd_required' }
  if (latest.end !== annual.reportDate || ytd.end !== interim.reportDate || ytd.start !== followingDay(latest.end)
    || priorYtd.start !== latest.start || priorYtd.end >= latest.end || latest.start !== followingDay(prior.end)
    || ![latest, prior].every((period) => days(period.start, period.end) >= 350 && days(period.start, period.end) <= 380)
    || Math.abs(days(ytd.start, ytd.end) - days(priorYtd.start, priorYtd.end)) > 7
    || days(followingDay(priorYtd.end), ytd.end) < 350 || days(followingDay(priorYtd.end), ytd.end) > 380) {
    return { issue: 'incompatible_fiscal_periods' }
  }
  const annualFacts = alignedFacts(metrics, ANNUAL_KEYS, (metric) => metric?.periods?.annual, annual, latest)
  const priorFacts = alignedFacts(metrics, ANNUAL_KEYS, (metric) => metric?.history?.annual?.[1], annual, prior)
  const interimFacts = alignedFacts(metrics, CASH_FLOW_KEYS, (metric) => metric?.periods?.yearToDate, interim, ytd)
  const comparativeFacts = alignedFacts(metrics, CASH_FLOW_KEYS, (metric) => metric?.priorYearToDate, interim, priorYtd)
  if (![annualFacts, priorFacts, interimFacts, comparativeFacts].every(Boolean)) return { issue: 'complete_aligned_valuation_inputs_required' }
  if (!CASH_FLOW_KEYS.every((key) => [priorFacts, interimFacts, comparativeFacts].every((facts) => facts[key].concept === annualFacts[key].concept))
    || !ANNUAL_KEYS.every((key) => annualFacts[key].concept === priorFacts[key].concept)) return { issue: 'incompatible_valuation_concepts' }
  const latestValues = valuesOf(annualFacts)
  const priorValues = valuesOf(priorFacts)
  const ytdValues = valuesOf(interimFacts)
  const priorYtdValues = valuesOf(comparativeFacts)
  const trailingValues = Object.fromEntries(CASH_FLOW_KEYS.map((key) => [key, latestValues[key] + ytdValues[key] - priorYtdValues[key]]))
  const annualSummary = cashSummary(latestValues)
  const priorSummary = cashSummary(priorValues)
  const interimSummary = cashSummary(ytdValues)
  const priorInterimSummary = cashSummary(priorYtdValues)
  const trailing = cashSummary(trailingValues)
  if (![annualSummary, priorSummary, interimSummary, priorInterimSummary, trailing].every(Boolean)
    || ![annualSummary.operatingIncome, priorSummary.operatingIncome, trailing.operatingIncome, latestValues.netIncome, priorValues.netIncome,
      latestValues.dilutedEps, priorValues.dilutedEps, latestValues.weightedAverageDilutedShares, priorValues.weightedAverageDilutedShares].every(positive)) {
    return { issue: 'profitable_operating_business_and_valid_cash_inputs_required' }
  }
  const shares = metrics.weightedAverageDilutedShares?.periods?.quarterly
  if (!alignedFact(shares, interim, { start: shares?.start, end: interim.reportDate }, 'shares') || !positive(shares.value)
    || days(shares.start, shares.end) < 70 || days(shares.start, shares.end) > 110) return { issue: 'current_discrete_quarter_diluted_shares_required' }
  const debt = metrics.debt?.periods?.instant
  const cash = metrics.cashAndCashEquivalents?.periods?.instant
  const securities = metrics.marketableSecurities?.periods?.instant
  const balancePeriod = { start: null, end: interim.reportDate }
  if (![debt, cash].every((point) => alignedFact(point, interim, balancePeriod, 'USD') && point.value >= 0)
    || !alignedFact(metrics.shareholdersEquity?.periods?.instant, interim, balancePeriod, 'USD') || !positive(metrics.shareholdersEquity.periods.instant.value)) {
    return { issue: 'aligned_current_cash_debt_and_equity_required' }
  }
  return { annual: { start: latest.start, end: latest.end, ...annualSummary, facts: annualFacts }, priorAnnual: { start: prior.start, end: prior.end, ...priorSummary, facts: priorFacts },
    yearToDate: { start: ytd.start, end: ytd.end, ...interimSummary, facts: interimFacts }, priorYearToDate: { start: priorYtd.start, end: priorYtd.end, ...priorInterimSummary, facts: comparativeFacts },
    trailing: { start: followingDay(priorYtd.end), end: ytd.end, ...trailing, derivation: 'latest annual + current fiscal YTD − comparative fiscal YTD' },
    historicalGrowth: { revenuePercent: rounded((latestValues.revenue / priorValues.revenue - 1) * 100), earningsPercent: rounded((latestValues.netIncome / priorValues.netIncome - 1) * 100),
      annualDilutedShareChangePercent: rounded((latestValues.weightedAverageDilutedShares / priorValues.weightedAverageDilutedShares - 1) * 100) },
    dilutedShares: shares, cash, debt, marketableSecurities: alignedFact(securities, interim, balancePeriod, 'USD') && securities.value >= 0 ? securities : null,
    debtDisclosures: metrics.debt.disclosures, debtComponents: metrics.debt.components, currency: 'USD', startingMargin: Math.min(trailing.cashFlowMargin, interimSummary.cashFlowMargin) }
}

// The current filed balance sheet can be annual or interim. A former quarter
// cannot establish current obligations once a newer annual filing is available.
function currentFiling(packet) {
  const annual = packet.filings?.latest10K
  const interim = packet.filings?.latest10Q
  return interim?.reportDate > (annual?.reportDate ?? '') ? interim : annual
}

function currentCapitalClaims(packet, filing) {
  const period = { start: null, end: filing?.reportDate }
  const instant = (key, unit = 'USD') => {
    const point = packet.metrics?.[key]?.periods?.instant
    return alignedFact(point, filing, period, unit) ? point : null
  }
  const observations = Object.fromEntries(['preferredShares', 'preferredSharesIssued', 'preferredEquity', 'convertiblePreferredEquity', 'noncontrollingInterest', 'noncontrollingInterestInVIE'].map(key => [key,
    instant(key, ['preferredShares', 'preferredSharesIssued'].includes(key) ? 'shares' : 'USD')]))
  const { preferredShares, preferredSharesIssued, preferredEquity, convertiblePreferredEquity, noncontrollingInterest, noncontrollingInterestInVIE } = observations
  const consolidated = instant('consolidatedEquity')
  const parent = instant('parentEquity')
  const outsideEquity = consolidated && parent ? consolidated.value - parent.value : null
  const specialized = []
  const missing = []
  if ([preferredShares, preferredSharesIssued, preferredEquity, convertiblePreferredEquity].some(point => point && point.value > 0)) specialized.push('preferred_equity_claim_requires_separate_valuation')
  else if (!(preferredShares?.value === 0 || preferredSharesIssued?.value === 0) || [preferredShares, preferredSharesIssued, preferredEquity, convertiblePreferredEquity].some(point => point && point.value !== 0)) missing.push('current_preferred_share_claim_evidence_required')
  if ([noncontrollingInterest, noncontrollingInterestInVIE].some(point => point && point.value !== 0) || (outsideEquity !== null && outsideEquity !== 0)) specialized.push('noncontrolling_interest_requires_separate_valuation')
  else if (!(noncontrollingInterest?.value === 0 || outsideEquity === 0)) missing.push('current_consolidated_noncontrolling_interest_evidence_required')
  return { observations, specialized, missing, instant }
}

function leaseBalance(instant, disclosed, filing, prefix) {
  const period = { start: null, end: filing?.reportDate }
  const total = alignedFact(disclosed, filing, period, 'USD') ? disclosed : null
  const current = instant(`${prefix}Current`)
  const noncurrent = instant(`${prefix}Noncurrent`)
  const split = current && noncurrent ? current.value + noncurrent.value : null
  const conflict = [total, current, noncurrent].some(point => point && point.value < 0)
    || (total && (split !== null && total.value !== split || [current, noncurrent].some(point => point && point.value > total.value)))
  return { total, current, noncurrent, value: conflict ? null : total?.value ?? split, conflict: Boolean(conflict) }
}

// Company Facts supplies consolidated observations, but cannot prove the absence
// of untagged instruments, share classes or material contractual commitments.
// An approved model profile must bind its review of those disclosures to the
// current filing. A review never overrides contradictory filed numeric evidence.
function disclosureReviewIssues(review, filing) {
  if (!review || !filing || review.accessionNumber !== filing.accessionNumber || review.sourceUrl !== filing.sourceUrl) return ['current_filing_share_rights_financing_and_commitments_review_required']
  const requirements = {
    shareRights: 'COMMON_ECONOMIC_RIGHTS_RECONCILED', convertibleSecurities: 'NO_UNMODELED_CONVERTIBLE_SECURITIES',
    reinvestmentCommitments: 'MATERIAL_COMMITMENTS_RECONCILED', operatingLeases: 'OPERATING_LEASE_CASH_FLOWS_RECONCILED',
    financing: 'EQUITY_CASH_FLOW_DEBT_AND_NONOPERATING_ASSETS_RECONCILED',
  }
  return Object.entries(requirements).filter(([key, expected]) => review[key] !== expected).map(([key]) => `current_filing_review_required:${key}`)
}

export function assessOperatingValuationEvidence({ packet, disclosureReview, now = packet?.generatedAt } = {}) {
  const profile = broadMarketProfile(packet?.valuationIndustryCode)
  const result = (classification, issues, extras = {}) => ({ classification, issues, ...extras })
  if (packet?.valuationResearchOnly !== true || packet.screeningOnly === true || packet.identity?.valid !== true || !['AVAILABLE', 'DEGRADED'].includes(packet.status)) {
    return result('INSUFFICIENT_EVIDENCE', ['identity_bound_valuation_evidence_required'])
  }
  if (profile !== 'OPERATING_COMPANY') return result(profile === 'UNCLASSIFIED' ? 'INSUFFICIENT_EVIDENCE' : 'SPECIALIZED_METHODOLOGY_REQUIRED', ['industry_appropriate_valuation_methodology_required'])
  const nowMs = Date.parse(now)
  const times = Object.values(packet.sourceRetrievalTimes ?? {}).map(Date.parse)
  if (packet.freshness?.status !== 'FRESH' || times.length !== 2 || !times.every(time => Number.isFinite(time) && time <= nowMs && nowMs - time < SOURCE_TTL_MS)) {
    return result('INSUFFICIENT_EVIDENCE', ['fresh_valuation_source_evidence_required'])
  }
  const filing = currentFiling(packet)
  const { observations, specialized, missing, instant } = currentCapitalClaims(packet, filing)
  const borrowing = packet.metrics?.debt
  const financeLease = leaseBalance(instant, borrowing?.disclosures?.financeLeaseLiability, filing, 'financeLease')
  const operatingLease = leaseBalance(instant, borrowing?.disclosures?.operatingLeaseLiability, filing, 'operatingLease')
  const obligations = Object.fromEntries(['purchaseCommitments', 'otherCommitments', 'shortTermLeaseCommitments', 'dividendPayable',
    ...['grossGuaranteeExposure', 'contingentCloudCommitments'].filter(key => packet.metrics[key]),
  ].map(key => [key, instant(key)]))
  const commonShares = instant('commonShares', 'shares')
  const quarter = packet.metrics?.weightedAverageDilutedShares?.periods?.quarterly
  const duration = { start: quarter?.start, end: filing?.reportDate }
  const quarterly = key => {
    const point = packet.metrics?.[key]?.periods?.quarterly
    return alignedFact(point, filing, duration, 'shares') ? point : null
  }
  const basic = quarterly('weightedAverageBasicShares')
  const convertibleDebt = quarterly('incrementalConvertibleDebtShares')
  const convertiblePreferred = quarterly('incrementalConvertiblePreferredShares')
  if ([convertibleDebt, convertiblePreferred].some(point => point && point.value > 0)) specialized.push('convertible_security_dilution_requires_separate_valuation')
  if (!commonShares || commonShares.value <= 0 || !basic || basic.value <= 0 || !alignedFact(quarter, filing, duration, 'shares') || quarter.value < basic.value) missing.push('aligned_current_common_and_diluted_share_evidence_required')
  if (financeLease.conflict || operatingLease.conflict) missing.push('lease_balance_evidence_conflict')
  if (financeLease.value > 0 || [financeLease.total, financeLease.current, financeLease.noncurrent].some(point => point?.value > 0)) specialized.push('finance_lease_principal_and_reinvestment_require_separate_modeling')
  else if (financeLease.value !== 0) missing.push('current_finance_lease_balance_evidence_required')
  if (operatingLease.value === null) missing.push('current_operating_lease_balance_evidence_required')
  if (Object.entries(obligations).some(([key, point]) => key !== 'dividendPayable' && point?.value > 0)) specialized.push('disclosed_contractual_commitments_require_reinvestment_modeling')
  if (obligations.dividendPayable?.value > 0) missing.push('declared_distribution_and_equity_value_reconciliation_required')
  const period = { start: null, end: filing?.reportDate }
  const debt = borrowing?.periods?.instant
  if (!alignedFact(debt, filing, period, 'USD') || debt.value < 0) missing.push('aligned_current_borrowing_evidence_required')
  if (Object.values(obligations).some(point => point && point.value < 0)) missing.push('invalid_contractual_obligation_evidence')
  if (packet.issues?.some(issue => issue.startsWith('unit_mismatch:') || (/^(conflicting_values|conflicting_concepts|ambiguous_period_start):/.test(issue) && issue.endsWith(':' + filing?.reportDate)))) missing.push('conflicting_or_incompatible_current_filing_evidence')
  missing.push(...disclosureReviewIssues(disclosureReview, filing))
  const basis = collectBasis(packet)
  if (basis.issue) missing.push(basis.issue)
  else if (packet.metrics?.capitalExpenditure?.comparisonBasis !== 'PPE_CASH_PURCHASES') missing.push('comparable_cash_reinvestment_basis_required')
  const issues = [...new Set([...specialized, ...missing])]
  return result(specialized.length ? 'SPECIALIZED_METHODOLOGY_REQUIRED' : issues.length ? 'INSUFFICIENT_EVIDENCE' : 'ELIGIBLE_FOR_MODEL_REVIEW', issues, {
    capitalClaims: observations, obligations, financeLease, operatingLease, commonShares, basicShares: basic, dilutedShares: quarter ?? null,
    ...(issues.length ? {} : { basis }),
  })
}
function validScenario(assumptions, horizon) {
  const { explicitGrowthRate: growth, targetCashFlowMargin: margin, discountRate: discount, terminalGrowthRate: terminal } = assumptions ?? {}
  return Number.isInteger(horizon) && horizon >= 1 && horizon <= 10 && Number.isFinite(growth) && growth > -1 && growth <= 0.5
    && positive(margin) && margin <= 1 && positive(discount) && discount <= 0.3 && Number.isFinite(terminal) && terminal >= -0.05 && terminal <= 0.06
    && discount - terminal >= 0.01 - Number.EPSILON
}

function project(basis, assumptions, horizon) {
  if (!validScenario(assumptions, horizon)) return null
  let revenue = basis.trailing.revenue
  let presentValueExplicit = 0
  const forecast = []
  for (let year = 1; year <= horizon; year += 1) {
    revenue *= 1 + assumptions.explicitGrowthRate
    const margin = basis.startingMargin + (assumptions.targetCashFlowMargin - basis.startingMargin) * year / horizon
    const cashFlow = revenue * margin
    const presentValue = cashFlow / (1 + assumptions.discountRate) ** year
    forecast.push({ year, revenue, margin, cashFlow, presentValue })
    presentValueExplicit += presentValue
  }
  const terminalCashFlow = revenue * assumptions.targetCashFlowMargin * (1 + assumptions.terminalGrowthRate)
  const terminalValue = terminalCashFlow / (assumptions.discountRate - assumptions.terminalGrowthRate)
  const presentValueTerminal = terminalValue / (1 + assumptions.discountRate) ** horizon
  const valuePerShare = (presentValueExplicit + presentValueTerminal) / basis.dilutedShares.value
  if (![terminalValue, presentValueTerminal, presentValueExplicit, valuePerShare].every(Number.isFinite) || !positive(valuePerShare)) return null
  return { valuePerShare: rounded(valuePerShare), forecast, terminalValue, presentValueExplicit, presentValueTerminal,
    terminalContributionPercent: rounded(presentValueTerminal / (presentValueExplicit + presentValueTerminal) * 100),
    formula: 'PV(explicit revenue × cash-flow margin) + PV(terminal cash flow / (discount rate − terminal growth)), divided by latest diluted share count' }
}

function sensitivity(basis, base, horizon) {
  const factors = [['explicitGrowthRate', 'Revenue growth', 0.02], ['targetCashFlowMargin', 'Target cash-flow margin', 0.02],
    ['discountRate', 'Equity discount rate', 0.01], ['terminalGrowthRate', 'Terminal growth', 0.005]]
  return factors.map(([key, label, step]) => ({ key, label, cells: [-1, 0, 1].map((direction) => {
    const input = rounded(base[key] + direction * step)
    return { input, valuePerShare: project(basis, { ...base, [key]: input }, horizon)?.valuePerShare ?? null }
  }) }))
}

export function buildOperatingBusinessValuation({ packet, assumptions, base, now = packet?.generatedAt }) {
  const unavailable = (issue) => ({ ...base, issues: [issue], boundaries: { ...base.boundaries, researchOnly: true, decisionEligible: false } })
  const nowMs = Date.parse(now)
  const times = Object.values(packet?.sourceRetrievalTimes ?? {}).map(Date.parse)
  if (packet?.valuationResearchOnly !== true || packet.screeningOnly === true || packet.identity?.valid !== true || packet.symbol !== assumptions.symbol
    || !['AVAILABLE', 'DEGRADED'].includes(packet.status) || packet.metrics?.capitalExpenditure?.comparisonBasis !== assumptions.cashExpenditureBasis
    || packet.issuer?.cik !== assumptions.cik || packet.issuer?.mic !== assumptions.mic || packet.valuationIndustryCode !== assumptions.sic
    || packet.freshness?.status !== 'FRESH' || times.length !== 2 || !times.every((time) => Number.isFinite(time) && time <= nowMs && nowMs - time < SOURCE_TTL_MS)) {
    return unavailable('fresh_approved_operating_company_valuation_evidence_required')
  }
  const eligibility = assessOperatingValuationEvidence({ packet, disclosureReview: assumptions.disclosureReview, now })
  if (eligibility.classification !== 'ELIGIBLE_FOR_MODEL_REVIEW') return { ...unavailable(eligibility.issues[0]), issues: eligibility.issues,
    capitalClaims: eligibility.capitalClaims, eligibility }
  const basis = eligibility.basis
  const annualAge = (nowMs - Date.parse(basis.annual.end)) / DAY_MS
  const interimAge = (nowMs - Date.parse(basis.trailing.end)) / DAY_MS
  if (!(annualAge >= 0 && annualAge <= 460 && interimAge >= 0 && interimAge <= 180) || !Number.isFinite(basis.startingMargin) || basis.startingMargin < -1 || basis.startingMargin > 1) {
    return unavailable('current_and_comparable_cash_flow_basis_required')
  }
  const scenarios = Object.fromEntries(SCENARIOS.map((name) => [name, { assumptions: assumptions.scenarios[name],
    projection: project(basis, assumptions.scenarios[name], assumptions.horizonYears) }]))
  const estimates = SCENARIOS.map((name) => scenarios[name].projection?.valuePerShare)
  if (!estimates.every((value, i) => positive(value) && (i === 0 || value > estimates[i - 1]))) return unavailable('invalid_or_unordered_valuation_scenarios')
  const expiry = Math.min(...times.map((time) => time + SOURCE_TTL_MS), Date.parse(packet.freshness.freshThrough),
    Date.parse(basis.annual.end) + 460 * DAY_MS, Date.parse(basis.trailing.end) + 180 * DAY_MS)
  if (!Number.isFinite(expiry) || expiry <= nowMs) return unavailable('valuation_evidence_expired')
  return { ...base, status: 'AVAILABLE', modelClass: assumptions.modelClass, method: assumptions.method, assumptionStatus: assumptions.status,
    contextSourceUrl: assumptions.contextSourceUrl, limitations: assumptions.limitations, basis, scenarios,
    intrinsicValueRange: { low: estimates[0], base: estimates[1], high: estimates[2], unit: 'USD/share' },
    sensitivity: sensitivity(basis, assumptions.scenarios.base, assumptions.horizonYears), evidenceExpiresAt: new Date(expiry).toISOString(),
    boundaries: { ...base.boundaries, researchOnly: true, decisionEligible: false }, issues: [] }
}

export function compareResearchValuationToQuote({ valuation, symbol, compatibleMics, priceEvidence, now, evidenceExpiresAt }) {
  const unavailable = { classification: 'INSUFFICIENT_EVIDENCE', reason: valuation?.status === 'AVAILABLE' ? 'Verified current listing-bound USD quote and valuation required.' : 'A current qualified valuation is required before comparing market prices.' }
  const price = priceEvidence?.price
  const quote = priceEvidence?.provenance
  const nowMs = Date.parse(now)
  const observed = Date.parse(quote?.asOf)
  const value = valuation?.intrinsicValueRange
  const evidenceDeadlines = [evidenceExpiresAt, valuation?.evidenceExpiresAt].filter((value) => value != null).map(Date.parse)
  const deadline = evidenceDeadlines.length ? Math.min(observed + LONG_TERM_QUOTE_AGE_MS, ...evidenceDeadlines) : null
  if (valuation?.status !== 'AVAILABLE' || valuation.symbol !== symbol || ![value?.low, value?.base, value?.high].every(positive) || !(value.low <= value.base && value.base <= value.high)
    || !positive(price) || priceEvidence.symbol !== symbol || !compatibleMics?.includes(priceEvidence.instrumentIdentity?.mic) || priceEvidence.instrumentIdentity?.currency !== 'USD'
    || quote?.dataStatus !== 'LIVE' || quote.fallbackUsed !== false || typeof quote.provider !== 'string' || !quote.provider.trim() || /unknown|mock|simulated/i.test(quote.provider)
    || !Number.isFinite(nowMs) || !Number.isFinite(observed) || observed > nowMs || !Number.isFinite(deadline) || deadline <= nowMs) return unavailable
  const marginOfSafetyPercent = (value.base - price) / value.base * 100
  return { classification: marginOfSafetyPercent >= LONG_TERM_ACTION_POLICY_DEFINITION.buyMinimumMarginOfSafetyPercent ? 'POTENTIALLY_UNDERVALUED' : price > value.high ? 'POTENTIALLY_OVERVALUED' : 'FAIRLY_VALUED',
    marginOfSafetyPercent: rounded(marginOfSafetyPercent), impliedUpsidePercent: rounded((value.base / price - 1) * 100), price, source: quote.provider, asOf: quote.asOf,
    expiresAt: new Date(deadline).toISOString(), reason: 'Research classification uses the 25% base-value margin-of-safety threshold and the modeled bull estimate. Owner investment eligibility is separate.' }
}

// A cyclically normalized common-equity cash-flow proxy. Unlike the generic
// interim-only model, a newer full annual filing is a complete current basis.
// The three comparable years constrain the transition from current cash flows.
const CYCLICAL_METHOD = 'CYCLICAL_EQUITY_CASH_FLOW_DCF'
export const REVIEWED_EARNINGS_METHOD = 'REVIEWED_NORMALIZED_COMMON_EARNINGS'
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)]
const cashRatios = summary => ({ operatingCashMargin: summary.operatingCashFlow / summary.revenue,
  capitalExpenditureMargin: summary.capitalExpenditure / summary.revenue, compensationMargin: summary.shareBasedCompensation / summary.revenue })

function reviewedFiling(review, filing, at) {
  return Boolean(review && filing && review.accessionNumber === filing.accessionNumber && review.reportDate === filing.reportDate
    && review.filed === filing.filed && review.sourceUrl === filing.sourceUrl && /^[a-f0-9]{64}$/.test(review.documentSha256)
    && Date.parse(review.retrievedAt) >= Date.parse(filing.filed) && Date.parse(review.retrievedAt) <= at)
}

function adjustedCashSummary(facts, period, review, accrualModel) {
  const values = valuesOf(facts)
  const entry = review.cashAdjustments?.find(item => item.start === period.start && item.end === period.end && item.accessionNumber === facts.revenue.accessionNumber)
  if (!entry && !accrualModel) return null
  if (entry && (entry.sourceUrl !== facts.revenue.sourceUrl || !Number.isFinite(entry.value) || entry.value < 0 || entry.value > values.operatingCashFlow || !entry.reason)) return null
  const summary = cashSummary({ ...values, operatingCashFlow: entry ? values.operatingCashFlow - entry.value : values.operatingCashFlow })
  return summary && { ...summary, reportedOperatingCashFlow: values.operatingCashFlow, cashAdjustment: entry ?? null, start: period.start, end: period.end, facts }
}

function cyclicalBasis(packet, review, annual, current, accrualModel = false) {
  const metrics = packet.metrics ?? {}
  const periods = metrics.revenue?.history?.annual?.slice(0,3) ?? []
  if (periods.length !== 3 || periods[0].end !== annual.reportDate || periods.some((period,index) => days(period.start,period.end)<350 || days(period.start,period.end)>380
    || (index<2 && period.start!==followingDay(periods[index+1].end)))) return { issue:'three_contiguous_annual_periods_required' }
  const annualFacts = periods.map(period => alignedFacts(metrics, ANNUAL_KEYS, metric => metric?.history?.annual?.find(point=>point.start===period.start&&point.end===period.end), annual, period))
  if (annualFacts.some(facts=>!facts) || !ANNUAL_KEYS.every(key=>annualFacts.every(facts=>facts[key].concept===annualFacts[0][key].concept))) return { issue:'three_aligned_annual_cash_flow_and_earnings_periods_required' }
  const history = annualFacts.map((facts,index)=>adjustedCashSummary(facts,periods[index],review,accrualModel))
  if (history.some(summary=>!summary || !positive(summary.operatingIncome) || !positive(summary.netIncome) || !positive(summary.operatingCashFlow))
    || annualFacts.some(({netIncome,dilutedEps,weightedAverageDilutedShares})=>!positive(dilutedEps.value)||!positive(weightedAverageDilutedShares.value)
      || Math.abs(netIncome.value/weightedAverageDilutedShares.value-dilutedEps.value)>Math.max(.02,dilutedEps.value*.015))) return { issue:'positive_comparable_operating_business_and_reviewed_cash_inputs_required' }
  let trailing = { ...history[0], derivation:'latest complete annual period' }
  let interim = null
  if (current.form.startsWith('10-Q')) {
    const ytd=metrics.revenue?.periods?.yearToDate, prior=metrics.revenue?.priorYearToDate
    if (!ytd || !prior || ytd.end!==current.reportDate || ytd.start!==followingDay(annual.reportDate) || prior.start!==periods[0].start || prior.end>=annual.reportDate
      || Math.abs(days(ytd.start,ytd.end)-days(prior.start,prior.end))>7 || days(followingDay(prior.end),ytd.end)<350 || days(followingDay(prior.end),ytd.end)>380) return { issue:'aligned_current_and_comparative_interim_periods_required' }
    const nowFacts=alignedFacts(metrics,CASH_FLOW_KEYS,metric=>metric?.periods?.yearToDate,current,ytd)
    const priorFacts=alignedFacts(metrics,CASH_FLOW_KEYS,metric=>metric?.priorYearToDate,current,prior)
    if (!nowFacts || !priorFacts || !CASH_FLOW_KEYS.every(key=>nowFacts[key].concept===priorFacts[key].concept&&nowFacts[key].concept===annualFacts[0][key].concept)) return { issue:'aligned_interim_cash_flow_inputs_required' }
    const nowCash=adjustedCashSummary(nowFacts,ytd,review,accrualModel), priorCash=adjustedCashSummary(priorFacts,prior,review,accrualModel)
    if (!nowCash || !priorCash) return { issue:'reviewed_interim_cash_adjustments_required' }
    const values=Object.fromEntries(CASH_FLOW_KEYS.map(key=>[key,history[0][key]+nowCash[key]-priorCash[key]]))
    const summary=cashSummary(values)
    if (!summary || !positive(summary.operatingCashFlow) || !positive(summary.operatingIncome) || !positive(summary.netIncome)) return { issue:'valid_positive_trailing_operating_business_required' }
    trailing={...summary,start:followingDay(prior.end),end:ytd.end,reportedOperatingCashFlow:history[0].reportedOperatingCashFlow+nowCash.reportedOperatingCashFlow-priorCash.reportedOperatingCashFlow,derivation:'latest annual plus current YTD less comparative YTD'}
    interim={current:nowCash,prior:priorCash}
  }
  const sharePeriod=current.form.startsWith('10-Q')?'quarterly':'annual'
  const diluted=metrics.weightedAverageDilutedShares?.periods?.[sharePeriod],basic=metrics.weightedAverageBasicShares?.periods?.[sharePeriod],cover=metrics.sharesOutstanding?.periods?.instant
  const expectedDuration={start:diluted?.start,end:current.reportDate}
  if (!alignedFact(diluted,current,expectedDuration,'shares') || !alignedFact(basic,current,expectedDuration,'shares') || !positive(basic.value) || diluted.value<basic.value
    || !(sharePeriod==='annual'?days(diluted.start,diluted.end)>=350&&days(diluted.start,diluted.end)<=380:days(diluted.start,diluted.end)>=70&&days(diluted.start,diluted.end)<=110)
    || !alignedFact(cover,current,{start:null,end:cover?.end},'shares') || !positive(cover.value) || cover.end<current.reportDate || cover.end>current.filed) return { issue:'aligned_diluted_basic_and_latest_cover_shares_required' }
  const instant = key=>{const point=metrics[key]?.periods?.instant;return alignedFact(point,current,{start:null,end:current.reportDate},'USD')?point:null}
  const debt=instant('debt'),cash=instant('cashAndCashEquivalents'),assets=instant('assets'),liabilities=instant('liabilities'),parent=instant('parentEquity')
  if (![debt,cash,assets,liabilities,parent].every(point=>point&&point.value>=0) || !positive(parent.value) || assets.value-liabilities.value!==parent.value) return { issue:'complete_current_balance_sheet_and_common_equity_reconciliation_required' }
  const preferredShares=metrics.preferredSharesIssued?.periods?.instant??metrics.preferredShares?.periods?.instant
  const preferred=instant('preferredEquity'), outside=instant('noncontrollingInterest'), vie=instant('noncontrollingInterestInVIE'), consolidated=instant('consolidatedEquity')
  const preferredExplicitlyZero = alignedFact(preferredShares,current,{start:null,end:current.reportDate},'shares') && preferredShares.value===0
  const currentEquityReconciled = accrualModel && review.capitalClaims === 'COMMON_ONLY_EQUITY_ROLL_FORWARD_REVIEWED'
  if (!(preferredExplicitlyZero || currentEquityReconciled)
    || [metrics.preferredSharesIssued?.periods?.instant,metrics.preferredShares?.periods?.instant].some(point=>alignedFact(point,current,{start:null,end:current.reportDate},'shares')&&point.value!==0) || (preferred && preferred.value!==0)
    || (outside && outside.value!==0) || (vie && vie.value!==0) || (consolidated && consolidated.value!==parent.value) || positive(instant('convertiblePreferredEquity')?.value)
    || [metrics.incrementalConvertibleDebtShares?.periods?.quarterly,metrics.incrementalConvertiblePreferredShares?.periods?.quarterly].some(point=>point?.value>0)) return { issue:'preferred_convertible_or_outside_common_equity_claim_requires_separate_modeling',specialized:true }
  const directFinance=leaseBalance(instant,metrics.debt?.disclosures?.financeLeaseLiability,current,'financeLease')
  const directOperating=leaseBalance(instant,metrics.debt?.disclosures?.operatingLeaseLiability,current,'operatingLease')
  const accrualLeaseModel = accrualModel && review.financeLeases === 'PRINCIPAL_AND_LEASE_ASSETS_RECONCILED'
  const hasFinanceLeases = [directFinance.total, directFinance.current, directFinance.noncurrent].some(point => point?.value > 0)
    || [metrics.financeLeasePrincipalPayments, metrics.newFinanceLeaseAssets].some(metric => ['annual', 'yearToDate'].some(period => metric?.periods?.[period]?.value > 0))
  if (directFinance.conflict || directOperating.conflict || (hasFinanceLeases && !accrualLeaseModel)) return {issue:'separate_finance_lease_cash_flow_required',specialized:true}
  if (packet.issues?.some(issue=>issue.startsWith('unit_mismatch:')||(/^(conflicting_values|conflicting_concepts|ambiguous_period_start):/.test(issue)&&issue.endsWith(':'+current.reportDate)))) return {issue:'conflicting_current_filing_evidence'}
  const annualRatios=history.map(cashRatios),currentRatios=cashRatios(trailing)
  const start={operatingCashMargin:Math.min(currentRatios.operatingCashMargin,median(annualRatios.map(r=>r.operatingCashMargin))),
    capitalExpenditureMargin:Math.max(currentRatios.capitalExpenditureMargin,median(annualRatios.map(r=>r.capitalExpenditureMargin))),
    compensationMargin:Math.max(currentRatios.compensationMargin,median(annualRatios.map(r=>r.compensationMargin)))}
  return {history, trailing, interim, annualRatios, currentRatios, start, startingMargin:start.operatingCashMargin-start.capitalExpenditureMargin-start.compensationMargin,
    dilutedShares:{...diluted,value:Math.max(diluted.value,cover.value)}, shareEvidence:{diluted,basic,cover}, cash,debt,assets,liabilities,parent,
    shortTermInvestments:instant('shortTermInvestments'), marketableSecurities:instant('marketableSecurities'), preferredShares,preferred,
    operatingLease:directOperating,financeLease:directFinance,dividendPayable:instant('dividendPayable'),balanceResidual:assets.value-liabilities.value-parent.value,
    currency:'USD',disclosureReview:review }
}

function normalizedEarnings(period) {
  const inputs = period.facts.operatingIncome.derivation?.inputs
  if (period.facts.operatingIncome.concept !== 'AtlasOperatingIncomeBridge' || !inputs || !positive(inputs.pretax?.value)
    || !Number.isFinite(inputs.interest?.value) || inputs.interest.value < 0 || period.netIncome > inputs.pretax.value) return null
  return { pretax: inputs.pretax.value, recurringPretax: period.operatingIncome - inputs.interest.value,
    netIncome: period.netIncome, sourceUrl: period.facts.operatingIncome.sourceUrl, start: period.start, end: period.end }
}

function afterTaxNormalized({ pretax, recurringPretax, netIncome }) {
  const shareAfterTax = netIncome / pretax
  return positive(pretax) && positive(recurringPretax) && shareAfterTax >= 0.6 && shareAfterTax <= 1
    ? recurringPretax * shareAfterTax : null
}

function financeLeaseCashBasis(packet, basis, annual, current) {
  const read = (period, filing, pick) => {
    const principal = pick(packet.metrics.financeLeasePrincipalPayments)
    const additions = pick(packet.metrics.newFinanceLeaseAssets)
    return [principal, additions].every(point => alignedFact(point, filing, period, 'USD') && point.value >= 0)
      ? { principal, additions } : null
  }
  const years = basis.history.map(period => read(period, annual, metric =>
    metric?.history?.annual?.find(point => point.start === period.start && point.end === period.end)))
  const interim = basis.interim && [
    read(basis.interim.current, current, metric => metric?.periods?.yearToDate),
    read(basis.interim.prior, current, metric => metric?.priorYearToDate),
  ]
  if (!years.every(Boolean) || (interim && !interim.every(Boolean))) return null
  const trailing = Object.fromEntries(['principal', 'additions'].map(key => [
    key, years[0][key].value + (interim ? interim[0][key].value - interim[1][key].value : 0),
  ]))
  if (![trailing.principal, trailing.additions].every(value => value >= 0)) return null
  const yearReserves = years.map(({ principal, additions }) => Math.max(principal.value, additions.value))
  return { years, interim, trailing, yearReserves, trailingReserve: Math.max(trailing.principal, trailing.additions) }
}

function reconciledDistribution(packet, review, current, shareCount, at) {
  const observation = packet.metrics.dividendPayable?.periods?.instant
  const disclosure = review.settledDistribution
  if (!disclosure && !observation) return { valid: true, distribution: null }
  if (!alignedFact(observation, current, { start: null, end: current.reportDate }, 'USD')) return { valid: false }
  if (!disclosure && observation.value === 0) return { valid: true, distribution: null }
  if (!disclosure || observation.value !== disclosure.payable || !positive(disclosure.perShare)
    || !Number.isFinite(disclosure.nonrecurringTaxBenefit) || disclosure.nonrecurringTaxBenefit < 0
    || Math.abs(observation.value / disclosure.perShare / shareCount - 1) > 0.01
    || !(current.reportDate < disclosure.recordDate && disclosure.recordDate <= disclosure.paid
      && Date.parse(disclosure.paid) <= Date.parse(current.filed) && Date.parse(disclosure.paid) <= at)) return { valid: false }
  return { valid: true, distribution: { ...disclosure, sourceUrl: current.sourceUrl } }
}

// Equity multiples apply to normalized common earnings after interest and tax.
// Accrual lease costs remain in earnings. The observed cash proxy caps the
// earnings basis but is not modeled as distributable cash.
export function buildReviewedEarningsValuation({ packet, assumptions, base, now = packet?.generatedAt }) {
  const unavailable = (issues, specialized = false) => ({ ...base, issues,
    boundaries: { ...base.boundaries, researchOnly: true, decisionEligible: false },
    eligibility: { classification: specialized ? 'SPECIALIZED_METHODOLOGY_REQUIRED' : 'INSUFFICIENT_EVIDENCE', issues } })
  const annual = packet.filings?.latest10K, current = currentFiling(packet), review = assumptions.disclosureReview
  const at = Date.parse(now), times = Object.values(packet.sourceRetrievalTimes ?? {}).map(Date.parse)
  if (packet.valuationResearchOnly !== true || packet.screeningOnly === true || !packet.identity?.valid
    || !['AVAILABLE', 'DEGRADED'].includes(packet.status) || packet.symbol !== assumptions.symbol
    || packet.issuer?.cik !== assumptions.cik || packet.issuer?.mic !== assumptions.mic || packet.valuationIndustryCode !== assumptions.sic
    || broadMarketProfile(assumptions.sic) !== 'OPERATING_COMPANY' || packet.metrics?.capitalExpenditure?.comparisonBasis !== 'PPE_CASH_PURCHASES'
    || packet.freshness?.status !== 'FRESH' || times.length !== 2 || !times.every(t => Number.isFinite(t) && t <= at && at - t < SOURCE_TTL_MS)) {
    return unavailable(['fresh_identity_bound_normalized_earnings_evidence_required'])
  }
  if (!reviewedFiling(review?.annual, annual, at) || !reviewedFiling(review?.current, current, at)
    || review.capitalClaims !== 'COMMON_ONLY_EQUITY_ROLL_FORWARD_REVIEWED'
    || !['IMMATERIAL_PER_FILINGS_ACCRUAL_COST_INCLUDED', 'PRINCIPAL_AND_LEASE_ASSETS_RECONCILED'].includes(review.financeLeases)
    || review.commitments !== 'OPERATING_AND_REINVESTMENT_COMMITMENTS_REVIEWED'
    || review.debt !== 'STEADY_DEBT_AND_INTEREST_CONTEXT_REVIEWED' || !review.findings?.length) {
    return unavailable(['current_filing_common_equity_financing_and_reinvestment_review_required'])
  }
  const basis = cyclicalBasis(packet, review, annual, current, true)
  if (basis.issue) return unavailable([basis.issue], basis.specialized)
  const { valid, distribution } = reconciledDistribution(packet, review, current, basis.dilutedShares.value, at)
  if (!valid) return unavailable(['declared_distribution_and_equity_value_reconciliation_required'])
  const periods = basis.history.map(normalizedEarnings)
  const recent = basis.interim && [basis.interim.current, basis.interim.prior].map(normalizedEarnings)
  if (periods.some(point => !point) || recent?.some(point => !point)) return unavailable(['aligned_pretax_interest_and_nonoperating_income_required'])
  const refund = review.interimRefund
  const taxBenefit = distribution?.nonrecurringTaxBenefit ?? 0
  const cashRefund = refund?.cashReceipt ?? 0
  if (taxBenefit > 0 || refund) {
    if (!recent || taxBenefit > recent[0].netIncome || (refund && (!positive(refund.operatingBenefit)
      || !positive(cashRefund) || cashRefund < refund.operatingBenefit || refund.operatingBenefit > recent[0].recurringPretax))) {
      return unavailable(['nonrecurring_interim_earnings_adjustment_unreconciled'])
    }
    recent[0] = { ...recent[0], netIncome: recent[0].netIncome - taxBenefit,
      recurringPretax: recent[0].recurringPretax - (refund?.operatingBenefit ?? 0) }
  }
  const latest = periods[0]
  const trailing = recent ? Object.fromEntries(['pretax', 'recurringPretax', 'netIncome'].map(key => [key, latest[key] + recent[0][key] - recent[1][key]])) : latest
  const annualEarnings = periods.map(afterTaxNormalized)
  const trailingEarnings = afterTaxNormalized(trailing)
  const leaseRequired = review.financeLeases === 'PRINCIPAL_AND_LEASE_ASSETS_RECONCILED'
  const leaseCashBasis = leaseRequired ? financeLeaseCashBasis(packet, basis, annual, current) : null
  if (leaseRequired && !leaseCashBasis) return unavailable(['aligned_finance_lease_principal_and_additions_required'], true)
  const annualCash = basis.history.map((period, i) => period.equityCashFlowProxy - (leaseCashBasis?.yearReserves[i] ?? 0))
  const trailingCash = basis.trailing.equityCashFlowProxy - (leaseCashBasis?.trailingReserve ?? 0) - cashRefund
  const cashProxy = Math.min(median(annualCash), trailingCash)
  if (![...annualEarnings, trailingEarnings, cashProxy].every(positive)) return unavailable(['positive_normalized_earnings_and_cash_conversion_required'])
  const reference = Math.min(median(annualEarnings), trailingEarnings, cashProxy) / basis.dilutedShares.value
  const value = ({ earningsFactor, earningsMultiple }) => rounded(reference * earningsFactor * earningsMultiple)
  const scenarioInputs = SCENARIOS.map(name => assumptions.scenarios?.[name])
  if (!scenarioInputs.every(s => s && positive(s.earningsFactor) && s.earningsFactor <= 1.25 && positive(s.earningsMultiple) && s.earningsMultiple <= 40)) {
    return unavailable(['invalid_normalized_earnings_assumptions'])
  }
  const estimates = scenarioInputs.map(value)
  if (!estimates.every((estimate, i) => positive(estimate) && (i === 0 || estimate > estimates[i - 1]))) return unavailable(['invalid_or_unordered_valuation_scenarios'])
  const scenarios = Object.fromEntries(SCENARIOS.map((name, index) => [name, { assumptions: scenarioInputs[index], intrinsicValuePerShare: estimates[index] }]))
  const baseInputs = assumptions.scenarios.base
  const stressAssumptions = { earningsFactor: baseInputs.earningsFactor * 0.6, earningsMultiple: baseInputs.earningsMultiple * 0.6 }
  const sensitivity = [['earningsFactor', 'Normalized earnings factor', 0.1], ['earningsMultiple', 'Equity earnings multiple', 3]].map(([key, label, step]) => ({
    key, label, cells: [-1, 0, 1].map(direction => {
      const input = rounded(baseInputs[key] + direction * step)
      return { input, valuePerShare: input > 0 ? value({ ...baseInputs, [key]: input }) : null }
    }),
  }))
  const expiry = Math.min(...times.map(t => t + SOURCE_TTL_MS), Date.parse(packet.freshness.freshThrough),
    Date.parse(annual.reportDate) + 460 * DAY_MS, Date.parse(current.reportDate) + 180 * DAY_MS)
  if (!Number.isFinite(expiry) || expiry <= at) return unavailable(['valuation_evidence_expired'])
  return { ...base, status: 'AVAILABLE', method: REVIEWED_EARNINGS_METHOD, modelClass: assumptions.modelClass, assumptionStatus: assumptions.status,
    contextSourceUrl: current.sourceUrl, limitations: assumptions.limitations, scenarios, sensitivity,
    stress: { assumptions: stressAssumptions, valuePerShare: value(stressAssumptions) }, evidenceExpiresAt: new Date(expiry).toISOString(),
    intrinsicValueRange: { low: estimates[0], base: estimates[1], high: estimates[2], unit: 'USD/share' },
    basis: { ...basis, normalizedEarnings: periods.map((period, i) => ({ ...period, value: annualEarnings[i] })),
      trailingNormalizedEarnings: trailingEarnings, cashProxy, leaseCashBasis, distribution, interimRefund: refund ?? null, referenceEarningsPerShare: reference },
    boundaries: { ...base.boundaries, researchOnly: true, decisionEligible: false },
    eligibility: { classification: 'ELIGIBLE_FOR_MODEL_REVIEW', issues: [] }, issues: [] }
}

function cyclicalProjection(basis, assumptions, horizon) {
  const { operatingCashMargin,capitalExpenditureMargin,compensationMargin }=assumptions
  if (![operatingCashMargin,capitalExpenditureMargin,compensationMargin].every(value=>Number.isFinite(value)&&value>=0&&value<=1)) return null
  const targetCashFlowMargin=operatingCashMargin-capitalExpenditureMargin-compensationMargin
  const projection=project(basis,{...assumptions,targetCashFlowMargin},horizon)
  if (!projection) return null
  const forecast=projection.forecast.map(row=>{
    const ratio=key=>basis.start[key]+(assumptions[key]-basis.start[key])*row.year/horizon
    return {...row,operatingCashFlow:row.revenue*ratio('operatingCashMargin'),capitalExpenditure:row.revenue*ratio('capitalExpenditureMargin'),shareBasedCompensation:row.revenue*ratio('compensationMargin')}
  })
  return {...projection,forecast,formula:'PV of normalized operating cash flow less cash capital expenditures and economic share compensation, plus terminal common-equity cash-flow value, divided by conservative filed share count'}
}

export function buildCyclicalOperatingValuation({packet,assumptions,base,now=packet?.generatedAt}) {
  const unavailable=(issues,specialized=false)=>({...base,issues,boundaries:{...base.boundaries,researchOnly:true,decisionEligible:false},eligibility:{classification:specialized?'SPECIALIZED_METHODOLOGY_REQUIRED':'INSUFFICIENT_EVIDENCE',issues}})
  const annual=packet?.filings?.latest10K,current=currentFiling(packet??{}),review=assumptions.disclosureReview
  const at=Date.parse(now),times=Object.values(packet?.sourceRetrievalTimes??{}).map(Date.parse)
  if (packet?.valuationResearchOnly!==true || packet.screeningOnly===true || !packet.identity?.valid || !['AVAILABLE','DEGRADED'].includes(packet.status)
    || packet.symbol!==assumptions.symbol || packet.issuer?.cik!==assumptions.cik || packet.issuer?.mic!==assumptions.mic || packet.valuationIndustryCode!==assumptions.sic || assumptions.sic!=='3674'
    || packet.metrics?.capitalExpenditure?.comparisonBasis!=='PPE_CASH_PURCHASES' || packet.freshness?.status!=='FRESH' || times.length!==2 || !times.every(t=>Number.isFinite(t)&&t<=at&&at-t<SOURCE_TTL_MS)) return unavailable(['fresh_identity_bound_semiconductor_evidence_required'])
  if (!reviewedFiling(review?.annual,annual,at)||!reviewedFiling(review?.current,current,at)||review.capitalClaims!=='COMMON_EQUITY_RECONCILED'||review.financeLeases!=='CURRENT_FINANCE_LEASE_CLAIMS_REVIEWED_HISTORICAL_PRINCIPAL_RECONCILED'
    || review.commitments!=='OPERATING_AND_REINVESTMENT_COMMITMENTS_REVIEWED'||review.debt!=='STEADY_DEBT_AND_INTEREST_CONTEXT_REVIEWED'||review.cashAdjustmentPolicy!=='REVIEWED_CASH_FLOW_ADJUSTMENTS'
    || !Array.isArray(review.findings)||!review.findings.length) return unavailable(['current_annual_and_interim_capital_structure_and_commitments_review_required'])
  const basis=cyclicalBasis(packet,review,annual,current)
  if (basis.issue) return unavailable([basis.issue],basis.specialized)
  const expiry=Math.min(...times.map(t=>t+SOURCE_TTL_MS),Date.parse(packet.freshness.freshThrough),Date.parse(annual.reportDate)+460*DAY_MS,Date.parse(current.reportDate)+180*DAY_MS)
  if (!Number.isFinite(expiry)||expiry<=at) return unavailable(['valuation_evidence_expired'])
  const historical=[...basis.annualRatios,basis.currentRatios]
  const approved=SCENARIOS.every(name=>{const s=assumptions.scenarios?.[name];return s && s.operatingCashMargin<=Math.max(...historical.map(r=>r.operatingCashMargin)) && s.capitalExpenditureMargin>=Math.min(...historical.map(r=>r.capitalExpenditureMargin)) && s.compensationMargin>=Math.min(...historical.map(r=>r.compensationMargin))})
  if (!approved) return unavailable(['scenario_margins_exceed_reviewed_historical_support'])
  const scenarios=Object.fromEntries(SCENARIOS.map(name=>[name,{assumptions:assumptions.scenarios[name],projection:cyclicalProjection(basis,assumptions.scenarios[name],assumptions.horizonYears)}]))
  const estimates=SCENARIOS.map(name=>scenarios[name].projection?.valuePerShare)
  if (!estimates.every((value,i)=>positive(value)&&(i===0||value>estimates[i-1]))) return unavailable(['invalid_or_unordered_valuation_scenarios'])
  const b=assumptions.scenarios.base
  const stressAssumptions={...b,explicitGrowthRate:b.explicitGrowthRate-.03,operatingCashMargin:b.operatingCashMargin-.03,capitalExpenditureMargin:b.capitalExpenditureMargin+.02,discountRate:b.discountRate+.02,terminalGrowthRate:b.terminalGrowthRate-.01}
  const stress={assumptions:stressAssumptions,valuePerShare:cyclicalProjection(basis,stressAssumptions,assumptions.horizonYears)?.valuePerShare??null}
  const factors=[['explicitGrowthRate','Revenue growth',.02],['operatingCashMargin','Operating cash margin',.02],['capitalExpenditureMargin','Reinvestment margin',.02],['discountRate','Equity discount rate',.01],['terminalGrowthRate','Terminal growth',.005]]
  const sensitivity=factors.map(([key,label,step])=>({key,label,cells:[-1,0,1].map(direction=>{const input=rounded(b[key]+direction*step);return {input,valuePerShare:cyclicalProjection(basis,{...b,[key]:input},assumptions.horizonYears)?.valuePerShare??null}})}))
  const intrinsicValueRange={low:estimates[0],base:estimates[1],high:estimates[2],unit:'USD/share'}
  return {...base,status:'AVAILABLE',modelClass:assumptions.modelClass,method:CYCLICAL_METHOD,assumptionStatus:assumptions.status,contextSourceUrl:review.current.sourceUrl,limitations:assumptions.limitations,
    basis,scenarios,intrinsicValueRange,sensitivity,stress,evidenceExpiresAt:new Date(expiry).toISOString(),boundaries:{...base.boundaries,researchOnly:true,decisionEligible:false},issues:[],eligibility:{classification:'ELIGIBLE_FOR_MODEL_REVIEW',issues:[]}}
}
