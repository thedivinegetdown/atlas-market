import { FUNDAMENTAL_SUPPORT_STATES, getFundamentalIssuerRecord } from '../research/fundamentalIssuerRegistry.js'
import { getCurrentCompanyDecisionQuoteDeadline } from '../intelligence/longTermDecisionIntelligence.js'
import { getInvestmentResearchSuitability, hasQualifiedCompanyValuation } from '../research/investmentResearchSuitability.js'
import { compareLongTermCompanies } from './longTermCompanyComparison.js'

export const LONG_TERM_DISCOVERY_VERSION = 'long-term-opportunity-discovery-v1'

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function ratio(packet, key) {
  return finite(packet?.ratios?.[key]?.value)
}

function growth(packet, key) {
  return finite(packet?.growth?.[key]?.value)
}

function stage(key, passed, reason) {
  return Object.freeze({ key, status: passed ? 'PASSED' : 'BLOCKED', reason })
}

function scoreQuality(packet) {
  const components = [
    { key: 'operatingMargin', value: ratio(packet, 'operatingMargin'), points: 10, passes: (value) => value > 0 },
    { key: 'netMargin', value: ratio(packet, 'netMargin'), points: 10, passes: (value) => value > 0 },
    { key: 'freeCashFlowMargin', value: ratio(packet, 'freeCashFlowMargin'), points: 10, passes: (value) => value > 0 },
    { key: 'revenueGrowth', value: growth(packet, 'revenue'), points: 10, passes: (value) => value > 0 },
    { key: 'debtToEquity', value: ratio(packet, 'debtToEquity'), points: 10, passes: (value) => value >= 0 && value <= 2 },
  ]
  if (components.some((component) => component.value === null)) return { available: false, score: null, components }
  return { available: true, score: components.reduce((sum, component) => sum + (component.passes(component.value) ? component.points : 0), 0), components }
}

function valuationScore(valuation, priceEvidence, qualified) {
  const base = finite(valuation?.intrinsicValueRange?.base)
  const price = finite(priceEvidence?.price)
  if (!qualified || base === null || base <= 0 || price === null || price <= 0 || priceEvidence?.provenance?.dataStatus !== 'LIVE') {
    return { available: false, marginOfSafetyPercent: null, score: null }
  }
  const marginOfSafetyPercent = Math.round((((base - price) / base) * 100) * 100) / 100
  const score = marginOfSafetyPercent >= 25 ? 30 : marginOfSafetyPercent >= 10 ? 20 : marginOfSafetyPercent >= 0 ? 10 : 0
  return { available: true, marginOfSafetyPercent, score }
}

function heldCompanyReview({ symbol, decision, price, currentQuote, quoteExpiresAt, identityPassed, ownerHoldingPresent }) {
  const action = decision?.recommendation
  if (!ownerHoldingPresent || !identityPassed || decision?.symbol !== symbol || !currentQuote || price?.dataStatus !== 'LIVE'
    || price?.currency !== 'USD' || !price.mic || !price.source || !Number.isFinite(price.value) || price.value <= 0
    || decision.recommendationEligibility !== 'ELIGIBLE_FOR_HUMAN_REVIEW' || !['HOLD', 'REDUCE', 'SELL'].includes(action)) return null
  const sizing = decision.sizing
  const reductionLimit = action === 'REDUCE' ? finite(sizing?.limitPriceUsd) : null
  const plannedSale = (action === 'SELL' || reductionLimit > 0) && sizing?.status === 'OWNER_REPORTED_CONTEXT' && sizing?.side === 'SELL'
    && [sizing.proposedAmountUsd, sizing.proposedShareQuantity].every((value) => Number.isFinite(value) && value > 0)
    ? Object.freeze({ proposedShareQuantity: sizing.proposedShareQuantity, estimatedGrossProceedsUsd: sizing.proposedAmountUsd,
      minimumPriceUsd: reductionLimit, afterIssuerAllocationPercent: finite(sizing.afterIssuerAllocationPercent) }) : null
  return Object.freeze({ symbol, recommendation: action, price, quoteExpiresAt, plannedSale, reasons: decision.actionReasons ?? [],
    sizingLimitation: sizing?.status === 'WITHHELD' ? sizing.reason : null })
}

