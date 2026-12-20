import { buildLongTermManualSizing, evaluateLongTermActionPolicy, isVerifiedLongTermActionPolicy, longTermManualOrderAssumptions, LONG_TERM_ACTION_POLICY } from './longTermActionPolicy.js'
import { isMarketDataStale } from '../market/marketNormalizer.js'
import { getProviderIdentity } from '../market/longTermWatchlist.js'
import { evaluateReviewedThesisExit } from '../research/investmentThesisExitRule.js'
import { getSupportedFundamentalIdentity } from '../research/fundamentalIssuerRegistry.js'
import { getInvestmentResearchSuitability, hasQualifiedCompanyValuation } from '../research/investmentResearchSuitability.js'
import { LONG_TERM_INVESTMENT_BENCHMARK } from './longTermRecommendationBenchmark.js'
import { buildLongTermPortfolioPricing, buildVtiIssuerExposure, getOtherHoldingsValue, LONG_TERM_QUOTE_AGE_MS, requiredPortfolioHoldings } from './longTermPortfolioPricing.js'
import { getLongTermQuoteDeadline } from './longTermQuoteDeadline.js'

export const LONG_TERM_DECISION_INTELLIGENCE_VERSION = 'long-term-decision-intelligence-v1'
export const LONG_TERM_RECOMMENDATION_STATES = Object.freeze(['BUY', 'ADD', 'HOLD', 'WAIT', 'REDUCE', 'SELL', 'INSUFFICIENT_EVIDENCE'])
const FUND_POLICY_VERSION = 'vti-owner-allocation-policy-v2'

// Twelve Data lists AAPL and MSFT under Nasdaq Global Select. Request the segment MIC first.
const NASDAQ_GLOBAL_SELECT_QUOTE_IDENTITY = Object.freeze({ exchange: 'NASDAQ', compatibleMics: Object.freeze(['XNGS', 'XNAS']) })

function validTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function identifiedSource(value) {
  return typeof value === 'string' && Boolean(value.trim()) && value.trim().toLowerCase() !== 'unknown'
}

export function getLongTermCompanyProviderIdentity(symbol) {
  const issuer = getSupportedFundamentalIdentity(symbol)
  if (!issuer) return null
  if (issuer.symbol === 'AAPL' || issuer.symbol === 'MSFT') return NASDAQ_GLOBAL_SELECT_QUOTE_IDENTITY
  return getProviderIdentity(symbol) ?? { exchange: issuer.exchange.toUpperCase(), compatibleMics: [issuer.mic] }
}

export function toLongTermCompanyPriceEvidence(quote) {
  return { symbol: quote?.symbol, price: quote?.price, instrumentIdentity: quote?.instrumentIdentity,
    provenance: { provider: quote?.provenance?.provider, dataStatus: quote?.provenance?.dataStatus,
      fallbackUsed: quote?.provenance?.fallbackUsed, asOf: quote?.provenance?.observedAt } }
}

function providerQuoteBlocker(issue) {
  if (issue?.code === 'provider_identity_mismatch') return 'The provider quote could not be matched to the verified listing.'
  if (issue?.code === 'malformed_provider_response') return 'The quote provider returned an invalid price.'
  if ([401, 403].includes(issue?.providerErrorCode)) return 'The quote provider denied access to this request.'
  switch (issue?.classification) {
    case 'RATE_LIMITED': return 'The quote provider rate-limited the request.'
    case 'AUTHENTICATION': return 'The quote provider denied access to this request.'
    case 'TIMEOUT': return 'The quote provider did not respond in time.'
    case 'NETWORK':
    case 'PROVIDER_ERROR': return 'The quote provider could not supply the requested quote.'
    default: return null
  }
}

