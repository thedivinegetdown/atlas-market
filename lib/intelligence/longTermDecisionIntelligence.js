import { buildLongTermManualSizing, evaluateLongTermActionPolicy, isVerifiedLongTermActionPolicy, longTermManualOrderAssumptions, LONG_TERM_ACTION_POLICY } from './longTermActionPolicy.js'
import { isMarketDataStale } from '../market/marketNormalizer.js'
import { getProviderIdentity } from '../market/longTermWatchlist.js'
import { evaluateReviewedThesisExit } from '../research/investmentThesisExitRule.js'
import { getSupportedFundamentalIdentity } from '../research/fundamentalIssuerRegistry.js'
import { getInvestmentResearchSuitability, hasQualifiedCompanyValuation } from '../research/investmentResearchSuitability.js'
import { LONG_TERM_INVESTMENT_BENCHMARK } from './longTermRecommendationBenchmark.js'

export const LONG_TERM_DECISION_INTELLIGENCE_VERSION = 'long-term-decision-intelligence-v1'
export const LONG_TERM_RECOMMENDATION_STATES = Object.freeze(['BUY', 'ADD', 'HOLD', 'WAIT', 'REDUCE', 'SELL', 'INSUFFICIENT_EVIDENCE'])
const QUOTE_AGE_MS = 90_000
const FUND_POLICY_VERSION = 'vti-owner-allocation-policy-v1'

function validTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function identifiedSource(value) {
  return typeof value === 'string' && Boolean(value.trim()) && value.trim().toLowerCase() !== 'unknown'
}

export function getLongTermCompanyProviderIdentity(symbol) {
  const issuer = getSupportedFundamentalIdentity(symbol)
  return issuer ? getProviderIdentity(symbol) ?? { exchange: issuer.exchange.toUpperCase(), compatibleMics: [issuer.mic] } : null
}

export function toLongTermCompanyPriceEvidence(quote) {
  return { symbol: quote?.symbol, price: quote?.price, instrumentIdentity: quote?.instrumentIdentity,
    provenance: { provider: quote?.provenance?.provider, dataStatus: quote?.provenance?.dataStatus,
      fallbackUsed: quote?.provenance?.fallbackUsed, asOf: quote?.provenance?.observedAt } }
}

export function validatePrice(symbol, priceEvidence, now) {
  const asOf = priceEvidence?.provenance?.asOf
  const identity = getLongTermCompanyProviderIdentity(symbol)
  return priceEvidence?.symbol === symbol && Number.isFinite(priceEvidence?.price) && priceEvidence.price > 0
    && priceEvidence?.instrumentIdentity?.currency === 'USD' && Boolean(identity?.compatibleMics.includes(priceEvidence.instrumentIdentity.mic))
    && priceEvidence?.provenance?.fallbackUsed === false && priceEvidence?.provenance?.dataStatus === 'LIVE'
    && identifiedSource(priceEvidence?.provenance?.provider)
    && validTimestamp(asOf) && Date.parse(asOf) <= Date.parse(now) && !isMarketDataStale(asOf, { now, staleAfterMs: QUOTE_AGE_MS })
}

export function validateAccountContext(accountContext, generatedAt) {
  const snapshotDate = accountContext?.asOfDate
  if (!validTimestamp(generatedAt) || typeof snapshotDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(snapshotDate)) return false
  const generationDate = new Date(generatedAt).toISOString().slice(0, 10)
  const snapshotTime = Date.parse(snapshotDate)
  if (!Number.isFinite(snapshotTime) || new Date(snapshotTime).toISOString().slice(0, 10) !== snapshotDate) return false
  const age = Date.parse(generationDate) - snapshotTime
  return accountContext?.decisionDomain === 'LONG_TERM_INVESTMENT' && accountContext?.accountId === 'fidelity-roth-ira'
    && accountContext?.evidenceClassification === 'OWNER_REPORTED_UNVERIFIED' && age >= 0 && age <= LONG_TERM_ACTION_POLICY.maximumOwnerSnapshotAgeDays * 86_400_000
    && Array.isArray(accountContext?.holdings) && accountContext?.boundaries?.brokerageConnected === false
    && accountContext?.boundaries?.liveBrokerExecution === 'NEVER'
}

