import { createHash } from 'node:crypto'

export const LONG_TERM_ACTION_POLICY_VERSION = 'long-term-action-policy-v5'

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
  return value
}

const DEFINITION = Object.freeze({ version: LONG_TERM_ACTION_POLICY_VERSION, buyMinimumMarginOfSafetyPercent: 25,
  maximumCashTranchePercent: 25, maximumInitialTrancheUsd: 50, fractionalQuantityPrecision: 3, fractionalMinimumOrderUsd: 1,
  maximumSingleIssuerAllocationPercent: 25, reductionPremiumAboveBullPercent: 20, maximumReductionPercent: 25,
  maximumOwnerSnapshotAgeDays: 7, additionalPricedHolding: 'VTI' })

export const LONG_TERM_ACTION_POLICY = Object.freeze({ ...DEFINITION,
  fingerprint: createHash('sha256').update(JSON.stringify(canonical(DEFINITION))).digest('hex') })

export function getLongTermEntryLimitUsd(baseValue, policy = LONG_TERM_ACTION_POLICY) {
  return Math.floor(baseValue * (100 - policy.buyMinimumMarginOfSafetyPercent)) / 100
}

function round(value, digits) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

const withheld = (reason) => Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null, reason })

export function longTermManualOrderAssumptions(symbol, accountContext, policy = LONG_TERM_ACTION_POLICY) {
  const fractionalSharesAssumed = Array.isArray(accountContext?.fractionalPlanningSymbols) && accountContext.fractionalPlanningSymbols.includes(symbol)
  return Object.freeze({ fractionalSharesAssumed, quantityPrecision: fractionalSharesAssumed ? policy.fractionalQuantityPrecision : 0,
    fractionalMinimumOrderUsd: policy.fractionalMinimumOrderUsd,
    sourceUrl: 'https://www.fidelity.com/learning-center/trading-investing/fractional-shares' })
}

export function buildLongTermManualSizing({ action, price, quantityCap, currentValue, portfolioValue, cash, limitPriceUsd, manualOrderAssumptions }) {
  const factor = 10 ** manualOrderAssumptions.quantityPrecision
  const quantity = Math.floor(quantityCap * factor) / factor
  if (quantity <= 0 || (!Number.isInteger(quantity) && quantity * Math.min(price, limitPriceUsd) < manualOrderAssumptions.fractionalMinimumOrderUsd)) return null
  const reduction = action === 'REDUCE'
  const proposedAmountUsd = round(quantity * (reduction ? price : limitPriceUsd), 2)
  const afterValue = currentValue + quantity * price * (reduction ? -1 : 1)
  return Object.freeze({
    status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd, proposedShareQuantity: quantity,
    allocationImpactPercent: reduction ? null : round((proposedAmountUsd / cash) * 100, 2),
    beforeIssuerAllocationPercent: round((currentValue / portfolioValue) * 100, 2),
    afterIssuerAllocationPercent: round((afterValue / portfolioValue) * 100, 2),
    side: reduction ? 'SELL' : 'BUY', referencePriceUsd: price, limitPriceUsd,
    fractionalSharesAssumed: manualOrderAssumptions.fractionalSharesAssumed, manualOrderAssumptions,
    classification: 'OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN',
  })
}

export function isVerifiedLongTermActionPolicy(policy) {
  const { fingerprint: suppliedFingerprint, ...suppliedDefinition } = policy ?? {}
  const computedFingerprint = createHash('sha256').update(JSON.stringify(canonical(suppliedDefinition))).digest('hex')
  return policy?.version === LONG_TERM_ACTION_POLICY_VERSION && suppliedFingerprint === computedFingerprint
    && suppliedFingerprint === LONG_TERM_ACTION_POLICY.fingerprint
}