function assessCandidate(candidate, generatedAt) {
  const symbol = String(candidate?.symbol ?? '').trim().toUpperCase()
  const issuer = getFundamentalIssuerRecord(symbol)
  const identityPassed = issuer?.supportState === FUNDAMENTAL_SUPPORT_STATES.SUPPORTED
    && candidate?.fundamentalEvidence?.identity?.valid === true
    && candidate?.fundamentalEvidence?.issuer?.cik === issuer.cik && candidate?.fundamentalEvidence?.symbol === symbol
  const decision = candidate?.decision
  const suitability = getInvestmentResearchSuitability(symbol)
  const price = decision?.price
  const deadline = getCurrentCompanyDecisionQuoteDeadline(symbol, decision, candidate?.priceEvidence, generatedAt)
  const currentQuote = deadline != null
  const quoteExpiresAt = currentQuote ? new Date(deadline).toISOString() : null
  const holdingReview = heldCompanyReview({ symbol, decision, price, currentQuote, quoteExpiresAt,
    identityPassed: identityPassed && suitability.companyDecisionModel && candidate?.fundamentalEvidence?.identity?.valid === true,
    ownerHoldingPresent: candidate?.ownerHoldingPresent === true })
  if (holdingReview) return Object.freeze({ symbol, classification: 'HOLDING_REVIEW', holdingReview })
  const freshFundamentals = candidate?.fundamentalEvidence?.status === 'AVAILABLE' && candidate?.fundamentalEvidence?.freshness?.status === 'FRESH'
  const freshnessPassed = freshFundamentals && candidate?.priceEvidence?.provenance?.dataStatus === 'LIVE' && currentQuote
  const quoteBlocker = freshFundamentals ? decision?.missingEvidence?.find(({ key }) => key === 'currentPrice')?.reason : null
  const quality = scoreQuality(suitability.companyDecisionModel ? candidate?.fundamentalEvidence : null)
  const valuationQualified = hasQualifiedCompanyValuation(suitability, candidate?.valuation)
  const value = valuationScore(candidate?.valuation, candidate?.priceEvidence, valuationQualified && currentQuote)
  const liquidityPassed = candidate?.liquidityEvidence?.status === 'AVAILABLE' && candidate.liquidityEvidence?.eligible === true
  const portfolioPassed = candidate?.portfolioCompatibility?.status === 'AVAILABLE' && candidate.portfolioCompatibility?.compatible === true
  const researchPassed = candidate?.filingDocumentEvidence?.status === 'AVAILABLE' && candidate?.thesisReview?.status === 'REVIEWED'
    && candidate.thesisReview?.reviewFingerprint === candidate?.thesis?.reviewFingerprint
  const recommendation = candidate?.decision?.recommendation
  const decisionPassed = suitability.companyDecisionModel && ['BUY', 'ADD', 'HOLD', 'WAIT'].includes(recommendation)
    && candidate?.decision?.recommendationEligibility === 'ELIGIBLE_FOR_HUMAN_REVIEW'
  const stages = Object.freeze([
    stage('securityIdentity', identityPassed, identityPassed ? 'verified supported issuer' : 'supported issuer identity binding is required'),
    stage('dataFreshness', freshnessPassed, freshnessPassed ? 'fundamental and price evidence are fresh/live' : quoteBlocker ?? 'fresh fundamentals and LIVE price are required'),
    stage('financialQuality', quality.available, quality.available ? 'required aligned quality metrics are available' : 'complete aligned quality metrics are required'),
    stage('valuation', value.available, value.available ? 'current price and suitable intrinsic-value model are available'
      : suitability.companyDecisionModel ? 'suitable valuation and LIVE price are required' : suitability.evidence),
    stage('riskLiquidity', liquidityPassed, liquidityPassed ? 'supplied liquidity evidence is eligible' : 'eligible liquidity evidence is required'),
    stage('portfolioCompatibility', portfolioPassed, portfolioPassed ? 'supplied portfolio context is compatible' : 'complete compatible portfolio context is required'),
    stage('detailedResearch', researchPassed, researchPassed ? 'current filing evidence and matching thesis review are available' : 'current filing evidence and reviewed thesis are required'),
    stage('recommendationEligibility', decisionPassed, decisionPassed ? `${recommendation} is eligible for human review` : 'eligible deterministic long-term decision is required'),
  ])
  const blockers = Object.freeze(stages.filter((item) => item.status === 'BLOCKED').map((item) => Object.freeze({ stage: item.key, reason: item.reason })))
  const fullyEvidenced = blockers.length === 0
  const classification = !fullyEvidenced ? 'BLOCKED' : ['BUY', 'ADD'].includes(recommendation) ? 'QUALIFIED' : 'WATCH'
  const rankingScore = fullyEvidenced ? quality.score + value.score + (recommendation === 'BUY' ? 20 : recommendation === 'ADD' ? 15 : recommendation === 'HOLD' ? 5 : 0) : null
  const sizing = candidate?.decision?.sizing
  const proposedPlan = classification === 'QUALIFIED' && sizing?.status === 'OWNER_REPORTED_CONTEXT'
    && currentQuote
    && [sizing.proposedAmountUsd, sizing.proposedShareQuantity, sizing.limitPriceUsd].every((number) => Number.isFinite(number) && number > 0)
    ? Object.freeze({ proposedAmountUsd: sizing.proposedAmountUsd, proposedShareQuantity: sizing.proposedShareQuantity, limitPriceUsd: sizing.limitPriceUsd,
      beforeIssuerAllocationPercent: finite(sizing.beforeIssuerAllocationPercent), afterIssuerAllocationPercent: finite(sizing.afterIssuerAllocationPercent),
      quoteExpiresAt, vtiIssuerExposure: decision.vtiIssuerExposure ?? null }) : null
  const displayPrice = Number.isFinite(price?.value) && price.value > 0 && price.currency === 'USD'
    && price.dataStatus === 'LIVE' && Boolean(price.source)
    ? { value: price.value, asOf: price.asOf, source: price.source, expiresAt: quoteExpiresAt } : null
  const summary = fullyEvidenced ? Object.freeze({ price: displayPrice,
    reasons: (decision.actionReasons ?? []).slice(0, 2),
    risks: (decision.researchContext?.risks ?? []).slice(0, 2),
    filingSourceUrl: candidate.filingDocumentEvidence?.filing?.sourceUrl ?? null }) : null
  return Object.freeze({ symbol, issuer: issuer ? Object.freeze({ cik: issuer.cik, name: issuer.issuer, exchange: issuer.exchange, mic: issuer.mic }) : null,
    classification, suitability, recommendation: fullyEvidenced ? recommendation : 'INSUFFICIENT_EVIDENCE',
    rankingScore, proposedPlan, summary,
    scoreComponents: Object.freeze({ financialQuality: quality.score, valuation: value.score, decision: fullyEvidenced ? rankingScore - quality.score - value.score : null,
      marginOfSafetyPercent: value.marginOfSafetyPercent, financialMetrics: Object.freeze(quality.components) }), stages, blockers,
    boundaries: Object.freeze({ providerAcquisitionPerformed: false, missingEvidenceRankedFavorably: false, humanReviewRequired: true,
      recommendationAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' }) })
}

export function buildLongTermOpportunityDiscovery({ candidates = [], generatedAt = new Date().toISOString() } = {}) {
  const bounded = (Array.isArray(candidates) ? candidates : []).slice(0, 25)
  const assessed = Object.freeze(bounded.map((candidate) => assessCandidate(candidate, generatedAt)))
  const ordered = (classification) => Object.freeze(assessed.filter((candidate) => candidate.classification === classification)
    .sort((left, right) => right.rankingScore - left.rankingScore || left.symbol.localeCompare(right.symbol)))
  return Object.freeze({ version: LONG_TERM_DISCOVERY_VERSION, decisionDomain: 'LONG_TERM_INVESTMENT', generatedAt,
    qualified: ordered('QUALIFIED'), watch: ordered('WATCH'), blocked: Object.freeze(assessed.filter((candidate) => candidate.classification === 'BLOCKED')),
    holdingReviews: Object.freeze(assessed.flatMap(({ holdingReview }) => holdingReview ? [holdingReview] : [])),
    companyComparison: compareLongTermCompanies(bounded, generatedAt),
    evaluatedCount: assessed.length, boundaries: Object.freeze({ boundedCandidateLimit: 25, stagedScreening: true,
      providerAcquisitionPerformed: false, unrestrictedScanning: false, missingEvidenceRankedFavorably: false,
      recommendationAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' }) })
}
