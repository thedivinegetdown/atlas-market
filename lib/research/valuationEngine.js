import { buildOperatingBusinessValuation, buildCyclicalOperatingValuation, buildReviewedEarningsValuation, REVIEWED_EARNINGS_METHOD } from './operatingBusinessValuation.js'
import { validatePrice } from '../intelligence/longTermCompanyQuoteEvidence.js'

export const VALUATION_VERSION = 'deterministic-equity-valuation-v1'

const SCENARIO_ORDER = Object.freeze(['bear', 'base', 'bull'])
const finitePositive = (value) => Number.isFinite(value) && value > 0
const round = (value, digits = 6) => Number(Number(value).toFixed(digits))

function median(values) {
  const ordered = values.filter(Number.isFinite).sort((left, right) => left - right)
  if (!ordered.length) return null
  const middle = Math.floor(ordered.length / 2)
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2
}

function validScenario(input, horizonYears) {
  return input && Number.isInteger(horizonYears) && horizonYears >= 1 && horizonYears <= 10
    && Number.isFinite(input.explicitGrowthRate) && input.explicitGrowthRate >= -0.5 && input.explicitGrowthRate <= 0.5
    && Number.isFinite(input.terminalGrowthRate) && input.terminalGrowthRate >= -0.05 && input.terminalGrowthRate <= 0.06
    && finitePositive(input.discountRate) && input.discountRate <= 0.3
    && input.discountRate - input.terminalGrowthRate >= 0.01 - Number.EPSILON
    && Number.isFinite(input.annualDilutionRate) && input.annualDilutionRate >= -0.1 && input.annualDilutionRate <= 0.2
    && finitePositive(input.earningsMultiple) && input.earningsMultiple <= 100
    && finitePositive(input.freeCashFlowMultiple) && input.freeCashFlowMultiple <= 100
}

function discountedCashFlowPerShare({ freeCashFlowPerShare, horizonYears, assumptions }) {
  const effectivePerShareGrowth = assumptions.explicitGrowthRate - assumptions.annualDilutionRate
  const forecast = []
  let cashFlow = freeCashFlowPerShare
  let presentValueExplicit = 0
  for (let year = 1; year <= horizonYears; year += 1) {
    cashFlow *= 1 + effectivePerShareGrowth
    const presentValue = cashFlow / ((1 + assumptions.discountRate) ** year)
    forecast.push(Object.freeze({ year, freeCashFlowPerShare: round(cashFlow), presentValue: round(presentValue) }))
    presentValueExplicit += presentValue
  }
  const terminalCashFlow = cashFlow * (1 + assumptions.terminalGrowthRate)
  const terminalValue = terminalCashFlow / (assumptions.discountRate - assumptions.terminalGrowthRate)
  const presentValueTerminal = terminalValue / ((1 + assumptions.discountRate) ** horizonYears)
  return Object.freeze({
    valuePerShare: round(presentValueExplicit + presentValueTerminal),
    effectivePerShareGrowth: round(effectivePerShareGrowth),
    forecast: Object.freeze(forecast),
    terminalValue: round(terminalValue),
    presentValueExplicit: round(presentValueExplicit),
    presentValueTerminal: round(presentValueTerminal),
    terminalContributionPercent: round(presentValueTerminal / (presentValueExplicit + presentValueTerminal) * 100),
    formula: 'sum(FCF/share_t / (1+r)^t) + terminalValue / (1+r)^n; terminalValue = FCF/share_n*(1+g)/(r-g)',
  })
}

export function priceAssessment(priceEvidence, intrinsicValue, { symbol, now } = {}) {
  if (!finitePositive(intrinsicValue) || !validatePrice(symbol, priceEvidence, now)) {
    return Object.freeze({ available: false, reason: 'verified_current_price_required', price: null, source: null, observedAt: null,
      impliedUpsidePercent: null, marginOfSafetyPercent: null })
  }
  const { price, provenance: { asOf: observedAt, provider: source } } = priceEvidence
  return Object.freeze({ available: true, price, source, observedAt,
    impliedUpsidePercent: round(((intrinsicValue / price) - 1) * 100),
    marginOfSafetyPercent: round(((intrinsicValue - price) / intrinsicValue) * 100) })
}

