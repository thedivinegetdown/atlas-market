import { getFundamentalResearchIdentity } from '../research/fundamentalIssuerRegistry.js'
import { getInvestmentResearchSuitability, hasQualifiedCompanyValuation } from '../research/investmentResearchSuitability.js'
import { getCurrentCompanyDecisionQuoteDeadline } from '../intelligence/longTermDecisionIntelligence.js'
import { annualGrowth, derivedRatio } from '../research/fundamentalEvidencePacket.js'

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

const ANNUAL_FACT_UNITS = Object.freeze({ revenue: 'USD', operatingIncome: 'USD', netIncome: 'USD', dilutedEps: 'USD/shares',
  operatingCashFlow: 'USD', capitalExpenditure: 'USD', freeCashFlow: 'USD', weightedAverageDilutedShares: 'shares',
  shareRepurchases: 'USD', stockBasedCompensation: 'USD', newFinanceLeaseAssets: 'USD', financeLeasePrincipal: 'USD' })
const GROWTH_FACTS = ['revenue', 'netIncome', 'dilutedEps', 'operatingCashFlow', 'freeCashFlow', 'weightedAverageDilutedShares']

function boundSource(fact, cik, now) {
  const accession = fact?.accessionNumber
  return typeof accession === 'string' && /^\d{10}-\d{2}-\d{6}$/.test(accession)
    && typeof fact.sourceUrl === 'string' && fact.sourceUrl.startsWith(`https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replaceAll('-', '')}/`)
    && !fact.sourceUrl.includes('..') && Date.parse(fact.end) <= Date.parse(fact.filed) && Date.parse(fact.filed) <= now
}

function compactFact(fact) {
  if (!fact) return null
  const { value, unit, taxonomy, concept, start, end, accessionNumber, sourceUrl, form, filed, amended, restated } = fact
  return { value, unit, taxonomy, concept, start, end, accessionNumber, sourceUrl, form, filed, amended: amended === true, restated: restated === true }
}

function alignedAnnual(metric, anchor, unit, cik, now) {
  const points = [metric?.periods?.annual, ...(metric?.history?.annual ?? [])].filter(point => point?.unit === unit
    && Number.isFinite(point.value) && point.start === anchor.start && point.end === anchor.end && point.accessionNumber === anchor.accessionNumber
    && point.sourceUrl === anchor.sourceUrl && point.filed === anchor.filed && point.form === anchor.form && boundSource(point, cik, now))
  if (!points.length || new Set(points.map(point => `${point.taxonomy}:${point.concept}:${point.value}`)).size !== 1) return null
  return points[0]
}

function ratioForPeriod(key, numerator, denominator, unit, formula) {
  if (!(denominator?.value > 0)) return null
  const ratio = derivedRatio({ key, label: key, numerator, denominator, unit, formula, issues: [] })
  return ratio ? { ...compactFact(ratio), formula: ratio.derivation.formula } : null
}

