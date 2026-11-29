import { evaluateLongTermActionPolicy } from './longTermActionPolicy.js'
import { isMarketDataStale } from '../market/marketNormalizer.js'

export const LONG_TERM_DECISION_INTELLIGENCE_VERSION = 'long-term-decision-intelligence-v1'
export const LONG_TERM_RECOMMENDATION_STATES = Object.freeze(['BUY', 'ADD', 'HOLD', 'WAIT', 'REDUCE', 'SELL', 'INSUFFICIENT_EVIDENCE'])

function validTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function validatePrice(symbol, priceEvidence, now) {
  const asOf = priceEvidence?.provenance?.asOf
  return priceEvidence?.symbol === symbol && Number.isFinite(Number(priceEvidence?.price)) && Number(priceEvidence.price) > 0
    && priceEvidence?.provenance?.dataStatus === 'LIVE' && Boolean(priceEvidence?.provenance?.provider)
    && validTimestamp(asOf) && Date.parse(asOf) <= Date.parse(now) && !isMarketDataStale(asOf, { now })
}

function validateAccountContext(accountContext) {
  return accountContext?.decisionDomain === 'LONG_TERM_INVESTMENT' && accountContext?.accountId === 'fidelity-roth-ira'
    && accountContext?.evidenceClassification === 'OWNER_REPORTED_UNVERIFIED' && validTimestamp(`${accountContext?.asOfDate}T00:00:00Z`)
    && Array.isArray(accountContext?.holdings) && accountContext?.boundaries?.brokerageConnected === false
    && accountContext?.boundaries?.liveBrokerExecution === 'NEVER'
}

export function buildLongTermDecisionIntelligence({ fundamentalEvidence, filingDocumentEvidence, valuation, thesis, thesisReview,
  priceEvidence, accountContext, actionPolicy = null, generatedAt = new Date().toISOString() } = {}) {
  const symbol = fundamentalEvidence?.symbol ?? thesis?.symbol ?? priceEvidence?.symbol ?? null
  const currentPriceValid = validatePrice(symbol, priceEvidence, generatedAt)
  const checks = Object.freeze([
    Object.freeze({ key: 'fundamentalEvidence', available: fundamentalEvidence?.status === 'AVAILABLE' && fundamentalEvidence?.identity?.valid === true
      && fundamentalEvidence?.freshness?.status === 'FRESH', reason: 'fresh identity-bound fundamental evidence is required' }),
    Object.freeze({ key: 'filingDocumentEvidence', available: filingDocumentEvidence?.status === 'AVAILABLE'
      && filingDocumentEvidence?.issuer?.symbol === symbol && filingDocumentEvidence?.boundaries?.untrustedExternalContent === true,
    reason: 'current identity-bound annual filing evidence is required' }),
    Object.freeze({ key: 'valuation', available: valuation?.status === 'AVAILABLE' && valuation?.symbol === symbol,
      reason: 'a suitable deterministic valuation is required' }),
    Object.freeze({ key: 'reviewedThesis', available: thesis?.status === 'DRAFT_EVIDENCE_ONLY' && thesis?.symbol === symbol
      && thesisReview?.reviewFingerprint === thesis?.reviewFingerprint && validTimestamp(thesisReview?.reviewedAt),
    reason: 'a matching immutable Human Save Review thesis version is required' }),
    Object.freeze({ key: 'currentPrice', available: currentPriceValid,
      reason: 'an identified LIVE current price and timestamp are required' }),
    Object.freeze({ key: 'ownerAccountContext', available: validateAccountContext(accountContext),
      reason: 'a separated Owner-reported Roth IRA snapshot is required' }),
  ])
  const missingEvidence = Object.freeze(checks.filter((check) => !check.available).map((check) => Object.freeze({ key: check.key, reason: check.reason })))
  const sufficient = Boolean(symbol) && missingEvidence.length === 0
  const base = Object.freeze({ version: LONG_TERM_DECISION_INTELLIGENCE_VERSION, decisionDomain: 'LONG_TERM_INVESTMENT', symbol,
    generatedAt, recommendation: sufficient ? 'WAIT' : 'INSUFFICIENT_EVIDENCE', recommendationEligibility: sufficient ? 'POLICY_NOT_AUTHORIZED' : 'BLOCKED',
    evidenceQuality: Object.freeze({ completeness: `${checks.filter((check) => check.available).length}/${checks.length}`, freshness: fundamentalEvidence?.freshness?.status ?? 'UNKNOWN',
      consistency: sufficient ? 'CONSISTENT' : 'INCOMPLETE' }), checks, missingEvidence,
    price: currentPriceValid ? Object.freeze({ value: Number(priceEvidence.price), source: priceEvidence.provenance.provider,
      asOf: priceEvidence.provenance.asOf, dataStatus: 'LIVE' }) : null,
    valuation: valuation?.status === 'AVAILABLE' && valuation?.symbol === symbol ? Object.freeze({ intrinsicValueRange: valuation.intrinsicValueRange,
      assumptionProfileVersion: valuation.assumptionProfileVersion, modelFact: false }) : null,
    sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null,
      reason: sufficient ? 'long-term action policy is not yet authorized' : 'required evidence is incomplete' }),
    nextAction: sufficient ? 'AUTHORIZE_DETERMINISTIC_LONG_TERM_ACTION_POLICY' : 'RESOLVE_MISSING_EVIDENCE',
    boundaries: Object.freeze({ deterministic: true, aiOverrideAllowed: false, humanReviewRequired: true, recommendationAuthority: false,
      brokerageConnected: false, automaticExecution: false, liveBrokerExecution: 'NEVER', fundamentalEvidenceIsGovernedTradingEvidence: false }) })
  if (!sufficient || !actionPolicy) return base
  const action = evaluateLongTermActionPolicy({ eligibility: base, valuation, priceEvidence, accountContext, policy: actionPolicy })
  return Object.freeze({ ...base, recommendation: action.recommendation, recommendationEligibility: action.eligibility,
    marginOfSafetyPercent: action.marginOfSafetyPercent ?? null, actionReasons: action.reasons, sizing: action.sizing,
    nextAction: action.recommendation === 'WAIT' ? 'MONITOR_AND_REVIEW' : 'HUMAN_REVIEW_REQUIRED',
    actionPolicy: Object.freeze({ version: actionPolicy.version, fingerprint: actionPolicy.fingerprint }),
    boundaries: Object.freeze({ ...base.boundaries, recommendationAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' }) })
}
