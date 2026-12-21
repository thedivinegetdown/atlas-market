import { getFundamentalResearchIdentity } from '../research/fundamentalIssuerRegistry.js'
import { getInvestmentResearchSuitability, hasQualifiedCompanyValuation } from '../research/investmentResearchSuitability.js'
import { getCurrentCompanyDecisionQuoteDeadline } from '../intelligence/longTermDecisionIntelligence.js'

const DAY = 86_400_000
const METRICS = Object.freeze({ operatingMargin: 'Operating margin', netMargin: 'Net margin', freeCashFlowMargin: 'Free cash flow margin' })

function matchesFiling(value, filing, start, unit) {
  return filing?.accessionNumber && filing.sourceUrl && value?.unit === unit && Number.isFinite(value.value)
    && (value.start ?? null) === start && value.end === filing.reportDate
    && value.accessionNumber === filing.accessionNumber && value.sourceUrl === filing.sourceUrl
}

function isAnnualObservation(value) {
  const periodDays = (Date.parse(value?.end) - Date.parse(value?.start)) / DAY + 1
  return value?.taxonomy === 'us-gaap' && periodDays >= 350 && periodDays <= 380
}

function readAnnualPeriod(packet, generatedAt) {
  const filing = packet?.filings?.latest10K
  const revenue = packet?.metrics?.revenue?.periods?.annual
  if (!(Date.parse(filing?.filed) <= Date.parse(generatedAt)) || !isAnnualObservation(revenue)
    || !matchesFiling(revenue, filing, revenue.start, 'USD')) return null
  return { filing, revenue }
}

function readOperatingMargins(packet, { filing, revenue }) {
  return Object.fromEntries(Object.keys(METRICS).map((key) => {
    const metric = packet.ratios?.[key]
    return [key, matchesFiling(metric, filing, revenue.start, 'percent') ? metric : null]
  }))
}

export function readLongTermQualityMetrics(packet, generatedAt) {
  const annual = readAnnualPeriod(packet, generatedAt)
  if (!annual) return null
  const { filing, revenue } = annual
  const growth = packet.growth?.revenue
  const { latest, prior } = growth?.derivation?.inputs ?? {}
  const growthAligned = growth?.unit === 'percent' && growth.latestEnd === revenue.end && growth.priorEnd === prior?.end
    && matchesFiling(latest, filing, revenue.start, 'USD') && latest.value === revenue.value
    && isAnnualObservation(prior) && prior.unit === 'USD' && prior.sourceUrl && prior.accessionNumber
    && Date.parse(prior.filed) <= Date.parse(generatedAt) && Date.parse(revenue.start) - Date.parse(prior.end) === DAY
    && Number.isFinite(prior.value) && prior.value > 0
  const quarter = packet.filings?.latest10Q
  const balanceFiling = Date.parse(quarter?.reportDate) > Date.parse(filing.reportDate) ? quarter : filing
  const leverage = packet.ratios?.debtToEquity
  const balanceAligned = Date.parse(balanceFiling.filed) <= Date.parse(generatedAt)
    && matchesFiling(leverage, balanceFiling, null, 'ratio')
    && matchesFiling(leverage.derivation?.inputs?.numerator, balanceFiling, null, 'USD')
    && matchesFiling(leverage.derivation?.inputs?.denominator, balanceFiling, null, 'USD')
  return { ...readOperatingMargins(packet, annual), revenueGrowth: growthAligned ? growth : null, debtToEquity: balanceAligned ? leverage : null }
}

function companyEvidence(candidate, generatedAt) {
  const { symbol, fundamentalEvidence: packet, filingDocumentEvidence: document, valuation, priceEvidence, decision } = candidate ?? {}
  const issuer = getFundamentalResearchIdentity(symbol)
  const suitability = getInvestmentResearchSuitability(symbol)
  if (!issuer || !suitability.financialComparisonBasis || packet?.symbol !== symbol || packet.issuer?.cik !== issuer.cik
    || packet.identity?.valid !== true || packet.status !== 'AVAILABLE' || packet.freshness?.status !== 'FRESH') return null
  const annual = readAnnualPeriod(packet, generatedAt)
  if (!annual) return null
  const { filing } = annual
  const margins = readOperatingMargins(packet, annual)
  const metrics = Object.fromEntries(Object.entries(METRICS).map(([key, label]) => {
    const metric = margins[key]
    return [key, metric ? { value: metric.value, unit: 'percent', label, sourceUrl: metric.sourceUrl } : null]
  }))
  const quoteDeadline = getCurrentCompanyDecisionQuoteDeadline(symbol, decision, priceEvidence, generatedAt)
  const base = valuation?.intrinsicValueRange?.base
  const margin = quoteDeadline != null && hasQualifiedCompanyValuation(suitability, valuation) && Number.isFinite(base) && base > 0
    ? { value: (1 - priceEvidence.price / base) * 100, model: valuation.assumptionProfileVersion,
      expiresAt: new Date(quoteDeadline).toISOString(), price: { value: priceEvidence.price, source: priceEvidence.provenance.provider, asOf: priceEvidence.provenance.asOf },
      baseValue: base } : null
  const sections = document?.issuer?.cik === issuer.cik && document.issuer.symbol === symbol
    && document.filing?.accessionNumber === filing.accessionNumber ? document.sections ?? [] : []
  const disclosures = sections.filter((row) => ['business', 'riskFactors'].includes(row.key)
    && typeof row.text === 'string' && row.evidence?.sourceUrl === filing.sourceUrl && row.evidence?.accessionNumber === filing.accessionNumber)
    .map(({ key, title, text }) => ({ key, title, excerpt: text.length > 260 ? text.slice(0, 260) + '…' : text, sourceUrl: filing.sourceUrl }))
  return { symbol, company: issuer.issuer, basis: suitability.financialComparisonBasis, periodEnd: filing.reportDate,
    filed: filing.filed, sourceUrl: filing.sourceUrl, metrics, marginOfSafety: margin, disclosures }
}

export function compareLongTermCompanies(candidates, generatedAt) {
  const evidence = candidates.map((candidate) => companyEvidence(candidate, generatedAt)).filter(Boolean)
  if (evidence.length < 2 || new Set(evidence.map(({ symbol }) => symbol)).size !== evidence.length) return null
  const periods = evidence.map(({ periodEnd }) => Date.parse(periodEnd))
  if (evidence.some(({ basis }) => basis !== evidence[0].basis)
    || Math.max(...periods) - Math.min(...periods) > 120 * DAY) return null
  const metrics = Object.keys(METRICS).filter((key) => evidence.every((company) => company.metrics[key] != null))
  if (!metrics.length) return null
  return { basis: evidence[0].basis, metrics, companies: evidence }
}
