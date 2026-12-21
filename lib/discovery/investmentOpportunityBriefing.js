import { broadMarketSnapshotAt, getBroadMarketIdentity } from '../research/broadMarketUniverse.js'
import { DISCOVERY_CYCLE_TARGETS } from './researchUniverse.js'
import { compareFinancialChanges, selectResearchGroupLeaders } from './investmentDiscoveryCycle.js'

const targets = new Set(DISCOVERY_CYCLE_TARGETS.map(({ symbol }) => symbol))
const supportedUniverses = ['top100', 'registered']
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

function currentCandidate(candidate, page, now, snapshot) {
  return date(candidate.expiresAt) > now && date(page.generatedAt) <= now
    && (page.universe !== 'top100' || (snapshot.status === 'DATED' && page.snapshot?.status === 'DATED' && page.snapshot.asOf === snapshot.asOf))
    && (candidate.fund ? date(candidate.asOf) <= now : candidate.freshness === 'FRESH' && date(candidate.retrievedAt) <= now)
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
    || !Number.isFinite(margin.price?.value) || margin.price.value <= 0 || !margin.price.source
    || !Number.isFinite(margin.value) || Math.abs(margin.value - (1 - margin.price.value / margin.baseValue) * 100) > 0.01) return null
  return margin
}

export function buildInvestmentOpportunityBriefing({ results = {}, changes = [], discovery, now }) {
  const snapshot = broadMarketSnapshotAt(new Date(now).toISOString())
  const unique = new Map()
  for (const universe of supportedUniverses) {
    const page = results[universe]
    if (!validPage(page, universe)) continue
    for (const candidate of page.candidates) {
      if (!targets.has(candidate?.symbol) || !researchSourceUrl(candidate.sourceUrl)) continue
      if (universe === 'top100' && getBroadMarketIdentity(candidate.symbol)?.sourceRank !== candidate.sourceRank) continue
      const current = currentCandidate(candidate, page, now, snapshot)
      const prior = unique.get(candidate.symbol)
      if (!prior || (!prior.current && current)) unique.set(candidate.symbol, { candidate, current })
    }
  }
  const screened = [...unique.values()]
  const qualified = screened.filter(({ candidate, current }) => current && candidate.stage === 'RESEARCH_QUALIFIED').map(({ candidate }) => candidate)
  const leaders = selectResearchGroupLeaders(qualified.filter(ranked))
  const recommendations = evaluatedRecommendations(discovery, now)
  const summarize = candidate => {
    const valuation = valuationEvidence(candidate)
    const filingRisks = (matchingComparison(candidate, discovery)?.disclosures ?? []).filter(disclosure => disclosure.key === 'riskFactors'
      && disclosure.sourceUrl === candidate.sourceUrl && typeof disclosure.excerpt === 'string').slice(0, 1)
    return { candidate, valuation, margin: currentMargin(candidate, valuation, discovery, now), filingRisks, changes: materialChanges(candidate, changes, now).slice(0, 2) }
  }
  return {
    screened: screened.length, total: targets.size, qualified: qualified.length,
    valuationQualified: qualified.filter(candidate => candidate.valuationStatus === 'VALUATION_QUALIFIED').length,
    needsEvidence: screened.length - qualified.length, expired: screened.filter(({ current }) => !current).length,
    peerGroupCount: leaders.length, leaders: leaders.slice(0, 3).map(summarize),
    unranked: qualified.filter(candidate => !ranked(candidate)).slice(0, 2).map(summarize),
    otherValuations: qualified.filter(candidate => !leaders.slice(0, 3).includes(candidate) && ranked(candidate) && valuationEvidence(candidate)).slice(0, 2).map(summarize),
    gaps: screened.filter(({ candidate, current }) => !current || candidate.stage !== 'RESEARCH_QUALIFIED').slice(0, 2),
    recommendations: recommendations.slice(0, 3), recommendationCount: recommendations.length,
  }
}