function equityDcfDiagnostics({ freeCashFlowPerShare, horizonYears, assumptions, currentPrice }) {
  const stress = { ...assumptions, explicitGrowthRate: assumptions.explicitGrowthRate - 0.03,
    discountRate: assumptions.discountRate + 0.02, terminalGrowthRate: assumptions.terminalGrowthRate - 0.01 }
  const stressedValue = validScenario(stress, horizonYears) ? discountedCashFlowPerShare({ freeCashFlowPerShare, horizonYears, assumptions: stress }).valuePerShare : null
  let impliedGrowth = null
  if (currentPrice?.available) {
    const at = explicitGrowthRate => discountedCashFlowPerShare({ freeCashFlowPerShare, horizonYears, assumptions: { ...assumptions, explicitGrowthRate } }).valuePerShare
    let low = -0.5, high = 0.5
    if (currentPrice.price >= at(low) && currentPrice.price <= at(high)) {
      for (let iteration = 0; iteration < 48; iteration++) {
        const midpoint = (low + high) / 2
        if (at(midpoint) < currentPrice.price) low = midpoint
        else high = midpoint
      }
      impliedGrowth = (low + high) / 2
    }
  }
  return Object.freeze({ stress: Object.freeze({ assumptions: stress, valuePerShare: stressedValue }),
    reverseDcf: Object.freeze({ impliedAnnualFcfGrowthPercent: impliedGrowth == null ? null : round(impliedGrowth * 100),
      status: !currentPrice?.available ? 'CURRENT_QUOTE_REQUIRED' : impliedGrowth == null ? 'OUTSIDE_MODELED_GROWTH_RANGE' : 'MODELED_IMPLIED_GROWTH',
      assumptions: Object.freeze({ horizonYears, discountRate: assumptions.discountRate, terminalGrowthRate: assumptions.terminalGrowthRate, annualDilutionRate: assumptions.annualDilutionRate }),
      growthBoundsPercent: [-50, 50] }),
    reportedFcfYieldPercent: currentPrice?.available ? round(freeCashFlowPerShare / currentPrice.price * 100) : null,
    boundary: 'These are conditional model checks. Reverse DCF solves the explicit cash-flow growth assumption at the verified price while holding other base assumptions fixed.' })
}

function sensitivityAnalysis({ freeCashFlowPerShare, horizonYears, baseAssumptions }) {
  const growthRates = [-0.02, 0, 0.02].map((offset) => round(baseAssumptions.explicitGrowthRate + offset))
  const discountRates = [-0.01, 0, 0.01].map((offset) => round(baseAssumptions.discountRate + offset))
  const cells = discountRates.flatMap((discountRate) => growthRates.map((explicitGrowthRate) => {
    const assumptions = { ...baseAssumptions, discountRate, explicitGrowthRate }
    if (!validScenario(assumptions, horizonYears)) return Object.freeze({ discountRate, explicitGrowthRate, valuePerShare: null })
    return Object.freeze({ discountRate, explicitGrowthRate,
      valuePerShare: discountedCashFlowPerShare({ freeCashFlowPerShare, horizonYears, assumptions }).valuePerShare })
  }))
  return Object.freeze({
    method: 'equityFreeCashFlowDcf',
    growthRates: Object.freeze(growthRates),
    discountRates: Object.freeze(discountRates),
    cells: Object.freeze(cells),
    boundary: 'One-variable grid around the base analyst scenario; not a probability distribution.',
  })
}

function annualFactForPeriod(metric, unit, period) {
  const { start, end, accessionNumber, sourceUrl } = period
  return metric?.history?.annual?.find((point) => point.start === start
    && point.end === end && point.accessionNumber === accessionNumber && point.filed === period.filed
    && point.unit === unit && point.sourceUrl === sourceUrl && point.form === period.form
    && Number.isFinite(point.value))
}

function operatingCashConversionForPeriod(packet, period) {
  const operatingCashFlow = annualFactForPeriod(packet.metrics?.operatingCashFlow, 'USD', period)
  const netIncome = annualFactForPeriod(packet.metrics?.netIncome, 'USD', period)
  if (!operatingCashFlow || !netIncome || netIncome.value <= 0) return null
  const conversion = operatingCashFlow.value / netIncome.value * 100
  if (!Number.isFinite(conversion)) return null
  return Object.freeze({ end: period.end, sourceUrl: period.sourceUrl, percent: round(conversion), operatingCashFlow, netIncome })
}

