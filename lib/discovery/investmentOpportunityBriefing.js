import { broadMarketSnapshotAt, getBroadMarketIdentity } from '../research/broadMarketUniverse.js'
import { DISCOVERY_CYCLE_TARGETS } from './researchUniverse.js'
import { buildInitialFinancialCriteria, compareFinancialChanges, selectResearchGroupLeaders } from './investmentDiscoveryCycle.js'
import { getInvestmentResearchSuitability } from '../research/investmentResearchSuitability.js'
import { getFundamentalResearchIdentity } from '../research/fundamentalIssuerRegistry.js'
import { getOperatingValuationAssumptions, getValuationAssumptions } from '../research/valuationAssumptions.js'
import { getLongTermCompanyProviderIdentity, toLongTermCompanyPriceEvidence, validatePrice } from '../intelligence/longTermCompanyQuoteEvidence.js'
import { LONG_TERM_QUOTE_AGE_MS } from '../intelligence/longTermPortfolioPricing.js'
import { LONG_TERM_ACTION_POLICY_DEFINITION } from '../intelligence/longTermActionPolicyDefinition.js'
import { compareResearchValuationToQuote } from '../research/operatingBusinessValuation.js'
import { buildOpportunityShortlist } from './opportunityShortlist.js'
import { FINANCIAL_REVALIDATION_SYMBOLS, FINANCIAL_REVALIDATION_UNIVERSE } from './financialRevalidationContract.js'

const targets = new Set(DISCOVERY_CYCLE_TARGETS.map(({ symbol }) => symbol))
const discoveryUniverses = ['top100', 'registered']
const supportedUniverses = [...discoveryUniverses, FINANCIAL_REVALIDATION_UNIVERSE]
const date = value => Date.parse(value)

export function researchSourceUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch { return null }
}

function validPage(page, universe) {
  const boundary = page?.boundaries
  return page?.universe === universe && Array.isArray(page.candidates)
    && boundary?.researchOnly === true && boundary.recommendationAuthority === false
    && boundary.governedTradingAuthority === false && boundary.liveBrokerExecution === 'NEVER'
}

export function researchEvidenceTimeBounds(candidate, page) {
  const generation = page?.universe === FINANCIAL_REVALIDATION_UNIVERSE ? candidate?.revalidation?.verifiedAt : page?.generatedAt
  const timestamps = [generation, candidate?.fund ? candidate.asOf : candidate?.retrievedAt, candidate?.expiresAt]
  if (timestamps.some(timestamp => typeof timestamp !== 'string' || !timestamp.trim())) return null
  const [generatedAt, sourceAt, expiresAt] = timestamps.map(date)
  if (![generatedAt, sourceAt, expiresAt].every(Number.isFinite)) return null
  const availableAt = Math.max(generatedAt, sourceAt)
  return sourceAt < expiresAt ? { availableAt, expiresAt } : null
}

export function researchCandidateFreshness(candidate, page, now, snapshot) {
  if (!Number.isFinite(now)) return 'UNAVAILABLE'
  const currentSnapshot = snapshot ?? broadMarketSnapshotAt(new Date(now).toISOString())
  const bounds = researchEvidenceTimeBounds(candidate, page)
  if (!bounds || !supportedUniverses.includes(page?.universe) || !validPage(page, page.universe)
    || (!candidate.fund && candidate.freshness !== 'FRESH')
    || (page.universe === FINANCIAL_REVALIDATION_UNIVERSE && candidate.revalidation?.modelCurrent !== true)
    || (page.universe === 'top100' && (currentSnapshot.status !== 'DATED' || page.snapshot?.status !== 'DATED' || page.snapshot.asOf !== currentSnapshot.asOf))) return 'UNAVAILABLE'
  if (bounds.expiresAt <= now) return 'EXPIRED'
  if (bounds.availableAt >= bounds.expiresAt) return 'UNAVAILABLE'
  // Future source or generation timestamps cannot qualify until the actual
  // evaluation clock reaches them, even when the provider's packet is fresh.
  return bounds.availableAt > now ? 'PENDING_TIMESTAMP_ALIGNMENT' : 'CURRENT'
}

