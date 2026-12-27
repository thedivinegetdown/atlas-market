import { LONG_TERM_PORTFOLIO_SYMBOLS } from './longTermPortfolioPricing.js'

export const LONG_TERM_ACTION_POLICY_VERSION = 'long-term-action-policy-v6'

export const LONG_TERM_ACTION_POLICY_DEFINITION = Object.freeze({ version: LONG_TERM_ACTION_POLICY_VERSION, buyMinimumMarginOfSafetyPercent: 25,
  maximumCashTranchePercent: 25, maximumInitialTrancheUsd: 50, fractionalQuantityPrecision: 3, fractionalMinimumOrderUsd: 1,
  maximumSingleIssuerAllocationPercent: 25, reductionPremiumAboveBullPercent: 20, maximumReductionPercent: 25,
  maximumOwnerSnapshotAgeDays: 7, pricedPortfolioSymbols: LONG_TERM_PORTFOLIO_SYMBOLS })

export function floorLongTermShareQuantity({ quantityCap, quantityPrecision, fractionalMinimumOrderUsd, referencePriceUsd }) {
  const factor = 10 ** quantityPrecision
  const quantity = Math.floor(quantityCap * factor) / factor
  return Number.isFinite(quantity) && quantity > 0
    && (Number.isInteger(quantity) || quantity * referencePriceUsd >= fractionalMinimumOrderUsd) ? quantity : 0
}

export function modeledMarginOfSafetyReference(range) {
  if (range?.unit !== 'USD/share' || ![range.low, range.base, range.high].every(value => Number.isFinite(value) && value > 0)
    || range.low > range.base || range.base > range.high) return null
  const marginPercent = LONG_TERM_ACTION_POLICY_DEFINITION.buyMinimumMarginOfSafetyPercent
  return { marginPercent, value: range.base * (1 - marginPercent / 100), unit: 'USD/share' }
}
