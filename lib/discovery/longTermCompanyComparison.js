import { getFundamentalResearchIdentity } from '../research/fundamentalIssuerRegistry.js'
import { getInvestmentResearchSuitability, hasQualifiedCompanyValuation } from '../research/investmentResearchSuitability.js'
import { validatePrice } from '../intelligence/longTermDecisionIntelligence.js'
import { getLongTermQuoteDeadline } from '../intelligence/longTermQuoteDeadline.js'

const DAY = 86_400_000
const METRICS = Object.freeze({ operatingMargin: 'Operating margin', netMargin: 'Net margin', freeCashFlowMargin: 'Free cash flow margin' })

function companyEvidence(candidate, generatedAt) {
  const { symbol, fundamentalEvidence: packet, filingDocumentEvidence: document, valuation, priceEvidence, decision } = candidate ?? {}
  const issuer = getFundamentalResearchIdentity(symbol)
  const suitability = getInvestmentResearchSuitability(symbol)
  const filing = packet?.filings?.latest10K
  if (!issuer || !suitability.financialComparisonBasis || packet?.symbol !== symbol || packet.issuer?.cik !== issuer.cik
    || packet.identity?.valid !== true || packet.status !== 'AVAILABLE' || packet.freshness?.status !== 'FRESH'
    || !filing?.sourceUrl || !filing.accessionNumber || !(Date.parse(filing.filed) <= Date.parse(generatedAt))) return null
  const revenue = packet.metrics?.revenue?.periods?.annual
  const periodDays = (Date.parse(revenue?.end) - Date.parse(revenue?.start)) / DAY + 1
  if (revenue?.end !== filing.reportDate || revenue?.unit !== 'USD' || revenue?.taxonomy !== 'us-gaap'
    || revenue.accessionNumber !== filing.accessionNumber || !(periodDays >= 350 && periodDays <= 380)) return null
  const metrics = Object.fromEntries(Object.entries(METRICS).map(([key, label]) => {
    const value = packet.ratios?.[key]
    return [key, value?.unit === 'percent' && value.start === revenue.start && value.end === revenue.end
      && value.accessionNumber === filing.accessionNumber && Number.isFinite(value.value)
      ? { value: value.value, unit: 'percent', label, sourceUrl: value.sourceUrl ?? filing.sourceUrl } : null]
  }))
  const current = getLongTermQuoteDeadline(decision) >= Date.parse(generatedAt) && validatePrice(symbol, priceEvidence, generatedAt)
  const base = valuation?.intrinsicValueRange?.base
  const margin = current && hasQualifiedCompanyValuation(suitability, valuation) && Number.isFinite(base) && base > 0
    ? { value: (1 - priceEvidence.price / base) * 100, model: valuation.assumptionProfileVersion,
      expiresAt: new Date(getLongTermQuoteDeadline(decision)).toISOString() } : null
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