export function buildLongTermFundDecision({ fundEvidence, mark, accountContext, generatedAt } = {}) {
  const fund = LONG_TERM_INVESTMENT_BENCHMARK
  const symbol = fund.symbol
  const cash = accountContext?.cashUsd
  const holdings = accountContext?.holdings
  const target = accountContext?.vtiTargetAllocationPercent
  const sourceTime = Date.parse(mark?.asOf)
  const age = Date.parse(generatedAt) - sourceTime
  const priceValid = mark?.symbol === symbol && mark?.mic === fund.mic && mark?.currency === fund.currency && mark?.dataStatus === 'LIVE'
    && identifiedSource(mark.source) && Number.isFinite(mark.value) && mark.value >= 0.01 && Number.isFinite(age) && age >= 0 && age <= QUOTE_AGE_MS
  const price = priceValid ? Object.freeze({ ...mark, expiresAt: new Date(sourceTime + QUOTE_AGE_MS).toISOString() }) : null
  const checks = Object.freeze([
    { key: 'fundEvidence', available: fundEvidence?.evidenceClass === 'FUND_RESEARCH_EVIDENCE' && fundEvidence?.identity?.symbol === symbol
      && fundEvidence?.identity?.mic === fund.mic && fundEvidence?.identity?.cusip === fund.cusip && fundEvidence?.identity?.secCik === fund.secCik
      && fundEvidence.feeFreshness?.status === 'RECENT' && ['RECENT', 'AGING'].includes(fundEvidence.holdingsFreshness?.status)
      && Number.isFinite(fundEvidence.expensePercent) && fundEvidence.expensePercent >= 0
      && Boolean(fundEvidence.indexName && fundEvidence.indexSourceUrl && fundEvidence.feeSourceUrl && fundEvidence.holdings?.asOfDate && fundEvidence.holdings.sourceUrl),
    reason: 'dated source-linked fund identity, costs and holdings evidence are required' },
    { key: 'currentPrice', available: priceValid, reason: 'an identified current ARCX USD quote is required' },
    { key: 'ownerAccountContext', available: validateAccountContext(accountContext, generatedAt) && Number.isFinite(cash) && cash >= 0,
      reason: 'a current Owner-reported Roth IRA snapshot with reported cash is required' },
    { key: 'ownerFundTarget', available: Number.isFinite(target) && target >= 0 && target <= 100, reason: 'a reviewed Owner-reported VTI target allocation is required' },
    { key: 'pricedPortfolio', available: Array.isArray(holdings) && holdings.length <= 1
      && holdings.every((holding) => holding?.symbol === symbol && Number.isFinite(holding.quantity) && holding.quantity > 0),
    reason: 'VTI allocation planning requires a cash-only or cash-and-VTI portfolio' },
  ].map(Object.freeze))
  const missingEvidence = Object.freeze(checks.filter((check) => !check.available).map(({ key, reason }) => Object.freeze({ key, reason })))
  const base = {
    version: LONG_TERM_DECISION_INTELLIGENCE_VERSION, decisionDomain: 'LONG_TERM_INVESTMENT', symbol, generatedAt, price, valuation: null,
    actionPolicy: Object.freeze({ version: FUND_POLICY_VERSION, sizingPolicyVersion: LONG_TERM_ACTION_POLICY.version,
      sizingPolicyFingerprint: LONG_TERM_ACTION_POLICY.fingerprint }),
    checks, missingEvidence, evidenceQuality: Object.freeze({ completeness: `${checks.length - missingEvidence.length}/${checks.length}`,
      freshness: fundEvidence?.holdingsFreshness?.status ?? 'UNKNOWN', consistency: missingEvidence.length ? 'INCOMPLETE' : 'CONSISTENT' }),
    boundaries: Object.freeze({ deterministic: true, humanReviewRequired: true, aiOverrideAllowed: false, recommendationAuthority: false,
      automaticExecution: false, brokerageConnected: false, liveBrokerExecution: 'NEVER', fundamentalEvidenceIsGovernedTradingEvidence: false }),
  }
  const result = (recommendation, reason, { sizing = null, allocation = null } = {}) => Object.freeze({ ...base, recommendation,
    recommendationEligibility: missingEvidence.length ? 'BLOCKED' : 'ELIGIBLE_FOR_HUMAN_REVIEW',
    fundAllocation: allocation, actionReasons: Object.freeze([reason]),
    sizing: sizing ?? Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null, reason }),
    nextAction: missingEvidence.length ? 'RESOLVE_MISSING_EVIDENCE' : 'HUMAN_REVIEW_REQUIRED',
    researchContext: Object.freeze({ risks: Object.freeze(['VTI tracks the US equity market. Its market price can move away from fund net asset value.']),
      gaps: Object.freeze(['Underlying holdings coverage is dated and partial. The allocation uses the reported VTI position and cash directly.']) }),
  })
  if (missingEvidence.length) return result('INSUFFICIENT_EVIDENCE', 'Required fund allocation evidence is incomplete.')
  const quantity = holdings[0]?.quantity ?? 0
  const currentValue = quantity * price.value
  const portfolioValue = currentValue + cash
  const allocation = Object.freeze({ targetPercent: target, currentPercent: portfolioValue > 0 ? (currentValue / portfolioValue) * 100 : null,
    indexName: fundEvidence.indexName, fundSourceUrl: fundEvidence.identity.fundSource, indexSourceUrl: fundEvidence.indexSourceUrl,
    expensePercent: fundEvidence.expensePercent, feeSourceUrl: fundEvidence.feeSourceUrl, holdingsAsOfDate: fundEvidence.holdings.asOfDate,
    holdingsSourceUrl: fundEvidence.holdings.sourceUrl })
  const passiveAction = quantity > 0 ? 'HOLD' : 'WAIT'
  if (cash <= 0 || (allocation.currentPercent !== null && allocation.currentPercent >= target)) {
    return result(passiveAction, cash <= 0 ? 'Positive reported cash is required for this plan.' : 'The direct allocation meets or exceeds the reviewed target.', { allocation })
  }
  const limitPriceUsd = Math.floor(price.value * 100) / 100
  const currentValueAtLimit = quantity * limitPriceUsd
  const roomAtLimit = (cash + currentValueAtLimit) * target / 100 - currentValueAtLimit
  const budget = Math.floor(Math.min(cash * LONG_TERM_ACTION_POLICY.maximumCashTranchePercent / 100,
    LONG_TERM_ACTION_POLICY.maximumInitialTrancheUsd, roomAtLimit) * 100) / 100
  const sizing = buildLongTermManualSizing({ action: 'BUY', price: price.value, quantityCap: budget / limitPriceUsd,
    currentValue, portfolioValue, cash, limitPriceUsd, manualOrderAssumptions: longTermManualOrderAssumptions(symbol, accountContext) })
  if (!sizing) return result(passiveAction, 'Cash, target allocation and manual share rules leave no usable position size.', { allocation })
  return result(quantity > 0 ? 'ADD' : 'BUY', 'The purchase fits the reviewed fund allocation target and cash tranche.', { allocation, sizing })
}

