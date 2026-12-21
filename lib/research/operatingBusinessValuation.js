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
  const obligations = Object.fromEntries(['purchaseCommitments', 'otherCommitments', 'shortTermLeaseCommitments', 'dividendPayable'].map(key => [key, instant(key)]))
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