function leaseCashFlowForPeriod(packet, period) {
  const { start, end, accessionNumber, sourceUrl } = period
  const operatingCashFlow = annualFactForPeriod(packet.metrics?.operatingCashFlow, 'USD', period)
  const cashCapex = annualFactForPeriod(packet.metrics?.capitalExpenditure, 'USD', period)
  const principalPayments = annualFactForPeriod(packet.financeLeases?.metrics?.principalPayments, 'USD', period)
  const newRightOfUseAssets = annualFactForPeriod(packet.financeLeases?.metrics?.newRightOfUseAssets, 'USD', period)
  const dilutedShares = annualFactForPeriod(packet.metrics?.weightedAverageDilutedShares, 'shares', period)
  if (!operatingCashFlow || !cashCapex || !principalPayments || !newRightOfUseAssets || !dilutedShares
    || cashCapex.value < 0 || principalPayments.value < 0 || newRightOfUseAssets.value < 0 || dilutedShares.value <= 0) return null
  const cashAfterCapexUsd = operatingCashFlow.value - cashCapex.value
  const cashAfterPrincipalUsd = cashAfterCapexUsd - principalPayments.value
  const leaseInvestmentProxyUsd = cashAfterCapexUsd - newRightOfUseAssets.value
  return Object.freeze({ start, end, accessionNumber, sourceUrl, unit: 'USD', cashAfterCapexUsd, cashAfterPrincipalUsd, leaseInvestmentProxyUsd,
    leaseInvestmentProxyPerShare: leaseInvestmentProxyUsd / dilutedShares.value,
    inputs: Object.freeze({ operatingCashFlow, cashCapex, principalPayments, newRightOfUseAssets, dilutedShares }) })
}