export function getLongTermCompanyQuoteBlocker(symbol, priceEvidence, now, marketDataIssue) {
  const provenance = priceEvidence?.provenance
  if (!Number.isFinite(priceEvidence?.price) || priceEvidence.price <= 0 || provenance?.dataStatus === 'MOCK') {
    return providerQuoteBlocker(marketDataIssue) ?? 'A live market quote is unavailable. Simulated quotes cannot be used.'
  }
  const identity = getLongTermCompanyProviderIdentity(symbol)
  const instrument = priceEvidence.instrumentIdentity
  if (priceEvidence.symbol !== symbol || !identity?.compatibleMics.includes(instrument?.mic)) {
    return 'The quote could not be matched to the verified listing.'
  }
  if (instrument.currency !== 'USD') return 'The quote currency could not be verified as USD.'
  if (provenance?.fallbackUsed !== false || !identifiedSource(provenance?.provider)) {
    return providerQuoteBlocker(marketDataIssue) ?? 'An identified quote from the verified listing is required without a fallback.'
  }
  const asOf = provenance.asOf
  if (!validTimestamp(asOf)) return 'The quote lacks a valid source observation timestamp.'
  if (!(Date.parse(asOf) <= Date.parse(now))) return 'The quote observation time could not be verified as current.'
  if (provenance.dataStatus === 'STALE' || isMarketDataStale(asOf, { now, staleAfterMs: LONG_TERM_QUOTE_AGE_MS })) {
    return 'The quote is too old to support a recommendation.'
  }
  if (provenance.dataStatus !== 'LIVE') return 'The quote was not verified as live.'
  return null
}

export function validatePrice(symbol, priceEvidence, now) {
  return getLongTermCompanyQuoteBlocker(symbol, priceEvidence, now) === null
}

export function getCurrentCompanyDecisionQuoteDeadline(symbol, decision, priceEvidence, now) {
  if (decision?.symbol !== symbol || !validatePrice(symbol, priceEvidence, now)) return null
  const { price } = decision
  const { instrumentIdentity, provenance } = priceEvidence
  if (price?.value !== priceEvidence.price || price.source !== provenance.provider || price.asOf !== provenance.asOf
    || price.dataStatus !== provenance.dataStatus || price.mic !== instrumentIdentity.mic || price.currency !== instrumentIdentity.currency) return null
  const deadline = getLongTermQuoteDeadline(decision)
  if (deadline == null || deadline < Date.parse(now)) return null
  return Math.min(deadline, Date.parse(provenance.asOf) + LONG_TERM_QUOTE_AGE_MS)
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

export function getLongTermAccountExpiry(accountContext) {
  return new Date(Date.parse(accountContext.asOfDate) + (LONG_TERM_ACTION_POLICY.maximumOwnerSnapshotAgeDays + 1) * 86_400_000 - 1).toISOString()
}

export function validatePortfolioMark(symbol, mark, generatedAt) {
  const fund = LONG_TERM_INVESTMENT_BENCHMARK
  const micMatches = symbol === fund.symbol ? mark?.mic === fund.mic : getLongTermCompanyProviderIdentity(symbol)?.compatibleMics.includes(mark?.mic)
  const age = Date.parse(generatedAt) - Date.parse(mark?.asOf)
  return mark?.symbol === symbol && micMatches && mark.currency === 'USD' && mark.dataStatus === 'LIVE' && identifiedSource(mark.source)
    && Number.isFinite(mark.value) && mark.value > 0 && Number.isFinite(age) && age >= 0 && age <= LONG_TERM_QUOTE_AGE_MS
}

export function buildLongTermFundDecision({ fundEvidence, mark, accountContext, portfolioMarks, generatedAt } = {}) {
  const fund = LONG_TERM_INVESTMENT_BENCHMARK
  const symbol = fund.symbol
  const cash = accountContext?.cashUsd
  const holdings = accountContext?.holdings
  const target = accountContext?.vtiTargetAllocationPercent
  const priceValid = validatePortfolioMark(symbol, mark, generatedAt) && mark.value >= 0.01
  const price = priceValid ? Object.freeze({ ...mark, expiresAt: new Date(Date.parse(mark.asOf) + LONG_TERM_QUOTE_AGE_MS).toISOString() }) : null
  const fundDeadline = Math.min(Date.parse(fundEvidence?.feeFreshness?.recentThrough), Date.parse(fundEvidence?.holdingsFreshness?.usableThrough))
  const researchExpiresAt = Number.isFinite(fundDeadline) ? new Date(fundDeadline).toISOString() : null
  const accountValid = validateAccountContext(accountContext, generatedAt)
  const required = requiredPortfolioHoldings(symbol, holdings)
  const portfolioPricing = price && accountValid ? buildLongTermPortfolioPricing({ holdings, symbol, marks: portfolioMarks,
    targetAsOf: price.asOf, generatedAt, validateMark: validatePortfolioMark }) : null
  const otherValue = getOtherHoldingsValue(symbol, holdings, portfolioPricing)
  const checks = Object.freeze([
    { key: 'fundEvidence', available: fundEvidence?.evidenceClass === 'FUND_RESEARCH_EVIDENCE' && fundEvidence?.identity?.symbol === symbol
      && fundEvidence?.identity?.mic === fund.mic && fundEvidence?.identity?.cusip === fund.cusip && fundEvidence?.identity?.secCik === fund.secCik
      && fundEvidence.feeFreshness?.status === 'RECENT' && ['RECENT', 'AGING'].includes(fundEvidence.holdingsFreshness?.status)
      && researchExpiresAt != null && fundDeadline >= Date.parse(generatedAt)
      && Number.isFinite(fundEvidence.expensePercent) && fundEvidence.expensePercent >= 0
      && Boolean(fundEvidence.indexName && fundEvidence.indexSourceUrl && fundEvidence.feeSourceUrl && fundEvidence.holdings?.asOfDate && fundEvidence.holdings.sourceUrl),
    reason: 'dated source-linked fund identity, costs and holdings evidence are required' },
    { key: 'currentPrice', available: priceValid, reason: 'an identified current ARCX USD quote is required' },
    { key: 'ownerAccountContext', available: accountValid && Number.isFinite(cash) && cash >= 0,
      reason: 'a current Owner-reported Roth IRA snapshot with reported cash is required' },
    { key: 'ownerFundTarget', available: Number.isFinite(target) && target >= 0 && target <= 100, reason: 'a reviewed Owner-reported VTI target allocation is required' },
    { key: 'pricedPortfolio', available: required !== null && otherValue !== null,
      reason: 'VTI allocation planning requires current quotes for every other reported holding in the supported portfolio' },
  ].map(Object.freeze))
  const missingEvidence = Object.freeze(checks.filter((check) => !check.available).map(({ key, reason }) => Object.freeze({ key, reason })))
  const base = {
    version: LONG_TERM_DECISION_INTELLIGENCE_VERSION, decisionDomain: 'LONG_TERM_INVESTMENT', symbol, generatedAt, price, valuation: null,
    portfolioPricing, researchExpiresAt, accountExpiresAt: accountValid ? getLongTermAccountExpiry(accountContext) : null,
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
      gaps: Object.freeze(['The allocation uses direct positions and reported cash. Underlying fund holdings coverage is dated and partial.']) }),
  })
  if (missingEvidence.length) return result('INSUFFICIENT_EVIDENCE', 'Required fund allocation evidence is incomplete.')
  const quantity = holdings.find((holding) => holding.symbol === symbol)?.quantity ?? 0
  const currentValue = quantity * price.value
  const portfolioValue = currentValue + cash + otherValue
  if (!Number.isFinite(portfolioValue)) return result('INSUFFICIENT_EVIDENCE', 'The marked portfolio value is unavailable.')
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
  const roomAtLimit = (cash + currentValueAtLimit + otherValue) * target / 100 - currentValueAtLimit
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

