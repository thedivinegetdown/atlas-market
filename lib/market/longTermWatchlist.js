export const WATCHLIST_GROUPS = Object.freeze({
  CORE: 'core',
  LONG_TERM: 'long-term',
})

export const RESEARCH_CLASSES = Object.freeze({
  DIVERSIFIED_ETF: 'Diversified ETF',
  ESTABLISHED_COMPANY: 'Established operating company',
  SPECULATIVE_GROWTH: 'Speculative growth company',
  BITCOIN_LINKED: 'Bitcoin-linked exposure',
  RESEARCH_ONLY: 'Research only — identity pending',
})

function security(definition) {
  return Object.freeze({
    ...definition,
    providerIdentity: definition.providerIdentity
      ? Object.freeze({
          ...definition.providerIdentity,
          compatibleMics: Object.freeze([...definition.providerIdentity.compatibleMics]),
        })
      : null,
    fundamentalIdentity: definition.fundamentalIdentity
      ? Object.freeze({
          ...definition.fundamentalIdentity,
          tickers: Object.freeze([...definition.fundamentalIdentity.tickers]),
        })
      : null,
  })
}

const CORE_SECURITIES = Object.freeze([
  security({ symbol: 'SPY', issuer: 'SPDR S&P 500 ETF Trust', securityType: 'ETF', researchClass: RESEARCH_CLASSES.DIVERSIFIED_ETF, group: WATCHLIST_GROUPS.CORE }),
  security({ symbol: 'QQQ', issuer: 'Invesco QQQ Trust', securityType: 'ETF', researchClass: RESEARCH_CLASSES.DIVERSIFIED_ETF, group: WATCHLIST_GROUPS.CORE }),
  security({ symbol: 'AAPL', issuer: 'Apple Inc.', securityType: 'Common Stock', researchClass: RESEARCH_CLASSES.ESTABLISHED_COMPANY, group: WATCHLIST_GROUPS.CORE,
    fundamentalIdentity: { regulator: 'SEC', cik: '0000320193', issuer: 'Apple Inc.', tickers: ['AAPL'] } }),
  security({ symbol: 'MSFT', issuer: 'Microsoft Corporation', securityType: 'Common Stock', researchClass: RESEARCH_CLASSES.ESTABLISHED_COMPANY, group: WATCHLIST_GROUPS.CORE }),
  security({ symbol: 'NVDA', issuer: 'NVIDIA Corporation', securityType: 'Common Stock', researchClass: RESEARCH_CLASSES.ESTABLISHED_COMPANY, group: WATCHLIST_GROUPS.CORE }),
  security({ symbol: 'TSLA', issuer: 'Tesla, Inc.', securityType: 'Common Stock', researchClass: RESEARCH_CLASSES.ESTABLISHED_COMPANY, group: WATCHLIST_GROUPS.CORE }),
  security({ symbol: 'AMZN', issuer: 'Amazon.com, Inc.', securityType: 'Common Stock', researchClass: RESEARCH_CLASSES.ESTABLISHED_COMPANY, group: WATCHLIST_GROUPS.CORE }),
  security({ symbol: 'META', issuer: 'Meta Platforms, Inc.', securityType: 'Common Stock', researchClass: RESEARCH_CLASSES.ESTABLISHED_COMPANY, group: WATCHLIST_GROUPS.CORE }),
])

const LONG_TERM_SECURITIES = Object.freeze([
  security({ symbol: 'SOUN', issuer: 'SoundHound AI, Inc.', securityType: 'Class A Common Stock', researchClass: RESEARCH_CLASSES.SPECULATIVE_GROWTH, group: WATCHLIST_GROUPS.LONG_TERM,
    providerIdentity: { exchange: 'NASDAQ', compatibleMics: ['XNMS'] } }),
  security({ symbol: 'RKLB', issuer: 'Rocket Lab Corporation', securityType: 'Common Stock', researchClass: RESEARCH_CLASSES.SPECULATIVE_GROWTH, group: WATCHLIST_GROUPS.LONG_TERM,
    providerIdentity: { exchange: 'NASDAQ', compatibleMics: ['XNCM'] } }),
  security({ symbol: 'BBAI', issuer: 'BigBear.ai Holdings, Inc.', securityType: 'Common Stock', researchClass: RESEARCH_CLASSES.SPECULATIVE_GROWTH, group: WATCHLIST_GROUPS.LONG_TERM,
    providerIdentity: { exchange: 'NYSE', compatibleMics: ['XNYS'] } }),
  security({ symbol: 'JOBY', issuer: 'Joby Aviation, Inc.', securityType: 'Common Stock', researchClass: RESEARCH_CLASSES.SPECULATIVE_GROWTH, group: WATCHLIST_GROUPS.LONG_TERM,
    providerIdentity: { exchange: 'NYSE', compatibleMics: ['XNYS'] } }),
  security({ symbol: 'ACHR', issuer: 'Archer Aviation Inc.', securityType: 'Class A Common Stock', researchClass: RESEARCH_CLASSES.SPECULATIVE_GROWTH, group: WATCHLIST_GROUPS.LONG_TERM,
    providerIdentity: { exchange: 'NYSE', compatibleMics: ['XNYS'] } }),
  security({ symbol: 'MSTR', issuer: 'Strategy Inc', securityType: 'Class A Common Stock', researchClass: RESEARCH_CLASSES.BITCOIN_LINKED, group: WATCHLIST_GROUPS.LONG_TERM,
    providerIdentity: { exchange: 'NASDAQ', compatibleMics: ['XNGS'] } }),
])

export const RESEARCH_ONLY_SECURITIES = Object.freeze([
  security({
    symbol: 'SPCX',
    issuer: 'Space Exploration Technologies Corp. (intended)',
    securityType: 'Class A Common Stock',
    researchClass: RESEARCH_CLASSES.RESEARCH_ONLY,
    group: 'research-only',
    marketDataEnabled: false,
    identityStatus: 'PENDING_REQUEST_RESPONSE_BINDING',
    reason: 'Bare-ticker acquisition is disabled until the provider request and response are bound to the intended Nasdaq issuer identity.',
  }),
])

export const WATCHLIST_SECURITIES = Object.freeze([...CORE_SECURITIES, ...LONG_TERM_SECURITIES])
export const WATCHLIST_ACQUISITION_LIMIT = 8

export function normalizeWatchlistGroup(value) {
  const normalized = String(value ?? WATCHLIST_GROUPS.CORE).trim().toLowerCase()
  return Object.values(WATCHLIST_GROUPS).includes(normalized) ? normalized : null
}

export function getWatchlistSecurities(group = WATCHLIST_GROUPS.CORE) {
  const normalized = normalizeWatchlistGroup(group)
  if (!normalized) return []
  return WATCHLIST_SECURITIES.filter((item) => item.group === normalized)
}

export function getWatchlistSecurity(symbol) {
  const normalized = String(symbol ?? '').trim().toUpperCase()
  return WATCHLIST_SECURITIES.find((item) => item.symbol === normalized)
    ?? RESEARCH_ONLY_SECURITIES.find((item) => item.symbol === normalized)
    ?? null
}

export function getProviderIdentity(symbol) {
  return getWatchlistSecurity(symbol)?.providerIdentity ?? null
}

export function getFundamentalIdentity(symbol) {
  return getWatchlistSecurity(symbol)?.fundamentalIdentity ?? null
}

export function isMarketDataBlockedSymbol(symbol) {
  const security = getWatchlistSecurity(symbol)
  return Boolean(security && security.marketDataEnabled === false)
}