function buildHistoricalEarningsValuation({ packet, assumptions, priceEvidence, now, base }) {
  const filing = packet.filings?.latest10K
  const [current, prior] = packet.metrics?.dilutedEps?.history?.annual ?? []
  const researchOnly = assumptions.researchOnly === true
  const annualFilingAge = (Date.parse(packet.generatedAt ?? packet.retrievedAt) - Date.parse(filing?.filed)) / 86_400_000
  const annualFilingCurrent = !researchOnly || (annualFilingAge >= 0 && annualFilingAge <= assumptions.maximumAnnualFilingAgeDays)
  const haveAnnualEps = [current, prior].every((point) => point?.unit === 'USD/shares' && typeof point.value === 'number'
    && finitePositive(point.value) && point.sourceUrl && ['10-K', '10-K/A'].includes(point.form))
  const multiples = SCENARIO_ORDER.map((name) => assumptions.scenarios?.[name]?.earningsMultiple)
  const aligned = filing?.accessionNumber && filing.reportDate && current?.accessionNumber === filing.accessionNumber
    && current?.end === filing.reportDate && Date.parse(current?.start) - Date.parse(prior?.end) === 86_400_000
    && [current, prior].every((point) => {
      const days = (Date.parse(point?.end) - Date.parse(point?.start)) / 86_400_000
      return days >= 350 && days <= 380 && Date.parse(point.filed) <= Date.parse(packet.retrievedAt)
    })
  const fromComparativeFiling = !researchOnly || [current, prior].every((point) => point?.accessionNumber === filing?.accessionNumber
    && point?.sourceUrl === filing?.sourceUrl && point?.filed === filing?.filed && point?.form === filing?.form)
  if (!haveAnnualEps || !aligned || !fromComparativeFiling || !annualFilingCurrent || packet.issuer?.cik !== assumptions.cik || packet.freshness?.status !== 'FRESH'
    || !multiples.every((multiple, index) => finitePositive(multiple) && (index === 0 || multiple > multiples[index - 1]))) {
    return Object.freeze({ ...base, issues: Object.freeze(['fresh_aligned_annual_diluted_eps_history_required']) })
  }
  const referenceEps = Math.min(current.value, prior.value)
  const leasePeriods = researchOnly ? [] : [current, prior].map((period) => leaseCashFlowForPeriod(packet, period))
  const leaseMultiples = SCENARIO_ORDER.map((name) => assumptions.scenarios[name].leaseAdjustedCashFlowMultiple)
  const leaseEvidenceComplete = leasePeriods.length === 2 && leasePeriods.every(Boolean) && !packet.financeLeases?.issues?.length
  const leaseEvidenceSuitable = leaseEvidenceComplete && leasePeriods.every((period) => period.cashAfterPrincipalUsd > 0
    && Number.isFinite(period.leaseInvestmentProxyPerShare) && period.leaseInvestmentProxyPerShare > 0)
    && leaseMultiples.every((multiple, index) => finitePositive(multiple) && (index === 0 || multiple > leaseMultiples[index - 1]))
  const referenceCashProxy = leaseEvidenceSuitable ? Math.min(...leasePeriods.map((period) => period.leaseInvestmentProxyPerShare)) : null
  const decisionEligible = leaseEvidenceSuitable && packet.status === 'AVAILABLE'
  const scenarios = Object.fromEntries(SCENARIO_ORDER.map((name, index) => {
    const earningsMultiple = multiples[index]
    const earningsValue = round(referenceEps * earningsMultiple)
    const leaseValue = leaseEvidenceSuitable ? round(referenceCashProxy * leaseMultiples[index]) : null
    const value = leaseEvidenceSuitable ? Math.min(earningsValue, leaseValue) : earningsValue
    return [name, Object.freeze({ assumptions: assumptions.scenarios[name], intrinsicValuePerShare: value,
      methods: Object.freeze({ earningsMultiple: Object.freeze({ valuePerShare: earningsValue, formula: 'min(latest annual GAAP diluted EPS, prior annual GAAP diluted EPS) × scenario multiple',
        inputs: Object.freeze({ referenceEps, earningsMultiple }) }),
      ...(leaseEvidenceSuitable ? { leaseCashFlowMultiple: Object.freeze({ valuePerShare: leaseValue,
        formula: 'min(annual lease investment proxy per diluted share) × scenario cash-flow multiple',
      inputs: Object.freeze({ referenceCashProxy, multiple: leaseMultiples[index] }) }) } : {}) }),
      priceAssessment: priceAssessment(researchOnly || !decisionEligible ? null : priceEvidence, value, { symbol: packet.symbol, now }) })]
  }))
  const method = leaseEvidenceSuitable ? 'EARNINGS_AND_LEASE_ADJUSTED_CASH_FLOW' : assumptions.method
  const operatingCashConversion = researchOnly ? Object.freeze([current, prior].map((period) => operatingCashConversionForPeriod(packet, period)).filter(Boolean)) : null
  return Object.freeze({ ...base, status: 'AVAILABLE', modelClass: assumptions.modelClass, method,
    assumptionStatus: assumptions.status, contextSourceUrl: assumptions.contextSourceUrl, limitations: assumptions.limitations,
    scenarios: Object.freeze(scenarios), basis: Object.freeze({ referenceEps, currentEps: current, priorEps: prior,
      leasePeriods: Object.freeze(leasePeriods.filter(Boolean)), referenceCashProxy, ...(researchOnly ? { operatingCashConversion } : {}) }),
    intrinsicValueRange: Object.freeze({ low: scenarios.bear.intrinsicValuePerShare, base: scenarios.base.intrinsicValuePerShare,
      high: scenarios.bull.intrinsicValuePerShare, unit: 'USD/share' }),
    suitability: Object.freeze({ model: method, decisionEligible, enterpriseValueModel: false }),
    issues: Object.freeze(decisionEligible ? [] : [researchOnly ? 'historical_scenario_research_only' : leaseEvidenceSuitable
      ? 'complete_fundamental_packet_required_for_decisions' : 'aligned_positive_lease_cash_flow_evidence_required_for_decisions']),
    boundaries: Object.freeze({ ...base.boundaries, decisionEligible, ...(researchOnly ? { researchOnly } : {}) }) })
}