export function buildLongTermDecisionIntelligence({ fundamentalEvidence, filingDocumentEvidence, valuation, thesis, thesisReview,
  priorReviewedThesis, priceEvidence, quoteBlocker, accountContext, portfolioMark, portfolioMarks, actionPolicy = null, generatedAt = new Date().toISOString() } = {}) {
  const symbol = fundamentalEvidence?.symbol ?? thesis?.symbol ?? priceEvidence?.symbol ?? null
  const suitability = getInvestmentResearchSuitability(symbol)
  const currentPriceBlocker = getLongTermCompanyQuoteBlocker(symbol, priceEvidence, generatedAt)
  const currentPriceValid = currentPriceBlocker === null
  const currentAccountValid = validateAccountContext(accountContext, generatedAt)
  const researchExpiresAt = fundamentalEvidence?.freshness?.freshThrough ?? null
  const currentResearchValid = fundamentalEvidence?.screeningOnly !== true && typeof researchExpiresAt === 'string' && Date.parse(researchExpiresAt) >= Date.parse(generatedAt)
  const checks = Object.freeze([
    Object.freeze({ key: 'fundamentalEvidence', available: fundamentalEvidence?.status === 'AVAILABLE' && fundamentalEvidence?.identity?.valid === true
      && fundamentalEvidence?.freshness?.status === 'FRESH' && currentResearchValid, reason: 'fresh identity-bound fundamental evidence is required' }),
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
      reason: currentPriceValid ? 'a current USD quote and source timestamp from the verified listing are required' : quoteBlocker ?? currentPriceBlocker }),
    Object.freeze({ key: 'ownerAccountContext', available: currentAccountValid,
      reason: `a separated Owner-reported Roth IRA snapshot dated within the last ${LONG_TERM_ACTION_POLICY.maximumOwnerSnapshotAgeDays} calendar days is required` }),
  ])
  const missingEvidence = Object.freeze(checks.filter((check) => !check.available).map((check) => Object.freeze({ key: check.key, reason: check.reason })))
  const sufficient = Boolean(symbol) && missingEvidence.length === 0
  const base = Object.freeze({ version: LONG_TERM_DECISION_INTELLIGENCE_VERSION, decisionDomain: 'LONG_TERM_INVESTMENT', symbol,
    generatedAt, researchExpiresAt, accountExpiresAt: currentAccountValid ? getLongTermAccountExpiry(accountContext) : null,
    recommendation: sufficient ? 'WAIT' : 'INSUFFICIENT_EVIDENCE', recommendationEligibility: sufficient ? 'POLICY_NOT_AUTHORIZED' : 'BLOCKED',
    evidenceQuality: Object.freeze({ completeness: `${checks.filter((check) => check.available).length}/${checks.length}`, freshness: fundamentalEvidence?.freshness?.status ?? 'UNKNOWN',
      consistency: sufficient ? 'CONSISTENT' : 'INCOMPLETE' }), checks, missingEvidence,
    price: currentPriceValid ? Object.freeze({ value: Number(priceEvidence.price), source: priceEvidence.provenance.provider,
      asOf: priceEvidence.provenance.asOf, expiresAt: new Date(Date.parse(priceEvidence.provenance.asOf) + LONG_TERM_QUOTE_AGE_MS).toISOString(),
      mic: priceEvidence.instrumentIdentity.mic, currency: priceEvidence.instrumentIdentity.currency, dataStatus: 'LIVE' }) : null,
    valuation: valuation?.status === 'AVAILABLE' && valuation?.symbol === symbol ? Object.freeze({ intrinsicValueRange: valuation.intrinsicValueRange,
      assumptionProfileVersion: valuation.assumptionProfileVersion, modelFact: false }) : null,
    sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null,
      reason: sufficient ? 'long-term action policy is not yet authorized' : 'required evidence is incomplete' }),
    nextAction: sufficient ? 'AUTHORIZE_DETERMINISTIC_LONG_TERM_ACTION_POLICY' : 'RESOLVE_MISSING_EVIDENCE',
    boundaries: Object.freeze({ deterministic: true, aiOverrideAllowed: false, humanReviewRequired: true, recommendationAuthority: false,
      brokerageConnected: false, automaticExecution: false, liveBrokerExecution: 'NEVER', fundamentalEvidenceIsGovernedTradingEvidence: false }) })
  if (suitability.companyDecisionModel && isVerifiedLongTermActionPolicy(actionPolicy) && currentPriceValid && currentAccountValid && currentResearchValid) {
    const exitPlan = buildReviewedThesisExitPlan(base, { fundamentalEvidence, filingDocumentEvidence, priorReviewedThesis, accountContext, actionPolicy })
    if (exitPlan) return exitPlan
  }
  if (!sufficient || !actionPolicy) return base
  const portfolioPricing = buildLongTermPortfolioPricing({ symbol, generatedAt, targetAsOf: base.price.asOf, holdings: accountContext.holdings,
    marks: portfolioMarks ?? { [LONG_TERM_INVESTMENT_BENCHMARK.symbol]: portfolioMark }, validateMark: validatePortfolioMark })
  const action = evaluateLongTermActionPolicy({ eligibility: base, valuation, priceEvidence, accountContext, additionalHolding: portfolioPricing, policy: actionPolicy })
  const vtiIssuerExposure = buildVtiIssuerExposure({ symbol, accountContext, pricing: portfolioPricing, sizing: action.sizing,
    referencePrice: base.price.value, generatedAt })
  return Object.freeze({ ...base, recommendation: action.recommendation, recommendationEligibility: action.eligibility,
    marginOfSafetyPercent: action.marginOfSafetyPercent ?? null, actionReasons: action.reasons, sizing: action.sizing,
    portfolioPricing, vtiIssuerExposure,
    researchContext: summarizeReviewedThesis(thesis),
    nextAction: action.recommendation === 'WAIT' ? 'MONITOR_AND_REVIEW' : 'HUMAN_REVIEW_REQUIRED',
    actionPolicy: Object.freeze({ version: actionPolicy.version, fingerprint: actionPolicy.fingerprint }),
    boundaries: Object.freeze({ ...base.boundaries, recommendationAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' }) })
}