function buildReviewedThesisExitPlan(base, { fundamentalEvidence, filingDocumentEvidence, priorReviewedThesis, accountContext, actionPolicy }) {
  const holding = accountContext.holdings.find((item) => item.symbol === base.symbol)
  if (!Number.isFinite(holding?.quantity) || holding.quantity <= 0) return null
  const grossProceedsUsd = Math.round(holding.quantity * base.price.value * 100) / 100
  if (!Number.isFinite(grossProceedsUsd)) return null
  const exit = evaluateReviewedThesisExit({ packet: fundamentalEvidence, filingEvidence: filingDocumentEvidence,
    reviewedVersion: priorReviewedThesis, generatedAt: base.generatedAt })
  if (!exit) return null
  const manualOrderAssumptions = longTermManualOrderAssumptions(base.symbol, accountContext, actionPolicy)
  const canSize = Number.isInteger(holding.quantity) || (manualOrderAssumptions.fractionalSharesAssumed
    && holding.quantity === Number(holding.quantity.toFixed(manualOrderAssumptions.quantityPrecision))
    && holding.quantity * base.price.value >= manualOrderAssumptions.fractionalMinimumOrderUsd)
  const sizing = canSize
    ? { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: grossProceedsUsd, proposedShareQuantity: holding.quantity,
      side: 'SELL', referencePriceUsd: base.price.value, manualOrderAssumptions, classification: 'OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN' }
    : { status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null, side: 'SELL', manualOrderAssumptions,
      reason: 'The full position does not meet the confirmed fractional-share planning rules. Review the full holding manually in Fidelity.' }
  return Object.freeze({ ...base, recommendation: 'SELL', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW',
    evidenceQuality: Object.freeze({ completeness: '4/4', freshness: 'FRESH', consistency: 'CONSISTENT' }),
    actionPolicy: Object.freeze({ version: actionPolicy.version, fingerprint: actionPolicy.fingerprint }),
    checks: Object.freeze(['currentSecEvidence', 'reviewedExitRule', 'currentPrice', 'ownerAccountPosition']
      .map((key) => Object.freeze({ key, available: true }))),
    missingEvidence: Object.freeze([]), thesisExit: exit, nextAction: 'HUMAN_REVIEW_REQUIRED',
    researchContext: Object.freeze({ risks: Object.freeze(['The annual evidence is historical. Recovery, recent events and execution costs can affect the decision.']),
      gaps: Object.freeze(['Any post-filing recovery evidence and upcoming catalysts require independent review.']) }),
    actionReasons: Object.freeze([exit.rule.condition]),
    sizing: Object.freeze(sizing),
  })
}

