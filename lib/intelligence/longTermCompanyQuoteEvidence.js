import { isMarketDataStale } from '../market/marketNormalizer.js'
import { getProviderIdentity } from '../market/longTermWatchlist.js'
import { getSupportedFundamentalIdentity } from '../research/fundamentalIssuerRegistry.js'
import { LONG_TERM_QUOTE_AGE_MS } from './longTermPortfolioPricing.js'

// Twelve Data lists AAPL and MSFT under Nasdaq Global Select. Request the segment MIC first.
const NASDAQ_GLOBAL_SELECT_QUOTE_IDENTITY = Object.freeze({ exchange: 'NASDAQ', compatibleMics: Object.freeze(['XNGS', 'XNAS']) })

export function validTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

export function identifiedSource(value) {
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
    ...(quote?.researchQuote ? { researchQuote: true, marketOpen: quote.marketOpen, priceBasis: quote.priceBasis,
      sourceTimestampVerified: quote.provenance?.sourceTimestampStatus === 'VALID' && quote.provenance.sourceObservedAt === quote.provenance.observedAt } : {}),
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
  if (priceEvidence.researchQuote && (priceEvidence.marketOpen !== true || priceEvidence.priceBasis !== 'AS_TRADED_AT_OBSERVATION')) {
    return 'An open-market, as-traded observation is required.'
  }
  if (provenance?.fallbackUsed !== false || !identifiedSource(provenance?.provider)) {
    return providerQuoteBlocker(marketDataIssue) ?? 'An identified quote from the verified listing is required without a fallback.'
  }
  const asOf = provenance.asOf
  if (!validTimestamp(asOf) || (priceEvidence.researchQuote && priceEvidence.sourceTimestampVerified !== true)) return 'The quote lacks a valid source observation timestamp.'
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
