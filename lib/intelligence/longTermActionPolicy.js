import { createHash } from 'node:crypto'

export const LONG_TERM_ACTION_POLICY_VERSION = 'long-term-action-policy-v1'

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
  return value
}

const DEFINITION = Object.freeze({ version: LONG_TERM_ACTION_POLICY_VERSION, buyMinimumMarginOfSafetyPercent: 25,
  maximumCashTranchePercent: 25, maximumInitialTrancheUsd: 50, fractionalQuantityPrecision: 6,
  existingTargetHoldingAction: 'HOLD', otherUnpricedHoldingsAction: 'WAIT', thesisInvalidationActionsEnabled: false })

export const LONG_TERM_ACTION_POLICY = Object.freeze({ ...DEFINITION,
  fingerprint: createHash('sha256').update(JSON.stringify(canonical(DEFINITION))).digest('hex') })

function round(value, digits) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function evaluateLongTermActionPolicy({ eligibility, valuation, priceEvidence, accountContext, policy = LONG_TERM_ACTION_POLICY } = {}) {
  const { fingerprint: suppliedFingerprint, ...suppliedDefinition } = policy ?? {}
  const computedFingerprint = createHash('sha256').update(JSON.stringify(canonical(suppliedDefinition))).digest('hex')
  if (policy?.version !== LONG_TERM_ACTION_POLICY_VERSION || suppliedFingerprint !== computedFingerprint || suppliedFingerprint !== LONG_TERM_ACTION_POLICY.fingerprint) {
    return Object.freeze({ recommendation: 'INSUFFICIENT_EVIDENCE', eligibility: 'POLICY_INVALID', reasons: Object.freeze(['long-term action policy integrity is invalid']), sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null }) })
  }
  if (eligibility?.recommendation !== 'WAIT' || eligibility?.evidenceQuality?.completeness !== '6/6') {
    return Object.freeze({ recommendation: 'INSUFFICIENT_EVIDENCE', eligibility: 'BLOCKED', reasons: Object.freeze(['long-term evidence eligibility is incomplete']), sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null }) })
  }
  const price = Number(priceEvidence?.price)
  const baseValue = Number(valuation?.intrinsicValueRange?.base)
  const cash = Number(accountContext?.cashUsd)
  if (![price, baseValue].every((value) => Number.isFinite(value) && value > 0) || !Array.isArray(accountContext?.holdings)) {
    return Object.freeze({ recommendation: 'INSUFFICIENT_EVIDENCE', eligibility: 'BLOCKED', reasons: Object.freeze(['price, base intrinsic value and Owner holdings are required']), sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null }) })
  }
  const marginOfSafetyPercent = round(((baseValue - price) / baseValue) * 100, 2)
  const targetHolding = accountContext.holdings.find((holding) => holding.symbol === eligibility.symbol)
  if (targetHolding) return Object.freeze({ recommendation: policy.existingTargetHoldingAction, eligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', marginOfSafetyPercent,
    reasons: Object.freeze(['an existing Owner-reported position is present; thesis review is eligible but additional allocation is not calculated']),
    sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null, reason: 'current portfolio market values and allocation impact are unavailable' }) })
  if (accountContext.holdings.length > 0) return Object.freeze({ recommendation: policy.otherUnpricedHoldingsAction, eligibility: 'PORTFOLIO_VALUATION_REQUIRED', marginOfSafetyPercent,
    reasons: Object.freeze(['other Owner-reported holdings lack current server-owned prices, so concentration and allocation impact cannot be calculated']),
    sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null, reason: 'current portfolio market values are required' }) })
  if (marginOfSafetyPercent < policy.buyMinimumMarginOfSafetyPercent || !Number.isFinite(cash) || cash <= 0) return Object.freeze({ recommendation: 'WAIT', eligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', marginOfSafetyPercent,
    reasons: Object.freeze([marginOfSafetyPercent < policy.buyMinimumMarginOfSafetyPercent ? `base-value margin of safety is below ${policy.buyMinimumMarginOfSafetyPercent}%` : 'positive Owner-reported cash is required']),
    sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null, reason: 'BUY threshold or cash requirement is not satisfied' }) })
  const proposedAmountUsd = round(Math.min(cash * (policy.maximumCashTranchePercent / 100), policy.maximumInitialTrancheUsd), 2)
  return Object.freeze({ recommendation: 'BUY', eligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', marginOfSafetyPercent,
    reasons: Object.freeze([`base-value margin of safety meets the ${policy.buyMinimumMarginOfSafetyPercent}% threshold`, 'no existing holdings prevent direct cash-allocation calculation']),
    sizing: Object.freeze({ status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd, proposedShareQuantity: round(proposedAmountUsd / price, policy.fractionalQuantityPrecision),
      allocationImpactPercent: round((proposedAmountUsd / cash) * 100, 2), fractionalSharesAssumed: true,
      classification: 'OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN' }),
    boundaries: Object.freeze({ humanReviewRequired: true, manualOwnerExecutionOnly: true, recommendationAuthority: false,
      automaticExecution: false, liveBrokerExecution: 'NEVER', reduceSellEnabled: false }) })
}