// Project the existing normalized observations, rather than selecting SEC facts
// again. Each historical row must share one filing and exact duration; revised
// comparative facts retain the accession and publication date actually used.
export function readComparativeFinancialEvidence(packet, identity, generatedAt) {
  const now = Date.parse(generatedAt)
  const filing = packet?.filings?.latest20F ?? packet?.filings?.latest10K
  const currentRevenue = packet?.metrics?.revenue?.periods?.annual
  if (!identity || packet?.identity?.valid !== true || packet.symbol !== identity.tickers[0] || packet.issuer?.cik !== identity.cik
    || !['AVAILABLE', 'DEGRADED'].includes(packet.status) || packet.freshness?.status !== 'FRESH'
    || !isAnnualObservation(currentRevenue) || !matchesFiling(currentRevenue, filing, currentRevenue.start, 'USD')
    || currentRevenue.filed !== filing.filed || currentRevenue.form !== filing.form
    || !boundSource(currentRevenue, identity.cik, now) || !(currentRevenue.value > 0)) return null
  const sources = { ...packet.metrics, stockBasedCompensation: packet.comparisonSupplement?.stockBasedCompensation,
    newFinanceLeaseAssets: packet.financeLeases?.metrics?.newRightOfUseAssets, financeLeasePrincipal: packet.financeLeases?.metrics?.principalPayments }
  const anchors = [currentRevenue, ...(packet.metrics.revenue.history?.annual ?? []).filter(point => point.end < currentRevenue.end)]
    .filter(point => isAnnualObservation(point) && point.unit === 'USD' && point.value > 0 && point.concept === currentRevenue.concept && boundSource(point, identity.cik, now))
  const years = []
  for (const anchor of anchors) {
    if (years.length >= 3 || years.some(row => row.end === anchor.end)) continue
    const facts = Object.fromEntries(Object.entries(ANNUAL_FACT_UNITS).map(([key, unit]) => [key, alignedAnnual(sources[key], anchor, unit, identity.cik, now)]))
    if (!facts.operatingCashFlow || !facts.capitalExpenditure || facts.capitalExpenditure.value < 0
      || facts.freeCashFlow?.value !== facts.operatingCashFlow.value - facts.capitalExpenditure.value) facts.freeCashFlow = null
    if (facts.capitalExpenditure?.value < 0) facts.capitalExpenditure = null
    if (facts.stockBasedCompensation?.value < 0) facts.stockBasedCompensation = null
    const ratios = { operatingMargin: ratioForPeriod('operatingMargin', facts.operatingIncome, facts.revenue, 'percent', 'operating income / revenue × 100'),
      netMargin: ratioForPeriod('netMargin', facts.netIncome, facts.revenue, 'percent', 'net income / revenue × 100'),
      freeCashFlowMargin: ratioForPeriod('freeCashFlowMargin', facts.freeCashFlow, facts.revenue, 'percent', 'free cash flow / revenue × 100'),
      operatingCashConversion: ratioForPeriod('operatingCashConversion', facts.operatingCashFlow, facts.netIncome, 'ratio', 'operating cash flow / net income'),
      cashExpenditureIntensity: ratioForPeriod('cashExpenditureIntensity', facts.capitalExpenditure, facts.revenue, 'percent', 'cash expenditure / revenue × 100'),
      stockCompensationIntensity: ratioForPeriod('stockCompensationIntensity', facts.stockBasedCompensation, facts.revenue, 'percent', 'share-based compensation / revenue × 100') }
    years.push({ start: anchor.start, end: anchor.end, filed: anchor.filed, form: anchor.form, accessionNumber: anchor.accessionNumber,
      sourceUrl: anchor.sourceUrl, facts: Object.fromEntries(Object.entries(facts).map(([key, fact]) => [key, compactFact(fact)])), ratios, growth: {} })
  }
  for (let index = 0; index < years.length; index++) {
    const latest = years[index]
    const prior = years[index + 1]
    latest.growth = Object.fromEntries(GROWTH_FACTS.map(key => {
      const current = latest.facts[key]
      const earlier = prior?.facts[key]
      const growth = current && earlier ? annualGrowth({ key, periods: { annual: current }, history: { annual: [current, earlier] } }, [], true) : null
      return [key, growth ? { value: growth.value, unit: growth.unit, formula: growth.derivation.formula,
        latest: compactFact(current), prior: compactFact(earlier) } : null]
    }))
  }
  const balanceFiling = Date.parse(packet.filings?.latest10Q?.reportDate) > Date.parse(filing.reportDate) ? packet.filings.latest10Q : filing
  const balanceFact = observation => matchesFiling(observation, balanceFiling, null, 'USD') && boundSource(observation, identity.cik, now) ? compactFact(observation) : null
  const balance = Object.fromEntries(Object.entries({ cash: packet.metrics.cashAndCashEquivalents?.periods?.instant,
    debt: packet.metrics.debt?.periods?.instant, equity: packet.metrics.shareholdersEquity?.periods?.instant,
    assets: packet.metrics.assets?.periods?.instant, liabilities: packet.metrics.liabilities?.periods?.instant,
    financeLeaseLiability: packet.metrics.debt?.disclosures?.financeLeaseLiability,
    operatingLeaseLiability: packet.metrics.debt?.disclosures?.operatingLeaseLiability }).map(([key, value]) => [key, balanceFact(value)]))
  // The annual row is the common provenance for its aligned facts and ratios.
  // Store it once so a complete 110-security browser discovery can retain its
  // evidence without repeatedly serializing the same filing and period fields.
  const fiscalYears = years.map(({ facts, ratios, growth, ...period }) => ({ ...period,
    facts: Object.fromEntries(Object.entries(facts).map(([key, fact]) => [key, fact ? {
      value: fact.value, unit: fact.unit, taxonomy: fact.taxonomy, concept: fact.concept,
      ...(fact.amended ? { amended: true } : {}), ...(fact.restated ? { restated: true } : {}),
    } : null])),
    ratios: Object.fromEntries(Object.entries(ratios).map(([key, ratio]) => [key, ratio ? { value: ratio.value, unit: ratio.unit, formula: ratio.formula } : null])),
    growth: Object.fromEntries(Object.entries(growth).map(([key, change]) => [key, change ? {
      value: change.value, unit: change.unit, formula: change.formula, priorEnd: change.prior.end,
    } : null])),
  }))
  return { version: 'comparative-financial-evidence-v1', cik: identity.cik, retrievedAt: packet.retrievedAt, sourceRetrievalTimes: packet.sourceRetrievalTimes,
    fiscalYears, balance, cashExpenditureBasis: packet.metrics.capitalExpenditure?.comparisonBasis ?? 'PPE_CASH_PURCHASES',
    roic: null, roicReason: 'Aligned NOPAT and beginning/ending invested capital with complete financing commitments are not established by this packet.' }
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
      expiresAt: new Date(quoteDeadline).toISOString(), price: { value: priceEvidence.price, source: priceEvidence.provenance.provider, asOf: priceEvidence.provenance.asOf,
        ...(priceEvidence.researchQuote === true ? { sourceTimestampVerified: true } : {}) },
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
