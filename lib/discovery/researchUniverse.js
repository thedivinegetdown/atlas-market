import { FUND_RESEARCH_SYMBOLS } from '../research/fundEvidenceRegistry.js'
import { FUNDAMENTAL_ISSUERS, getFundamentalResearchIdentity } from '../research/fundamentalIssuerRegistry.js'
import { BROAD_MARKET_SYMBOLS } from '../research/broadMarketUniverse.js'

export const RESEARCH_SCREEN_BATCH_SIZE = 2
export const RESEARCH_SCREEN_SYMBOLS = Object.freeze([
  ...FUNDAMENTAL_ISSUERS.filter(({ symbol }) => getFundamentalResearchIdentity(symbol)).map(({ symbol }) => symbol),
  ...FUND_RESEARCH_SYMBOLS,
])

// The broad snapshot covers shared names; the supplemental list retains the
// other registered companies and funds without acquiring a shared issuer twice.
const broadSymbols = new Set(BROAD_MARKET_SYMBOLS)
export const DISCOVERY_CYCLE_TARGETS = Object.freeze([
  ...BROAD_MARKET_SYMBOLS.map((symbol, offset) => Object.freeze({ universe: 'top100', symbol, offset, maxSecRequests: 2 })),
  ...RESEARCH_SCREEN_SYMBOLS.flatMap((symbol, offset) => broadSymbols.has(symbol) ? [] : [Object.freeze({
    universe: 'registered', symbol, offset, maxSecRequests: FUND_RESEARCH_SYMBOLS.includes(symbol) ? 0 : 2,
  })]),
])
// One additional two-issuer reservation gives interrupted/rate-limited work
// limited headroom. No reservation is refunded on failure or reload.
export const DISCOVERY_CYCLE_SEC_BUDGET = DISCOVERY_CYCLE_TARGETS.reduce((total, target) => total + target.maxSecRequests, 0) + 4
export const DISCOVERY_CYCLE_PAGE_BUDGET = DISCOVERY_CYCLE_TARGETS.length + 2
export const DISCOVERY_PAGE_DELAY_MS = 2_000