function ranked(candidate) {
  return Number.isSafeInteger(candidate.score) && candidate.score >= 0 && candidate.score <= 4
    && /^[0-9]{2}$/.test(candidate.comparisonIndustry ?? '') && Boolean(candidate.cashExpenditureBasis)
}

function valuationEvidence(candidate) {
  const summary = candidate.valuationSummary
  const range = summary?.range
  if (candidate.valuationStatus !== 'VALUATION_QUALIFIED' || range?.unit !== 'USD/share'
    || ![range.low, range.base, range.high].every(value => Number.isFinite(value) && value > 0)
    || range.low > range.base || range.base > range.high || summary.periodEnd !== candidate.asOf
    || summary.sourceUrl !== candidate.sourceUrl || !researchSourceUrl(summary.sourceUrl)
    || !summary.assumptionProfileVersion) return null
  return summary
}

function filingIdentity(candidate) {
  const issuer = getBroadMarketIdentity(candidate?.symbol) ?? getFundamentalResearchIdentity(candidate?.symbol)
  if (!issuer?.cik || issuer.cik !== candidate.cik) return null
  const url = researchSourceUrl(candidate.sourceUrl)
  const match = url?.match(/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/(\d+)\/(\d{18})\/[^/?#]*$/)
  if (!match || Number(match[1]) !== Number(issuer.cik) || !Number.isFinite(date(candidate.asOf))) return null
  return { accession: match[2], periodEnd: candidate.asOf, sourceUrl: url }
}

export function retainedValuationEvidence(candidate, now) {
  const filing = filingIdentity(candidate)
  const valuation = candidate && valuationEvidence(candidate)
  const verifiedAt = candidate?.retrievedAt
  if (!filing || !valuation || !Number.isFinite(date(verifiedAt)) || !(date(verifiedAt) <= now)) return null
  const calculatedAt = valuation.calculatedAt
  return { ...valuation, filing, verifiedAt,
    calculatedAt: date(calculatedAt) >= date(verifiedAt) && date(calculatedAt) <= now ? calculatedAt : null,
    filingVerifiedAt: date(candidate.filingVerification?.verifiedAt) <= date(verifiedAt) ? candidate.filingVerification.verifiedAt : null }
}

function evaluatedRecommendations(discovery, now) {
  if (discovery?.decisionDomain !== 'LONG_TERM_INVESTMENT' || discovery.boundaries?.automaticExecution !== false
    || discovery.boundaries?.liveBrokerExecution !== 'NEVER' || !(date(discovery.generatedAt) <= now)) return []
  return (discovery.qualified ?? []).filter(candidate => {
    const plan = candidate.proposedPlan
    const price = candidate.summary?.price
    return candidate.classification === 'QUALIFIED' && ['BUY', 'ADD'].includes(candidate.recommendation)
      && candidate.stages?.length === 8 && candidate.stages.every(stage => stage.status === 'PASSED')
      && candidate.boundaries?.humanReviewRequired === true && candidate.boundaries?.automaticExecution === false
      && candidate.boundaries?.liveBrokerExecution === 'NEVER' && date(price?.asOf) <= now && date(price?.expiresAt) > now
      && Number.isFinite(price.value) && price.value > 0 && Boolean(price.source)
      && date(plan?.quoteExpiresAt) > now && [plan.proposedAmountUsd, plan.proposedShareQuantity, plan.limitPriceUsd].every(value => Number.isFinite(value) && value > 0)
  })
}

function materialChanges(candidate, changes, now) {
  const comparable = changes.filter(change => {
    const current = candidate.metrics?.[change.metric]
    if (change.symbol !== candidate.symbol || change.comparisonIndustry !== candidate.comparisonIndustry
      || change.cashExpenditureBasis !== candidate.cashExpenditureBasis || (change.cik ?? null) !== (candidate.cik ?? null) || !current || change.current?.end !== current.end || change.current.value !== current.value
      || change.current.sourceUrl !== current.sourceUrl || !researchSourceUrl(change.previous?.sourceUrl)) return false
    // Recheck retained history against the current contracts before presenting it.
    const previous = { ...candidate, metrics: { [change.metric]: change.previous } }
    return compareFinancialChanges(previous, candidate, now).some(entry => entry.metric === change.metric)
  }).sort((a, b) => date(b.current.end) - date(a.current.end))
  return [...new Map(comparable.map(change => [change.metric + ':' + change.current.end, change])).values()]
}

function matchingComparison(candidate, discovery) {
  const company = discovery?.companyComparison?.companies?.find(entry => entry.symbol === candidate.symbol)
  return company?.sourceUrl === candidate.sourceUrl && company.periodEnd === candidate.asOf ? company : null
}

function currentMargin(candidate, valuation, discovery, now) {
  if (!valuation || discovery?.decisionDomain !== 'LONG_TERM_INVESTMENT' || !(date(discovery.generatedAt) <= now)) return null
  const company = matchingComparison(candidate, discovery)
  const margin = company?.marginOfSafety
  if (company?.sourceUrl !== valuation.sourceUrl || company.periodEnd !== valuation.periodEnd
    || margin?.model !== valuation.assumptionProfileVersion || margin.baseValue !== valuation.range.base
    || !(date(margin.expiresAt) > now) || !(date(margin.price?.asOf) <= now)
    || (margin.price?.source === 'twelvedata' && margin.price.sourceTimestampVerified !== true)
    || !Number.isFinite(margin.price?.value) || margin.price.value <= 0 || !margin.price.source
    || !Number.isFinite(margin.value) || Math.abs(margin.value - (1 - margin.price.value / margin.baseValue) * 100) > 0.01) return null
  return margin
}

const DAY = 86_400_000
const NONCOMPARABLE_PROFILES = new Set(['FUND', 'SPECIALIZED_FINANCIAL', 'LENDER', 'INSURER', 'REAL_ESTATE', 'REGULATED_UTILITY',
  'CAPITAL_INTENSIVE', 'SPECULATIVE_GROWTH', 'DIGITAL_ASSET_LINKED', 'FOREIGN_OPERATING_COMPANY'])

function comparisonPacket(candidate, current, now) {
  const evidence = candidate.comparisonEvidence
  const identity = getBroadMarketIdentity(candidate.symbol) ?? getFundamentalResearchIdentity(candidate.symbol)
  const cik = identity?.cik
  const annual = evidence?.fiscalYears?.[0]
  if (!current || evidence?.version !== 'comparative-financial-evidence-v1' || !cik || evidence.cik !== cik
    || evidence.retrievedAt !== candidate.retrievedAt || !(date(evidence.retrievedAt) <= now)
    || annual?.end !== candidate.asOf || annual?.sourceUrl !== candidate.sourceUrl
    || !Array.isArray(evidence.fiscalYears) || evidence.fiscalYears.length > 3) return null
  const rows = evidence.fiscalYears
  if (!rows.every((row, index) => /^\d{10}-\d{2}-\d{6}$/.test(row?.accessionNumber ?? '')
    && typeof row.sourceUrl === 'string' && row.sourceUrl.startsWith(`https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${row.accessionNumber.replaceAll('-', '')}/`)
    && !row.sourceUrl.includes('..') && ['10-K', '10-K/A', '20-F', '20-F/A'].includes(row.form)
    && date(row.end) <= date(row.filed) && date(row.filed) <= now && (date(row.end) - date(row.start)) / DAY + 1 >= 350
    && (date(row.end) - date(row.start)) / DAY + 1 <= 380 && (!index || date(row.end) < date(rows[index - 1].end)))) return null
  const fiscalYears = rows.map(({ facts, ratios, growth, ...period }) => {
    const hydrate = points => Object.fromEntries(Object.entries(points ?? {}).map(([key, point]) => [key,
      Number.isFinite(point?.value) ? { ...point, ...period } : null]))
    return { ...period, facts: hydrate(facts), ratios: hydrate(ratios), growth }
  })
  for (const [index, row] of fiscalYears.entries()) {
    const prior = fiscalYears[index + 1]
    row.growth = Object.fromEntries(Object.entries(row.growth ?? {}).map(([key, change]) => {
      const latest = row.facts[key]
      const earlier = prior?.facts[key]
      const valid = latest && earlier && change?.unit === 'percent' && Number.isFinite(change.value) && change.priorEnd === prior.end
        && date(row.start) - date(prior.end) === DAY && latest.unit === earlier.unit && latest.concept === earlier.concept
        && latest.value >= 0 && earlier.value > 0 && Math.abs(change.value - (latest.value / earlier.value - 1) * 100) < 0.00001
      return [key, valid ? { value: change.value, unit: change.unit, formula: change.formula, latest, prior: earlier } : null]
    }))
  }
  return { ...evidence, fiscalYears }
}

function researchValuation(candidate, now) {
  const model = getValuationAssumptions(candidate.symbol)
  const valuation = valuationEvidence(candidate)
  if (valuation?.researchOnly === true) {
    const reviewed = getOperatingValuationAssumptions(candidate.symbol)
    return reviewed?.version === valuation.assumptionProfileVersion && reviewed.cik === candidate.cik && reviewed.method === valuation.method
      && date(valuation.evidenceExpiresAt) > now ? valuation : null
  }
  return getInvestmentResearchSuitability(candidate.symbol).companyDecisionModel && model?.version === valuation?.assumptionProfileVersion
    ? valuation : null
}

export function opportunityQuoteIdentity(candidate, valuation) {
  if (!valuation) return null
  const issuer = getBroadMarketIdentity(candidate.symbol) ?? getFundamentalResearchIdentity(candidate.symbol)
  if (!issuer || issuer.cik !== candidate.cik) return null
  if (!valuation.researchOnly) return getLongTermCompanyProviderIdentity(candidate.symbol)
  const profile = getOperatingValuationAssumptions(candidate.symbol)
  if (issuer.mic !== profile?.mic || !issuer.exchange) return null
  return profile.quoteIdentity ?? { exchange: issuer.exchange.toUpperCase(), compatibleMics: issuer.mic === 'XNAS' ? ['XNAS', 'XNGS'] : [issuer.mic] }
}

export function markFromCache(candidate, valuation, cached, now) {
  if (!valuation || !cached || cached.provenance?.mock === true || cached.provenance?.delayed === true
    || (cached.provenance?.provider === 'twelvedata' && (cached.researchQuote !== true || cached.marketOpen !== true
      || cached.priceBasis !== 'AS_TRADED_AT_OBSERVATION' || cached.provenance.sourceTimestampStatus !== 'VALID'
      || cached.provenance.sourceObservedAt !== cached.provenance.observedAt))) return null
  const price = toLongTermCompanyPriceEvidence(cached)
  const isoNow = new Date(now).toISOString()
  const observed = date(price.provenance.asOf)
  let expiry = Math.min(observed + LONG_TERM_QUOTE_AGE_MS, date(candidate.expiresAt))
  if (valuation.researchOnly === true) {
    const identity = opportunityQuoteIdentity(candidate, valuation)
    const priceBasisFrom = getOperatingValuationAssumptions(candidate.symbol)?.marketPriceBasisFrom ?? valuation.periodEnd
    if (!identity || !(observed >= Math.max(date(valuation.periodEnd), date(priceBasisFrom)))) return null
    const compared = compareResearchValuationToQuote({ valuation: { status: 'AVAILABLE', symbol: candidate.symbol,
      intrinsicValueRange: valuation.range, evidenceExpiresAt: valuation.evidenceExpiresAt }, symbol: candidate.symbol,
    compatibleMics: identity.compatibleMics, priceEvidence: price, now: isoNow, evidenceExpiresAt: candidate.expiresAt })
    if (compared.classification === 'INSUFFICIENT_EVIDENCE') return null
    expiry = date(compared.expiresAt)
  } else if (!validatePrice(candidate.symbol, price, isoNow)) return null
  return expiry > now ? { value: (1 - price.price / valuation.range.base) * 100, model: valuation.assumptionProfileVersion,
    baseValue: valuation.range.base, expiresAt: new Date(expiry).toISOString(),
    price: { value: price.price, source: price.provenance.provider, asOf: price.provenance.asOf } } : null
}

function independentMargin(candidate, valuation, cached, discovery, now) {
  if (!valuation) return null
  const fresh = markFromCache(candidate, valuation, cached, now)
  if (fresh || valuation.researchOnly === true) return fresh
  const earlier = currentMargin(candidate, valuation, discovery, now)
  return earlier && now - date(earlier.price.asOf) < LONG_TERM_QUOTE_AGE_MS ? earlier : null
}

export const DATED_RESEARCH_PRICE_MAX_AGE_MS = 7 * 86_400_000

function datedValuation(candidate, page, cached, now) {
  const quote = cached?.provenance
  const received = date(quote?.receivedAt)
  const observed = date(quote?.observedAt)
  if (candidate.stage !== 'RESEARCH_QUALIFIED' || quote?.mock !== false || quote.delayed !== false
    || quote.sourceTimestampStatus !== 'VALID' || quote.sourceObservedAt !== quote.observedAt
    || !(observed <= received && received <= now && now - observed >= LONG_TERM_QUOTE_AGE_MS && now - observed <= DATED_RESEARCH_PRICE_MAX_AGE_MS)
    || researchCandidateFreshness(candidate, page, received) !== 'CURRENT') return null
  const valuation = researchValuation(candidate, received)
  const mark = markFromCache(candidate, valuation, cached, received)
  return mark ? { valuation, mark } : null
}

function unambiguousQuote(candidate, quotes) {
  const matches = quotes.filter(quote => quote.symbol === candidate.symbol)
  return matches.length === 1 ? matches[0] : null
}

function agreesWithScreen(candidate, financial) {
  const annual = financial?.fiscalYears?.[0]
  const metrics = candidate.metrics
  const growth = annual?.growth?.revenue
  const debt = financial?.balance?.debt
  const equity = financial?.balance?.equity
  const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.00001 * Math.max(1, Math.abs(a))
  return Boolean(annual && ['operatingMargin', 'freeCashFlowMargin'].every(key => metrics?.[key]?.unit === 'percent'
    && metrics[key].start === annual.start && metrics[key].end === annual.end && metrics[key].sourceUrl === annual.sourceUrl
    && close(metrics[key].value, annual.ratios?.[key]?.value))
    && metrics.revenueGrowth?.unit === 'percent' && metrics.revenueGrowth.end === annual.end && metrics.revenueGrowth.sourceUrl === annual.sourceUrl
    && close(metrics.revenueGrowth.value, growth?.value) && metrics.debtToEquity?.unit === 'ratio' && metrics.debtToEquity.start == null
    && debt?.unit === 'USD' && equity?.unit === 'USD' && equity.value > 0 && debt.end === equity.end && debt.accessionNumber === equity.accessionNumber
    && metrics.debtToEquity.end === debt.end && metrics.debtToEquity.sourceUrl === debt.sourceUrl && close(metrics.debtToEquity.value, debt.value / equity.value))
}

function historicalChanges(candidate, evidence, now) {
  const prior = evidence?.fiscalYears?.[1]
  if (!prior) return []
  const growth = prior.growth?.revenue
  const metrics = { operatingMargin: prior.ratios?.operatingMargin, freeCashFlowMargin: prior.ratios?.freeCashFlowMargin,
    revenueGrowth: growth ? { value: growth.value, unit: growth.unit, start: prior.start, end: prior.end, sourceUrl: prior.sourceUrl } : null }
  return compareFinancialChanges({ ...candidate, metrics }, candidate, now)
}

function compounderEvidence(evidence, criteria, deteriorating) {
  const years = evidence?.fiscalYears ?? []
  return years.length === 3 && !deteriorating && criteria && Object.values(criteria).every(Boolean)
    && years.every(year => year.facts?.netIncome?.value > 0 && year.facts?.freeCashFlow?.value > 0 && year.facts?.operatingIncome?.value > 0)
    && years.slice(0, 2).every(year => year.growth?.revenue?.value > 0 && year.growth?.netIncome?.value > 0
      && year.growth?.dilutedEps?.value > 0 && Number.isFinite(year.growth?.weightedAverageDilutedShares?.value)
      && year.growth.weightedAverageDilutedShares.value <= 0)
}

function comparisonItem(item, { changes, discovery, quotes, disclosures, now }) {
  const { candidate, page, current, freshnessStatus } = item
  const registered = getInvestmentResearchSuitability(candidate.symbol)
  const specialized = NONCOMPARABLE_PROFILES.has(candidate.suitability?.profile) || NONCOMPARABLE_PROFILES.has(registered.profile)
  const operatingEvidence = ['OPERATING_COMPANY', 'CAPITAL_INTENSIVE', 'HISTORICAL_EARNINGS'].includes(candidate.suitability?.profile)
    && (!NONCOMPARABLE_PROFILES.has(registered.profile) || registered.profile === 'CAPITAL_INTENSIVE')
  const financial = comparisonPacket(candidate, current, now)
  const eligible = current && candidate.stage === 'RESEARCH_QUALIFIED' && !specialized
  const criteria = eligible ? buildInitialFinancialCriteria(candidate.metrics) : null
  const score = criteria && ranked(candidate) && agreesWithScreen(candidate, financial) && Object.values(criteria).filter(Boolean).length === candidate.score ? candidate.score : null
  const valuation = current && candidate.stage === 'RESEARCH_QUALIFIED' ? researchValuation(candidate, now) : null
  const cached = unambiguousQuote(candidate, quotes)
  const margin = independentMargin(candidate, valuation, cached, discovery, now)
  const dated = margin ? null : datedValuation(candidate, page, cached, now)
  const observedChanges = eligible ? [...materialChanges(candidate, changes, now), ...historicalChanges(candidate, financial, now)] : []
  const deterioration = [...new Map(observedChanges.filter(change => change.metric === 'debtToEquity' ? change.current.value > change.previous.value
    : change.current.value < change.previous.value && (change.metric !== 'revenueGrowth' || change.current.value <= 0)).map(change => [change.metric, change])).values()]
  const growthDeceleration = observedChanges.find(change => change.metric === 'revenueGrowth' && change.current.value > 0 && change.current.value < change.previous.value) ?? null
  const classifications = []
  if (freshnessStatus === 'PENDING_TIMESTAMP_ALIGNMENT') classifications.push('PENDING_TIMESTAMP_ALIGNMENT')
  else if (!current || candidate.stage !== 'RESEARCH_QUALIFIED' || (!specialized && (!financial || score == null))) classifications.push('INSUFFICIENT_EVIDENCE')
  if (specialized) classifications.push('SPECIALIZED_ANALYSIS_REQUIRED')
  if (eligible && score != null && compounderEvidence(financial, criteria, deterioration.length > 0)
    && !['quarterly', 'yearToDate'].some(period => candidate.cashFlowEvidence?.[period]?.freeCashFlow?.value < 0)) classifications.push('HIGH_QUALITY_COMPOUNDER')
  if (eligible && score != null && criteria?.revenueGrowth && (!criteria.operatingProfit || !criteria.positiveFreeCashFlow)) classifications.push('EMERGING_GROWTH_OPPORTUNITY')
  if (deterioration.length) classifications.push('FINANCIAL_DETERIORATION')
  if (margin?.value >= LONG_TERM_ACTION_POLICY_DEFINITION.buyMinimumMarginOfSafetyPercent) classifications.push('POTENTIAL_UNDERVALUATION')
  if (margin?.value < 0) classifications.push('VALUATION_CONCERN')
  if (!classifications.length && eligible) classifications.push('RESEARCH_QUALIFIED')
  const retained = disclosures[candidate.symbol]
  const citedDisclosures = current && retained && retained.cik === (financial?.cik ?? candidate.cik) && retained.sourceUrl === candidate.sourceUrl
    && retained.periodEnd === candidate.asOf && (!financial || retained.accessionNumber === financial.fiscalYears[0].accessionNumber)
    && date(retained.retrievedAt) <= now ? retained.sections : []
  const legacyDisclosures = current ? (matchingComparison(candidate, discovery)?.disclosures ?? []).filter(disclosure =>
    disclosure.sourceUrl === candidate.sourceUrl && ['business', 'riskFactors', 'managementDiscussion'].includes(disclosure.key)) : []
  return { candidate, current, freshnessStatus, specialized, operatingEvidence, financial, valuation, margin, datedValuation: dated, score, criteria, classifications, deterioration, growthDeceleration,
    disclosures: citedDisclosures?.length ? citedDisclosures : legacyDisclosures,
    boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } }
}

// Scores are the existing four financial criteria. Only exact SIC peers with
// the same cash-expenditure definition and nearby fiscal/balance periods may
// share a ranked group. Equal scores have equal priority, regardless of size.
export function rankComparativeResearch(items) {
  const groups = new Map()
  for (const item of items) {
    const { candidate, financial, score } = item
    const sic = candidate.comparisonSic
    if (!item.current || item.specialized || score == null || !financial || !/^\d{4}$/.test(sic ?? '')
      || sic.slice(0, 2) !== candidate.comparisonIndustry || !candidate.cashExpenditureBasis
      || financial.cashExpenditureBasis !== candidate.cashExpenditureBasis) continue
    const key = `${sic}:${candidate.cashExpenditureBasis}`
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  return [...groups.entries()].flatMap(([key, peers]) => {
    if (peers.length < 2) return []
    const annual = peers.map(item => date(item.candidate.asOf))
    const balances = peers.map(item => date(item.candidate.metrics?.debtToEquity?.end))
    if (![...annual, ...balances].every(Number.isFinite) || Math.max(...annual) - Math.min(...annual) > 120 * DAY
      || Math.max(...balances) - Math.min(...balances) > 120 * DAY) return []
    const rankedPeers = [...peers].sort((a, b) => b.score - a.score || a.candidate.symbol.localeCompare(b.candidate.symbol))
    return [{ key, peers: rankedPeers.map(item => ({ symbol: item.candidate.symbol, score: item.score, criteria: item.criteria,
      priority: 1 + rankedPeers.filter(other => other.score > item.score).length })) }]
  }).sort((a, b) => a.key.localeCompare(b.key))
}

export function selectScreenedResearch(results = {}, now) {
  const snapshot = broadMarketSnapshotAt(new Date(now).toISOString())
  const unique = new Map()
  for (const universe of discoveryUniverses) {
    const page = results[universe]
    if (!validPage(page, universe)) continue
    for (const candidate of page.candidates) {
      if (!targets.has(candidate?.symbol) || !researchSourceUrl(candidate.sourceUrl)) continue
      if (universe === 'top100' && getBroadMarketIdentity(candidate.symbol)?.sourceRank !== candidate.sourceRank) continue
      const freshnessStatus = researchCandidateFreshness(candidate, page, now, snapshot)
      const current = freshnessStatus === 'CURRENT'
      const bounds = researchEvidenceTimeBounds(candidate,page)
      const previouslyQualified = !current && candidate.stage==='RESEARCH_QUALIFIED' && Boolean(bounds && bounds.expiresAt<=now
        && (candidate.fund || candidate.freshness==='FRESH') && (universe!=='top100' || page.snapshot?.status==='DATED'))
      const prior = unique.get(candidate.symbol)
      const newerVerification = current === prior?.current && freshnessStatus === prior?.freshnessStatus
        && (date(candidate.retrievedAt) > date(prior?.candidate.retrievedAt)
          || (candidate.fund && date(candidate.asOf) > date(prior?.candidate.asOf)))
      if (!prior || newerVerification || (!prior.current && (current || (freshnessStatus === 'PENDING_TIMESTAMP_ALIGNMENT' && prior.freshnessStatus !== freshnessStatus)))) {
        unique.set(candidate.symbol, { candidate, page, current, freshnessStatus, previouslyQualified })
      }
    }
  }
  const revalidated = results[FINANCIAL_REVALIDATION_UNIVERSE]
  if (validPage(revalidated, FINANCIAL_REVALIDATION_UNIVERSE)) {
    for (const candidate of revalidated.candidates) {
      const prior = unique.get(candidate.symbol)
      const verifiedAt = date(candidate.revalidation?.verifiedAt)
      if (!FINANCIAL_REVALIDATION_SYMBOLS.includes(candidate.symbol) || !filingIdentity(candidate)
        || !(verifiedAt <= now) || (prior && date(prior.candidate.retrievedAt) > verifiedAt)) continue
      const freshnessStatus = researchCandidateFreshness(candidate, revalidated, now, snapshot)
      const current = freshnessStatus === 'CURRENT'
      const historicalCandidate = (!current && candidate.stage === 'RESEARCH_QUALIFIED' && candidate.valuationSummary
        ? candidate : prior?.candidate.stage === 'RESEARCH_QUALIFIED' ? prior.candidate : null)
      unique.set(candidate.symbol, { candidate, current, freshnessStatus, page: revalidated, historicalCandidate,
        previouslyQualified: Boolean(historicalCandidate) && (!current || candidate.valuationStatus !== 'VALUATION_QUALIFIED') })
    }
  }
  return [...unique.values()]
}

export function selectPriceableResearch(results, now) {
  return selectScreenedResearch(results, now).flatMap(({ candidate, current }) => {
    const valuation = current && candidate.stage === 'RESEARCH_QUALIFIED' ? researchValuation(candidate, now) : null
    const identity = opportunityQuoteIdentity(candidate, valuation)
    return identity ? [{ candidate, valuation, identity }] : []
  })
}

export function buildInvestmentOpportunityBriefing({ results = {}, changes = [], discovery, quotes = [], disclosures = {}, now }) {
  const screened = selectScreenedResearch(results, now)
  const comparisons = screened.map(item => comparisonItem(item, { changes, discovery, quotes, disclosures, now }))
  const qualified = screened.filter(({ candidate, current }) => current && candidate.stage === 'RESEARCH_QUALIFIED').map(({ candidate }) => candidate)
  const leaders = selectResearchGroupLeaders(qualified.filter(ranked))
  const previousResearch = screened.filter(item => item.previouslyQualified).map(({ candidate, historicalCandidate = candidate }) => ({
    candidate: historicalCandidate, valuation: retainedValuationEvidence(historicalCandidate, now),
  })).sort((left, right) => Number(Boolean(right.valuation)) - Number(Boolean(left.valuation))
    || (left.candidate.sourceRank ?? Infinity) - (right.candidate.sourceRank ?? Infinity)
    || left.candidate.symbol.localeCompare(right.candidate.symbol))
  const recommendations = evaluatedRecommendations(discovery, now)
  const comparisonBySymbol = new Map(comparisons.map(item => [item.candidate.symbol, item]))
  const summarize = candidate => {
    const { valuation, margin } = comparisonBySymbol.get(candidate.symbol) ?? {}
    const filingRisks = (matchingComparison(candidate, discovery)?.disclosures ?? []).filter(disclosure => disclosure.key === 'riskFactors'
      && disclosure.sourceUrl === candidate.sourceUrl && typeof disclosure.excerpt === 'string').slice(0, 1)
    return { candidate, valuation, margin, filingRisks, changes: materialChanges(candidate, changes, now).slice(0, 2) }
  }
  return {
    screened: screened.length, total: targets.size, qualified: qualified.length,
    valuationQualified: comparisons.filter(item => item.valuation).length,
    eligibleCount: selectPriceableResearch(results, now).length,
    needsEvidence: screened.length - qualified.length,
    pending: screened.filter(({ freshnessStatus }) => freshnessStatus === 'PENDING_TIMESTAMP_ALIGNMENT').length,
    expired: screened.filter(({ freshnessStatus }) => freshnessStatus === 'EXPIRED').length,
    unavailable: screened.filter(({ freshnessStatus }) => freshnessStatus === 'UNAVAILABLE').length,
    peerGroupCount: leaders.length, leaders: leaders.slice(0, 3).map(summarize),
    unranked: qualified.filter(candidate => !ranked(candidate)).slice(0, 2).map(summarize),
    previousResearch: previousResearch.slice(0,5), previousResearchCount: previousResearch.length,
    otherValuations: qualified.filter(candidate => !leaders.slice(0, 3).includes(candidate) && ranked(candidate) && comparisonBySymbol.get(candidate.symbol)?.valuation).slice(0, 2).map(summarize),
    gaps: screened.filter(({ candidate, current }) => !current || candidate.stage !== 'RESEARCH_QUALIFIED').slice(0, 2),
    recommendations: recommendations.slice(0, 3), recommendationCount: recommendations.length,
    shortlist: buildOpportunityShortlist(comparisons),
    comparison: { candidates: comparisons, rankedGroups: rankComparativeResearch(comparisons), boundaries: {
      researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' } },
  }
}