function summarizeReviewedThesis(thesis) {
  return Object.freeze({
    facts: Object.freeze((thesis.facts ?? []).map(({ label, value, unit, evidence }) => Object.freeze({ label, value, unit, evidence }))),
    risks: Object.freeze((thesis.risks ?? []).map(({ statement }) => statement)),
    invalidationCriteria: thesis.invalidationCriteria ?? Object.freeze([]),
    gaps: Object.freeze((thesis.missingResearch ?? []).filter((item) => item !== 'Owner-entered holdings, cash and allocation context')),
  })
}

export function priceAdditionalHolding({ symbol, generatedAt, priceAsOf, accountContext, mark, actionPolicy }) {
  const otherHoldings = accountContext.holdings.filter((holding) => holding.symbol !== symbol)
  const holding = otherHoldings[0]
  const benchmark = LONG_TERM_INVESTMENT_BENCHMARK
  const quoteTime = Date.parse(mark?.asOf)
  const age = Date.parse(generatedAt) - quoteTime
  if (otherHoldings.length !== 1 || holding.symbol !== benchmark.symbol || holding.symbol !== actionPolicy.additionalPricedHolding
    || mark?.symbol !== benchmark.symbol || mark?.currency !== benchmark.currency || mark?.mic !== benchmark.mic
    || mark?.dataStatus !== 'LIVE' || !identifiedSource(mark?.source)
    || !Number.isFinite(age) || age < 0 || age > QUOTE_AGE_MS || !validTimestamp(priceAsOf)
    || Math.abs(quoteTime - Date.parse(priceAsOf)) > QUOTE_AGE_MS
    || !Number.isFinite(holding.quantity) || holding.quantity <= 0 || !Number.isFinite(mark.value) || mark.value <= 0) return null
  const marketValueUsd = holding.quantity * mark.value
  if (!Number.isFinite(marketValueUsd)) return null
  return Object.freeze({ symbol: holding.symbol, quantity: holding.quantity, marketValueUsd,
    expiresAt: new Date(quoteTime + QUOTE_AGE_MS).toISOString(), mark: Object.freeze({ ...mark }),
    allocationBasis: 'DIRECT_ISSUER_ALLOCATION', fundLookthroughIncluded: false })
}

