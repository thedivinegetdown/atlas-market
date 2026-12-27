import { getBroadMarketIdentity } from '../research/broadMarketUniverse.js'
import { getInvestmentResearchSuitability } from '../research/investmentResearchSuitability.js'
import { getOperatingValuationAssumptions, getValuationAssumptions } from '../research/valuationAssumptions.js'
import { DISCOVERY_CYCLE_TARGETS } from './researchUniverse.js'

export const FINANCIAL_REVALIDATION_UNIVERSE = 'revalidated'
export const FINANCIAL_REVALIDATION_BOUNDARIES = Object.freeze({
  researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER',
})

export function revalidationModel(symbol) {
  return getOperatingValuationAssumptions(symbol) ?? (getInvestmentResearchSuitability(symbol).companyDecisionModel ? getValuationAssumptions(symbol) : null)
}

const priority = ['AAPL', 'AMAT', 'TXN', 'KLAC', 'COST']
const supported = DISCOVERY_CYCLE_TARGETS.filter(({ symbol, universe }) =>
  universe === 'top100' && !getBroadMarketIdentity(symbol)?.screeningBlocked && revalidationModel(symbol)).map(({ symbol }) => symbol)
export const FINANCIAL_REVALIDATION_SYMBOLS = Object.freeze([...new Set([...priority.filter(symbol => supported.includes(symbol)), ...supported])])

export function isCurrentFinancialReceipt(candidate, now) {
  const receipt = candidate?.revalidation
  return receipt?.modelCurrent === true && Date.parse(receipt.verifiedAt) <= now && now < Date.parse(receipt.expiresAt)
}

export function withFinancialRevalidation(results, financialRevalidation) {
  return financialRevalidation?.universe === FINANCIAL_REVALIDATION_UNIVERSE
    ? { ...results, [FINANCIAL_REVALIDATION_UNIVERSE]: financialRevalidation }
    : results
}