export function buildValuationAnalysis({ packet, assumptions, priceEvidence = null, now = packet?.generatedAt ?? packet?.retrievedAt } = {}) {
  const symbol = String(packet?.symbol ?? assumptions?.symbol ?? '').toUpperCase()
  const base = {
    version: VALUATION_VERSION,
    symbol,
    evidencePacketVersion: packet?.version ?? null,
    assumptionProfileVersion: assumptions?.version ?? null,
    evidenceAsOf: packet?.retrievedAt ?? null,
    evidenceExpiresAt: packet?.freshness?.freshThrough ?? null,
    status: 'INSUFFICIENT_EVIDENCE',
    scenarios: {},
    intrinsicValueRange: null,
    boundaries: Object.freeze({ deterministic: true, assumptionsAreFacts: false, recommendationAuthority: false,
      governedTradingAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER', humanReviewRequired: true }),
  }
  if (packet?.screeningOnly === true) return Object.freeze({ ...base, issues: Object.freeze(['screening_evidence_not_valuation_eligible']) })
  if (assumptions?.method === 'CYCLICAL_EQUITY_CASH_FLOW_DCF') return buildCyclicalOperatingValuation({ packet, assumptions, base, now })
  if (assumptions?.method === REVIEWED_EARNINGS_METHOD && packet) return buildReviewedEarningsValuation({ packet, assumptions, base, now })
  if (assumptions?.method === 'OPERATING_CASH_MARGIN_DCF') return buildOperatingBusinessValuation({ packet, assumptions, base, now })
  if (packet?.valuationResearchOnly === true) return Object.freeze({ ...base, issues: Object.freeze(['valuation_research_packet_not_legacy_model_eligible']) })
  if (assumptions?.method === 'HISTORICAL_EARNINGS_MULTIPLE' && packet?.identity?.valid === true
    && ['AVAILABLE', 'DEGRADED'].includes(packet.status) && packet.symbol === assumptions.symbol) {
    return buildHistoricalEarningsValuation({ packet, assumptions, priceEvidence: Date.parse(base.evidenceExpiresAt)>=Date.parse(now) ? priceEvidence : null, now, base })
  }
  if (!packet || packet.status !== 'AVAILABLE' || !packet.identity?.valid || packet.freshness?.status !== 'FRESH' || packet.symbol !== assumptions?.symbol) {
    return Object.freeze({ ...base, issues: Object.freeze(['available_identity_bound_fundamental_packet_required']) })
  }
  const freeCashFlow = packet.metrics?.freeCashFlow?.periods?.annual
  const dilutedEps = packet.metrics?.dilutedEps?.periods?.annual
  const shares = packet.metrics?.sharesOutstanding?.periods?.instant
  if (!finitePositive(freeCashFlow?.value) || freeCashFlow.unit !== 'USD' || !finitePositive(dilutedEps?.value)
    || dilutedEps.unit !== 'USD/shares' || !finitePositive(shares?.value) || shares.unit !== 'shares') {
    return Object.freeze({ ...base, issues: Object.freeze(['positive_fcf_eps_and_share_count_required']) })
  }
  const latestAnnual = packet.filings?.latest10K
  const issuerPath = `https://www.sec.gov/Archives/edgar/data/${Number(packet.issuer?.cik)}/`
  const boundSource = point => typeof point?.sourceUrl === 'string' && point.sourceUrl.startsWith(issuerPath)
    && typeof point.accessionNumber === 'string' && /^\d{10}-\d{2}-\d{6}$/.test(point.accessionNumber)
    && point.sourceUrl.startsWith(`${issuerPath}${point.accessionNumber.replaceAll('-', '')}/`) && !point.sourceUrl.includes('..')
    && Date.parse(point.filed) >= Date.parse(point.end) && Date.parse(point.filed) <= Date.parse(packet.retrievedAt)
  const duration = (Date.parse(freeCashFlow.end)-Date.parse(freeCashFlow.start))/86_400_000
  if (!latestAnnual?.accessionNumber || !latestAnnual.reportDate || !freeCashFlow.start
    || freeCashFlow.accessionNumber !== latestAnnual.accessionNumber || dilutedEps.accessionNumber !== latestAnnual.accessionNumber
    || freeCashFlow.end !== latestAnnual.reportDate || dilutedEps.end !== latestAnnual.reportDate
    || freeCashFlow.start !== dilutedEps.start || !(duration >= 350 && duration <= 380)
    || ![freeCashFlow,dilutedEps,shares].every(boundSource)
    || ![freeCashFlow,dilutedEps].every(point => point.sourceUrl===latestAnnual.sourceUrl && point.filed===latestAnnual.filed && point.form===latestAnnual.form)
    || !shares.end || shares.end < latestAnnual.reportDate || shares.start != null) {
    return Object.freeze({ ...base, issues: Object.freeze(['aligned_latest_annual_fcf_eps_and_current_shares_required']) })
  }
  const operatingCash = packet.metrics.operatingCashFlow?.periods?.annual
  const capitalSpending = packet.metrics.capitalExpenditure?.periods?.annual
  const alignedCash = [operatingCash,capitalSpending].every(point=>boundSource(point) && point.unit==='USD' && Number.isFinite(point.value)
    && point.start===freeCashFlow.start && point.end===freeCashFlow.end && point.accessionNumber===freeCashFlow.accessionNumber && point.sourceUrl===freeCashFlow.sourceUrl)
  if (!alignedCash || capitalSpending.value<0 || operatingCash.value-capitalSpending.value!==freeCashFlow.value) {
    return Object.freeze({ ...base, issues: Object.freeze(['valuation_fcf_inputs_inconsistent']) })
  }
  if (!SCENARIO_ORDER.every((name) => validScenario(assumptions.scenarios?.[name], assumptions.horizonYears))) {
    return Object.freeze({ ...base, issues: Object.freeze(['valuation_assumptions_invalid']) })
  }

  const freeCashFlowPerShare = freeCashFlow.value / shares.value
  const currentQuote = Date.parse(base.evidenceExpiresAt)>=Date.parse(now) && Date.parse(base.evidenceAsOf)<=Date.parse(now) ? priceEvidence : null
  const scenarios = {}
  for (const name of SCENARIO_ORDER) {
    const scenarioAssumptions = assumptions.scenarios[name]
    const dcf = discountedCashFlowPerShare({ freeCashFlowPerShare, horizonYears: assumptions.horizonYears, assumptions: scenarioAssumptions })
    const earningsValue = dilutedEps.value * scenarioAssumptions.earningsMultiple
    const fcfMultipleValue = freeCashFlowPerShare * scenarioAssumptions.freeCashFlowMultiple
    if (![dcf.valuePerShare, earningsValue, fcfMultipleValue].every(finitePositive)) return Object.freeze({ ...base, issues: Object.freeze(['valuation_calculation_invalid']) })
    const intrinsicValue = median([dcf.valuePerShare, earningsValue, fcfMultipleValue])
    scenarios[name] = Object.freeze({
      assumptions: Object.freeze({ ...scenarioAssumptions, horizonYears: assumptions.horizonYears }),
      methods: Object.freeze({
        equityFreeCashFlowDcf: dcf,
        earningsMultiple: Object.freeze({ valuePerShare: round(earningsValue), formula: 'dilutedEPS * earningsMultiple', inputs: { dilutedEps: dilutedEps.value, multiple: scenarioAssumptions.earningsMultiple } }),
        freeCashFlowMultiple: Object.freeze({ valuePerShare: round(fcfMultipleValue), formula: 'freeCashFlowPerShare * freeCashFlowMultiple', inputs: { freeCashFlowPerShare: round(freeCashFlowPerShare), multiple: scenarioAssumptions.freeCashFlowMultiple } }),
      }),
      intrinsicValuePerShare: round(intrinsicValue),
      synthesis: 'Median of three disclosed equity-value methods; not a verified market fact.',
      priceAssessment: priceAssessment(currentQuote, intrinsicValue, { symbol, now }),
    })
  }
  if (!(scenarios.bear.intrinsicValuePerShare < scenarios.base.intrinsicValuePerShare && scenarios.base.intrinsicValuePerShare < scenarios.bull.intrinsicValuePerShare)) {
    return Object.freeze({ ...base, issues: Object.freeze(['invalid_or_unordered_valuation_scenarios']) })
  }
  return Object.freeze({
    ...base,
    status: 'AVAILABLE',
    modelClass: assumptions.modelClass,
    assumptionStatus: assumptions.status,
    basis: Object.freeze({ freeCashFlow, dilutedEps, sharesOutstanding: shares, freeCashFlowPerShare: round(freeCashFlowPerShare) }),
    suitability: Object.freeze({
      model: 'EQUITY_FREE_CASH_FLOW_APPROXIMATION',
      enterpriseValueModel: false,
      cashAdjustmentApplied: false,
      debtAdjustmentApplied: false,
      rationale: 'Operating cash flow minus capital expenditure includes financing effects; values are treated as equity cash flow and debt is not subtracted again.',
    }),
    scenarios: Object.freeze(scenarios),
    intrinsicValueRange: Object.freeze({ low: scenarios.bear.intrinsicValuePerShare, base: scenarios.base.intrinsicValuePerShare, high: scenarios.bull.intrinsicValuePerShare, unit: 'USD/share' }),
    sensitivity: sensitivityAnalysis({ freeCashFlowPerShare, horizonYears: assumptions.horizonYears, baseAssumptions: assumptions.scenarios.base }),
    diagnostics: equityDcfDiagnostics({ freeCashFlowPerShare, horizonYears: assumptions.horizonYears, assumptions: assumptions.scenarios.base, currentPrice: scenarios.base.priceAssessment }),
    issues: Object.freeze([]),
  })
}