export function evaluateLongTermActionPolicy({ eligibility, valuation, priceEvidence, accountContext, additionalHolding, policy = LONG_TERM_ACTION_POLICY } = {}) {
  if (!isVerifiedLongTermActionPolicy(policy)) {
    return Object.freeze({ recommendation: 'INSUFFICIENT_EVIDENCE', eligibility: 'POLICY_INVALID', reasons: Object.freeze(['long-term action policy integrity is invalid']), sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null }) })
  }
  if (eligibility?.recommendation !== 'WAIT' || eligibility?.evidenceQuality?.completeness !== '6/6') {
    return Object.freeze({ recommendation: 'INSUFFICIENT_EVIDENCE', eligibility: 'BLOCKED', reasons: Object.freeze(['long-term evidence eligibility is incomplete']), sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null }) })
  }
  const price = Number(priceEvidence?.price)
  const baseValue = Number(valuation?.intrinsicValueRange?.base)
  const cash = accountContext?.cashUsd
  if (![price, baseValue].every((value) => Number.isFinite(value) && value > 0) || !Array.isArray(accountContext?.holdings)) {
    return Object.freeze({ recommendation: 'INSUFFICIENT_EVIDENCE', eligibility: 'BLOCKED', reasons: Object.freeze(['price, base intrinsic value and Owner holdings are required']), sizing: Object.freeze({ status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null }) })
  }
  const marginOfSafetyPercent = round(((baseValue - price) / baseValue) * 100, 2)
  const holdings = accountContext.holdings
  const targetHolding = holdings.find((holding) => holding.symbol === eligibility.symbol)
  const otherHoldings = holdings.filter((holding) => holding.symbol !== eligibility.symbol)
  const passiveAction = targetHolding ? 'HOLD' : 'WAIT'
  const result = (recommendation, reason, sizing = withheld(reason), eligibility = 'ELIGIBLE_FOR_HUMAN_REVIEW') => Object.freeze({
    recommendation, eligibility, marginOfSafetyPercent, reasons: Object.freeze([reason]), sizing,
    boundaries: Object.freeze({ humanReviewRequired: true, manualOwnerExecutionOnly: true, recommendationAuthority: false,
      automaticExecution: false, liveBrokerExecution: 'NEVER' }),
  })
  const otherValue = otherHoldings.length === 1 && otherHoldings[0].symbol === policy.additionalPricedHolding
    && additionalHolding?.symbol === policy.additionalPricedHolding && additionalHolding.quantity === otherHoldings[0].quantity
    && Number.isFinite(additionalHolding.marketValueUsd) && additionalHolding.marketValueUsd > 0 ? additionalHolding.marketValueUsd : null
  if (otherHoldings.length && otherValue === null) {
    return result(passiveAction, 'Current prices for other holdings are required to size a direct issuer allocation.', undefined,
      targetHolding ? 'ELIGIBLE_FOR_HUMAN_REVIEW' : 'PORTFOLIO_VALUATION_REQUIRED')
  }
  const holdingQuantity = targetHolding?.quantity ?? 0
  if (!Number.isFinite(cash) || cash < 0 || (targetHolding && (!Number.isFinite(holdingQuantity) || holdingQuantity <= 0))) {
    return result(passiveAction, 'Current Owner-reported cash and valid holdings are required to size an allocation.')
  }
  const currentValue = holdingQuantity * price
  const manualOrderAssumptions = longTermManualOrderAssumptions(eligibility.symbol, accountContext, policy)
  const portfolioValue = currentValue + cash + (otherValue ?? 0)
  const allocationCeiling = portfolioValue * policy.maximumSingleIssuerAllocationPercent / 100
  const high = valuation?.intrinsicValueRange?.high
  const reductionLimit = Math.ceil(high * (100 + policy.reductionPremiumAboveBullPercent)) / 100
  if (targetHolding && Number.isFinite(high) && high >= baseValue && price >= reductionLimit && currentValue > allocationCeiling) {
    const sizing = buildLongTermManualSizing({ action: 'REDUCE', price, currentValue, portfolioValue, cash, limitPriceUsd: reductionLimit,
      quantityCap: Math.min((currentValue - allocationCeiling) / price, holdingQuantity * policy.maximumReductionPercent / 100),
      manualOrderAssumptions })
    if (sizing) return result('REDUCE', `The price is at least ${policy.reductionPremiumAboveBullPercent}% above the high valuation estimate and the position exceeds the ${policy.maximumSingleIssuerAllocationPercent}% allocation cap.`, sizing)
    return result('HOLD', 'The permitted reduction does not meet the manual quantity or minimum-value requirements.')
  }
  const entryLimit = getLongTermEntryLimitUsd(baseValue, policy)
  if (price > entryLimit || cash <= 0) {
    return result(passiveAction, price > entryLimit ? `The price exceeds the entry ceiling for a ${policy.buyMinimumMarginOfSafetyPercent}% margin of safety.` : 'Positive Owner-reported cash is required.')
  }
  const holdingValueAtLimit = holdingQuantity * entryLimit
  const allocationRoomAtLimit = (cash + holdingValueAtLimit + (otherValue ?? 0)) * policy.maximumSingleIssuerAllocationPercent / 100 - holdingValueAtLimit
  const amountCap = Math.floor(Math.min(cash * policy.maximumCashTranchePercent / 100, policy.maximumInitialTrancheUsd, allocationRoomAtLimit) * 100) / 100
  const sizing = buildLongTermManualSizing({ action: 'BUY', price, currentValue, portfolioValue, cash, limitPriceUsd: entryLimit, quantityCap: amountCap / entryLimit,
    manualOrderAssumptions })
  if (!sizing) return result(passiveAction, manualOrderAssumptions.fractionalSharesAssumed
    ? 'The cash and allocation limits do not leave a position that meets the $1 minimum for a fractional share plan.'
    : 'The cash and allocation limits do not leave a whole-share position. Confirm fractional eligibility for this symbol in your Roth IRA inputs to consider a fractional plan.')
  return result(targetHolding ? 'ADD' : 'BUY', `The price meets the ${policy.buyMinimumMarginOfSafetyPercent}% margin of safety and the proposal fits the ${policy.maximumSingleIssuerAllocationPercent}% allocation cap.`, sizing)
}
