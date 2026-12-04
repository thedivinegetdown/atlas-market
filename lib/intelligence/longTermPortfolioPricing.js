import { getFundResearchEvidence, VTI_IDENTITY } from '../research/fundEvidenceRegistry.js'

export const LONG_TERM_PORTFOLIO_SYMBOLS = Object.freeze(['AAPL', 'MSFT', 'VTI'])
export const LONG_TERM_QUOTE_AGE_MS = 90_000

export function requiredPortfolioHoldings(symbol, holdings) {
  if (!Array.isArray(holdings) || holdings.length > LONG_TERM_PORTFOLIO_SYMBOLS.length
    || holdings.some((holding) => !LONG_TERM_PORTFOLIO_SYMBOLS.includes(holding?.symbol)
      || !Number.isFinite(holding.quantity) || holding.quantity <= 0)
    || new Set(holdings.map((holding) => holding.symbol)).size !== holdings.length) return null
  return holdings.filter((holding) => holding.symbol !== symbol).sort((left, right) => left.symbol.localeCompare(right.symbol))
}

export function buildLongTermPortfolioPricing({ holdings, symbol, marks, targetAsOf, generatedAt, validateMark }) {
  const required = requiredPortfolioHoldings(symbol, holdings)
  if (!required?.length || !Number.isFinite(Date.parse(targetAsOf))) return null
  const positions = []
  for (const holding of required) {
    const mark = marks?.[holding.symbol]
    const observed = Date.parse(mark?.asOf)
    const value = holding.quantity * mark?.value
    if (!validateMark(holding.symbol, mark, generatedAt) || !Number.isFinite(value) || value <= 0
      || Math.abs(Date.parse(targetAsOf) - observed) > LONG_TERM_QUOTE_AGE_MS) return null
    // Store only quote evidence used in the decision. Receipt or evaluation time must not change the review fingerprint.
    const { symbol: markSymbol, value: price, asOf, source, mic, currency, dataStatus } = mark
    positions.push(Object.freeze({ symbol: holding.symbol, quantity: holding.quantity, marketValueUsd: value,
      expiresAt: new Date(observed + LONG_TERM_QUOTE_AGE_MS).toISOString(),
      mark: Object.freeze({ symbol: markSymbol, value: price, asOf, source, mic, currency, dataStatus }) }))
  }
  const marketValueUsd = positions.reduce((total, holding) => total + holding.marketValueUsd, 0)
  if (!Number.isFinite(marketValueUsd)) return null
  return Object.freeze({ ...(positions.length === 1 ? positions[0] : {}), positions: Object.freeze(positions), marketValueUsd,
    expiresAt: positions.reduce((earliest, row) => row.expiresAt < earliest ? row.expiresAt : earliest, positions[0].expiresAt),
    allocationBasis: 'DIRECT_ISSUER_ALLOCATION', fundLookthroughIncluded: false })
}

export function readPricedHolding(pricing, symbol) {
  return pricing?.positions?.find((position) => position.symbol === symbol)
    ?? (pricing?.mark?.symbol === symbol ? pricing : null)
}

export function getOtherHoldingsValue(symbol, holdings, pricing) {
  const required = requiredPortfolioHoldings(symbol, holdings)
  if (!required) return null
  if (!required.length) return 0
  const positions = pricing?.positions ?? (pricing ? [pricing] : [])
  if (positions.length !== required.length) return null
  let total = 0
  for (const [index, holding] of required.entries()) {
    const position = positions[index]
    if (position?.symbol !== holding.symbol || position.quantity !== holding.quantity
      || !Number.isFinite(position.marketValueUsd) || position.marketValueUsd <= 0) return null
    total += position.marketValueUsd
  }
  return Number.isFinite(total) ? total : null
}

export function readCurrentVtiDisclosure(generatedAt) {
  if (typeof generatedAt !== 'string' || !Number.isFinite(Date.parse(generatedAt))) return null
  const fund = getFundResearchEvidence(VTI_IDENTITY.symbol, generatedAt)
  if (!['RECENT', 'AGING'].includes(fund.holdingsFreshness.status)) return null
  const { asOfDate, sourceUrl, coverage, holdings } = fund.holdings
  return { asOfDate, sourceUrl, coverage, holdings, freshness: fund.holdingsFreshness.status, expiresAt: fund.holdingsFreshness.usableThrough }
}

export function buildVtiIssuerExposure({ symbol, accountContext, pricing, sizing, referencePrice, generatedAt }) {
  if (sizing?.status !== 'OWNER_REPORTED_CONTEXT' || !['BUY', 'SELL'].includes(sizing.side)
    || !Number.isFinite(sizing.proposedShareQuantity) || sizing.proposedShareQuantity <= 0
    || !Number.isFinite(referencePrice) || referencePrice <= 0) return null
  const fund = readPricedHolding(pricing, VTI_IDENTITY.symbol)
  if (!Number.isFinite(fund?.marketValueUsd) || fund.marketValueUsd <= 0) return null
  const disclosure = readCurrentVtiDisclosure(generatedAt)
  const weight = disclosure?.holdings.find((position) => position.symbol === symbol)?.weightPercent
  if (!Number.isFinite(weight) || weight <= 0 || weight > 100) return null

  const { holdings, cashUsd } = accountContext
  const otherValue = getOtherHoldingsValue(symbol, holdings, pricing)
  if (otherValue == null || !Number.isFinite(cashUsd) || cashUsd < 0) return null
  const quantity = holdings.find((position) => position.symbol === symbol)?.quantity ?? 0
  const afterQuantity = quantity + sizing.proposedShareQuantity * (sizing.side === 'BUY' ? 1 : -1)
  const total = quantity * referencePrice + cashUsd + otherValue
  const throughVti = fund.marketValueUsd * weight / 100
  if (!Number.isFinite(total) || total <= 0 || afterQuantity < 0 || afterQuantity * referencePrice + throughVti > total) return null
  return Object.freeze({ asOfDate: disclosure.asOfDate, sourceUrl: disclosure.sourceUrl, expiresAt: disclosure.expiresAt, holdingWeightPercent: weight,
    throughVtiPercent: throughVti / total * 100, beforePercent: (quantity * referencePrice + throughVti) / total * 100,
    afterPercent: (afterQuantity * referencePrice + throughVti) / total * 100 })
}
