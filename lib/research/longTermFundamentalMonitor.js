import { evaluateReviewedThesisExit } from './investmentThesisExitRule.js'
import { getLongTermEntryLimitUsd, LONG_TERM_ACTION_POLICY } from '../intelligence/longTermActionPolicy.js'
import { toLongTermCompanyPriceEvidence, validateAccountContext, validatePortfolioMark,
  validatePrice } from '../intelligence/longTermDecisionIntelligence.js'
import { buildLongTermPortfolioPricing, requiredPortfolioHoldings } from '../intelligence/longTermPortfolioPricing.js'

const MANUAL_MONITOR_BOUNDARIES = Object.freeze({ manualCheck: true, continuousMonitoring: false,
  humanReviewRequired: true, governedTradingAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' })

function readCompanyPrice({ symbol, quote, generatedAt }) {
  const evidence = toLongTermCompanyPriceEvidence(quote)
  if (!validatePrice(symbol, evidence, generatedAt)) return null
  return { value: evidence.price, source: evidence.provenance.provider, asOf: evidence.provenance.asOf, dataStatus: evidence.provenance.dataStatus }
}

function unavailableCompanyPrice(base, quote) {
  return { ...base, limitations: ['A current USD quote from the verified listing is required.'], ...(quote === undefined ? { quoteRequired: true } : {}) }
}

export function buildVtiAllocationMonitor(decision) {
  const allocation = decision.fundAllocation
  const price = decision.price
  const base = { symbol: decision.symbol, asOf: decision.generatedAt, allocation: null, price: null, event: null,
    limitations: decision.missingEvidence.map(({ reason }) => reason), boundaries: MANUAL_MONITOR_BOUNDARIES }
  if (base.limitations.length || !price || !Number.isFinite(allocation?.currentPercent) || !Number.isFinite(allocation?.targetPercent)) {
    return { ...base, status: 'EVIDENCE_UNAVAILABLE' }
  }
  const currentPercent = Number(allocation.currentPercent.toFixed(2))
  const targetPercent = allocation.targetPercent
  const direction = currentPercent === targetPercent ? null : currentPercent > targetPercent ? 'above' : 'below'
  const status = direction ? `${direction.toUpperCase()}_TARGET` : 'WITHIN_TARGET'
  const event = direction ? { kind: `VTI_ALLOCATION_${status}`, severity: 'caution',
    reasons: [`Direct VTI allocation is ${currentPercent.toFixed(2)}%, ${direction} the reviewed ${targetPercent.toFixed(2)}% target.`] } : null
  return { ...base, status, allocation: { currentPercent, targetPercent }, price, event,
    portfolioPricing: decision.portfolioPricing ?? null }
}

export function buildCompanyConcentrationMonitor({ symbol, snapshot, quote, portfolioMarks, generatedAt }) {
  const cash = snapshot?.cashUsd
  const holdings = snapshot?.holdings
  const base = { symbol, asOf: generatedAt, checkType: 'concentration', status: 'EVIDENCE_UNAVAILABLE', allocation: null, price: null,
    event: null, limitations: [], boundaries: MANUAL_MONITOR_BOUNDARIES }
  if (!validateAccountContext(snapshot, generatedAt) || !Number.isFinite(cash) || cash < 0) {
    return { ...base, limitations: ['Save a current Roth IRA snapshot with reported cash.'] }
  }
  const holding = holdings.find((position) => position?.symbol === symbol)
  const required = requiredPortfolioHoldings(symbol, holdings)
  if (!holding || !required) {
    return { ...base, limitations: ['This check requires reported cash and holdings within the supported AAPL, MSFT and VTI portfolio.'] }
  }
  const price = readCompanyPrice({ symbol, quote, generatedAt })
  if (!price) return unavailableCompanyPrice(base, quote)
  const portfolioPricing = buildLongTermPortfolioPricing({ symbol, generatedAt, targetAsOf: price.asOf, holdings,
    marks: portfolioMarks, validateMark: validatePortfolioMark })
  if (required.length && !portfolioPricing) {
    return { ...base, limitations: ['An aligned current quote is required for each other holding.'],
      ...(portfolioMarks === undefined ? { portfolioQuoteRequired: true, price } : {}) }
  }
  const positionValue = holding.quantity * price.value
  const portfolioValue = positionValue + cash + (portfolioPricing?.marketValueUsd ?? 0)
  if (!Number.isFinite(portfolioValue) || portfolioValue <= 0) return { ...base, limitations: ['Current portfolio value is unavailable.'] }
  const currentPercent = Number((positionValue / portfolioValue * 100).toFixed(2))
  const limitPercent = LONG_TERM_ACTION_POLICY.maximumSingleIssuerAllocationPercent
  const aboveLimit = currentPercent > limitPercent
  const event = aboveLimit ? { kind: 'COMPANY_CONCENTRATION_ABOVE_LIMIT', severity: 'caution',
    reasons: [`Direct ${symbol} allocation is ${currentPercent.toFixed(2)}%, above the ${limitPercent.toFixed(2)}% single-issuer limit.`] } : null
  const companion = portfolioPricing?.positions.length === 1 && portfolioPricing.mark?.symbol === 'VTI' ? portfolioPricing : null
  return { ...base, status: aboveLimit ? 'ABOVE_LIMIT' : 'WITHIN_LIMIT', allocation: { currentPercent, limitPercent }, event, price, portfolioPricing, companion }
}

export function buildCompanyValuationMonitor({ symbol, snapshot, issuer, packet, valuation, quote, generatedAt }) {
  const base = { symbol, asOf: generatedAt, checkType: 'valuation', status: 'EVIDENCE_UNAVAILABLE', valuationReview: null, price: null,
    event: null, limitations: [], boundaries: MANUAL_MONITOR_BOUNDARIES }
  if (!validateAccountContext(snapshot, generatedAt)
    || !snapshot.holdings.some((holding) => holding?.symbol === symbol && Number.isFinite(holding.quantity) && holding.quantity > 0)) {
    return { ...base, limitations: ['Save a current Roth IRA snapshot containing this holding.'] }
  }
  if (packet === undefined) return { ...base, fundamentalsRequired: true }
  const filing = packet?.filings?.latest10K
  const baseUsd = valuation?.intrinsicValueRange?.base
  if (packet?.symbol !== symbol || packet?.issuer?.cik !== issuer.cik || packet?.identity?.valid !== true
    || packet.status !== 'AVAILABLE' || packet.freshness?.status !== 'FRESH'
    || !filing?.accessionNumber || !filing.sourceUrl || !(Date.parse(filing.filed) <= Date.parse(generatedAt))
    || valuation?.symbol !== symbol || valuation.status !== 'AVAILABLE' || valuation.boundaries?.decisionEligible === false
    || !valuation.assumptionProfileVersion || !Number.isFinite(baseUsd) || baseUsd <= 0) {
    return { ...base, limitations: ['A qualified valuation from current, identity-bound annual fundamentals is required.'] }
  }
  const price = readCompanyPrice({ symbol, quote, generatedAt })
  if (!price) return unavailableCompanyPrice(base, quote)
  const entryLimitUsd = getLongTermEntryLimitUsd(baseUsd)
  const inRange = entryLimitUsd > 0 && price.value <= entryLimitUsd
  const valuationReview = { baseUsd, entryLimitUsd, minimumMarginOfSafetyPercent: LONG_TERM_ACTION_POLICY.buyMinimumMarginOfSafetyPercent,
    assumptionProfileVersion: valuation.assumptionProfileVersion, sourceUrl: filing.sourceUrl }
  const event = inRange ? { kind: 'COMPANY_VALUATION_IN_REVIEW_RANGE', severity: 'caution', accessionNumber: filing.accessionNumber,
    reasons: [`${symbol} is at or below the modeled review limit of $${entryLimitUsd.toFixed(2)} per share.`] } : null
  return { ...base, status: inRange ? 'IN_REVIEW_RANGE' : 'ABOVE_REVIEW_RANGE', valuationReview, event, price }
}

const POLICY_VERSION = 'long-term-fundamental-monitor-v3'
const SHARE_COUNT_REVIEW_THRESHOLD = 5
const METRICS = Object.freeze([
  { key: 'revenue', label: 'Revenue', minimumDeclinePercent: 15 },
  { key: 'operatingIncome', label: 'Operating income', minimumDeclinePercent: 20 },
  { key: 'netIncome', label: 'Net income', minimumDeclinePercent: 25 },
  { key: 'freeCashFlow', label: 'Free cash flow', minimumDeclinePercent: 25 },
])

export function buildFundamentalEvidenceGap(packet, issuer) {
  if (packet?.symbol !== issuer?.symbol || !issuer?.cik || packet?.issuer?.cik !== issuer.cik) return null
  const problems = packet.issues ?? []
  const stale = packet.identity?.valid === true && ['AGING', 'STALE'].includes(packet.freshness?.status)
  const unavailable = ['UNAVAILABLE', 'DEGRADED'].includes(packet.status) &&
    (packet.identity?.valid !== true || problems.includes('latest_10k_missing'))
  if (!stale && !unavailable) return null
  const filingAgeDays = stale && Number.isInteger(packet.freshness.ageDays) ? packet.freshness.ageDays : null
  return { kind: 'SEC_FUNDAMENTAL_EVIDENCE_GAP', source: 'SEC EDGAR', status: stale ? 'STALE' : 'UNAVAILABLE',
    filingAgeDays, severity: 'caution', reasons: [stale
      ? 'The latest SEC filings fall outside the current evidence window.'
      : 'Current issuer-verified financial statements from SEC EDGAR could not be established.'] }
}

function reference(point) {
  return Object.freeze({ amount: point.value, unit: point.unit, start: point.start, periodEnd: point.end,
    accessionNumber: point.accessionNumber, filed: point.filed, form: point.form, sourceUrl: point.sourceUrl })
}

function annualPoint(point, generatedAt, unit) {
  const duration = (Date.parse(point?.end) - Date.parse(point?.start)) / 86_400_000
  return point?.unit === unit && ['10-K', '10-K/A'].includes(point.form) && Number.isFinite(point.value)
    && duration >= 350 && duration <= 380 && Number.isFinite(Date.parse(point.filed)) && Date.parse(point.filed) <= Date.parse(generatedAt)
    && Boolean(point.sourceUrl)
}

function compareAnnualMetric(packet, key, filing, generatedAt, unit) {
  const [current, previous] = packet.metrics?.[key]?.history?.annual ?? []
  if (!annualPoint(current, generatedAt, unit) || !annualPoint(previous, generatedAt, unit)
    || current.accessionNumber !== filing.accessionNumber || current.end !== filing.reportDate
    || Date.parse(current.start) - Date.parse(previous.end) !== 86_400_000 || previous.value <= 0) return null
  const changePercent = (current.value / previous.value - 1) * 100
  return Number.isFinite(changePercent) ? { key, changePercent, current: reference(current), previous: reference(previous) } : null
}

function reviewShareCount(packet, filing, generatedAt) {
  const evidence = compareAnnualMetric(packet, 'weightedAverageDilutedShares', filing, generatedAt, 'shares')
  if (!evidence || evidence.current.amount <= 0 || evidence.current.accessionNumber !== evidence.previous.accessionNumber) return null
  return Object.freeze({ ...evidence, thresholdPercent: SHARE_COUNT_REVIEW_THRESHOLD,
    reviewSuggested: evidence.current.amount * 100 >= evidence.previous.amount * (100 + SHARE_COUNT_REVIEW_THRESHOLD) })
}

export function buildLongTermFundamentalMonitor({ packet, filingEvidence, reviewedVersion, generatedAt } = {}) {
  const base = { version: POLICY_VERSION, symbol: packet?.symbol ?? null, asOf: generatedAt,
    comparisons: Object.freeze([]), shareCountReview: null, event: null, limitations: Object.freeze([]), boundaries: Object.freeze({
      manualCheck: true, continuousMonitoring: false, humanReviewRequired: true, governedTradingAuthority: false,
      automaticExecution: false, liveBrokerExecution: 'NEVER',
    }) }
  const filing = packet?.filings?.latest10K
  if (packet?.identity?.valid !== true || packet?.freshness?.status !== 'FRESH' || !filing?.accessionNumber || !filing.sourceUrl) {
    return Object.freeze({ ...base, status: 'EVIDENCE_UNAVAILABLE', limitations: Object.freeze(['A fresh identity-bound annual filing is required.']) })
  }
  const exit = evaluateReviewedThesisExit({ packet, filingEvidence, reviewedVersion, generatedAt })
  if (packet.status !== 'AVAILABLE' && !exit) {
    return Object.freeze({ ...base, status: 'EVIDENCE_DEGRADED', limitations: Object.freeze(['Financial evidence is incomplete or inconsistent.']) })
  }
  const comparisons = Object.freeze(METRICS.flatMap(({ key, label, minimumDeclinePercent }) => {
    const evidence = compareAnnualMetric(packet, key, filing, generatedAt, 'USD')
    return evidence ? [Object.freeze({ ...evidence, label, materialDecline: evidence.changePercent <= -minimumDeclinePercent,
      materialImprovement: evidence.changePercent >= minimumDeclinePercent, policyThresholdPercent: minimumDeclinePercent })] : []
  }))
  const declines = comparisons.filter((comparison) => comparison.materialDecline)
  const improvements = comparisons.filter((comparison) => comparison.materialImprovement)
  const limitations = METRICS.filter((metric) => !comparisons.some((row) => row.key === metric.key)).map((metric) => 'Comparable annual ' + metric.label + ' unavailable.')
  const shareCountReview = packet.status === 'AVAILABLE' ? reviewShareCount(packet, filing, generatedAt) : null
  const event = exit ? { kind: 'THESIS_INVALIDATION', severity: 'high', reasons: [exit.rule.condition], evidence: exit.evidence }
    : declines.length ? { kind: 'ANNUAL_FINANCIAL_DECLINE', severity: 'caution',
      reasons: declines.map(({ label, changePercent }) => label + ' changed ' + changePercent.toFixed(1) + '% year over year.'), evidence: declines }
      : shareCountReview?.reviewSuggested ? { kind: 'ANNUAL_DILUTED_SHARE_COUNT_INCREASE', severity: 'caution',
        reasons: [`Annual weighted-average diluted shares increased ${shareCountReview.changePercent.toFixed(1)}%. Review the filing for the cause and potential dilution.`],
        evidence: [shareCountReview] }
        : improvements.length ? { kind: 'ANNUAL_FINANCIAL_IMPROVEMENT', severity: 'informational',
          reasons: improvements.map(({ label, changePercent }) => label + ' increased ' + changePercent.toFixed(1) + '% year over year. Review sustainability.'), evidence: improvements } : null
  return Object.freeze({ ...base, comparisons, shareCountReview, limitations: Object.freeze(limitations),
    status: event ? 'MATERIAL_CHANGE' : limitations.length ? 'PARTIAL_COMPARISON' : 'NO_MATERIAL_CHANGE',
    event: event ? Object.freeze({ ...event, accessionNumber: filing.accessionNumber, sourceUrl: filing.sourceUrl, periodEnd: filing.reportDate }) : null,
  })
}