export function buildLongTermDecisionIntelligence({ fundamentalEvidence, filingDocumentEvidence, valuation, thesis, thesisReview,
  priorReviewedThesis, priceEvidence, accountContext, portfolioMark, actionPolicy = null, generatedAt = new Date().toISOString() } = {}) {
  const symbol = fundamentalEvidence?.symbol ?? thesis?.symbol ?? priceEvidence?.symbol ?? null
  const suitability = getInvestmentResearchSuitability(symbol)
  const currentPriceValid = validatePrice(symbol, priceEvidence, generatedAt)
  const currentAccountValid = validateAccountContext(accountContext, generatedAt)
  const checks = Object.freeze([
    Object.freeze({ key: 'fundamentalEvidence', available: fundamentalEvidence?.status === 'AVAILABLE' && fundamentalEvidence?.identity?.valid === true
      && fundamentalEvidence?.freshness?.status === 'FRESH', reason: 'fresh identity-bound fundamental evidence is required' }),
    Object.freeze({ key: 'filingDocumentEvidence', available: filingDocumentEvidence?.status === 'AVAILABLE'
      && filingDocumentEvidence?.issuer?.symbol === symbol && filingDocumentEvidence?.boundaries?.untrustedExternalContent === true,
    reason: 'current identity-bound annual filing evidence is required' }),
    Object.freeze({ key: 'valuation', available: hasQualifiedCompanyValuation(suitability, valuation),
      reason: suitability.companyDecisionModel ? 'a suitable deterministic valuation qualified for decision use is required'
        : `No company decision model is qualified for this profile. Required research includes ${suitability.evidence.toLowerCase()}.` }),
    Object.freeze({ key: 'reviewedThesis', available: thesis?.status === 'DRAFT_EVIDENCE_ONLY' && thesis?.symbol === symbol
      && thesisReview?.reviewFingerprint === thesis?.reviewFingerprint && validTimestamp(thesisReview?.reviewedAt),
    reason: 'a matching immutable Human Save Review thesis version is required' }),
    Object.freeze({ key: 'currentPrice', available: currentPriceValid,
      reason: 'a current USD quote and source timestamp from the verified listing are required' }),
    Object.freeze({ key: 'ownerAccountContext', available: currentAccountValid,
      reason: `a separated Owner-reported Roth IRA snapshot dated within the last ${LONG_TERM_ACTION_POLICY.maximumOwnerSnapshotAgeDays} calendar days is required` }),
  ])
  const missingEvidence = Object.freeze(checks.filter((check) => !check.available).map((check) => Object.freeze({ key: check.key, reason: check.reason })))
  const sufficient = Boolean(symbol) && missingEvidence.length === 0
  const base = Object.freeze({ version: LONG_TERM_DECISION_INTELLIGENCE_VERSION, decisionDomain: 'LONG_TERM_INVESTMENT', symbol,
    generatedAt, recommendation: sufficient ? 'WAIT' : 'INSUFFICIENT_EVIDENCE', recommendationEligibility: sufficient ? 'POLICY_NOT_AUTHORIZED' : 'BLOCKED',
    evidenceQuality: Object.freeze({ completeness: `${checks.filter((check) => check.available).length}/${checks.length}`, freshness: fundamentalEvidence?.freshness?.status ?? 'UNKNOWN',
      consistency: sufficient ? 'CONSISTENT' : 'INCOMPLETE' }), checks, missingEvidence,
    price: currentPriceValid ? Object.freeze({ value: Number(priceEvidence.price), source: priceEvidence.provenance.provider,
      asOf: priceEvidence.provenance.asOf, expiresAt: new Date(Date.parse(priceEvidence.provenance.asOf) + QUOTE_AGE_MS).toISOString(),
      mic: priceEvidence.instrumentIdentity.mic, currency: priceEvidence.instrumentIdentity.currency, dataStatus: 'LIVE' }) : null,
    valuation: valuation?.status === 'AVAILABLE' && valuation?.symbol === symbol ? Object.freeze({ intrinsicValueRange: valuation.intrinsicValueRange,
      assumptionProfileVersion: valuation.assumptionProfileVersion, modelFact: false }) : null,
    sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null,
      reason: sufficient ? 'long-term action policy is not yet authorized' : 'required evidence is incomplete' }),
    nextAction: sufficient ? 'AUTHORIZE_DETERMINISTIC_LONG_TERM_ACTION_POLICY' : 'RESOLVE_MISSING_EVIDENCE',
    boundaries: Object.freeze({ deterministic: true, aiOverrideAllowed: false, humanReviewRequired: true, recommendationAuthority: false,
      brokerageConnected: false, automaticExecution: false, liveBrokerExecution: 'NEVER', fundamentalEvidenceIsGovernedTradingEvidence: false }) })
  if (suitability.companyDecisionModel && isVerifiedLongTermActionPolicy(actionPolicy) && currentPriceValid && currentAccountValid) {
    const exitPlan = buildReviewedThesisExitPlan(base, { fundamentalEvidence, filingDocumentEvidence, priorReviewedThesis, accountContext, actionPolicy })
    if (exitPlan) return exitPlan
  }
  if (!sufficient || !actionPolicy) return base
  const portfolioPricing = portfolioMark ? priceAdditionalHolding({ symbol, generatedAt, priceAsOf: base.price.asOf,
    accountContext, mark: portfolioMark, actionPolicy }) : null
  const action = evaluateLongTermActionPolicy({ eligibility: base, valuation, priceEvidence, accountContext, additionalHolding: portfolioPricing, policy: actionPolicy })
  return Object.freeze({ ...base, recommendation: action.recommendation, recommendationEligibility: action.eligibility,
    marginOfSafetyPercent: action.marginOfSafetyPercent ?? null, actionReasons: action.reasons, sizing: action.sizing,
    portfolioPricing,
    researchContext: summarizeReviewedThesis(thesis),
    nextAction: action.recommendation === 'WAIT' ? 'MONITOR_AND_REVIEW' : 'HUMAN_REVIEW_REQUIRED',
    actionPolicy: Object.freeze({ version: actionPolicy.version, fingerprint: actionPolicy.fingerprint }),
    boundaries: Object.freeze({ ...base.boundaries, recommendationAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' }) })
}
