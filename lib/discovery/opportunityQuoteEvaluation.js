import { WATCHLIST_ACQUISITION_LIMIT } from '../market/longTermWatchlist.js'
import { markFromCache, selectPriceableResearch } from './investmentOpportunityBriefing.js'

export const OPPORTUNITY_QUOTE_LIMIT = 5
const prioritySymbols = ['AAPL', 'AMAT', 'TXN', 'KLAC', 'COST']
const priority = ({ candidate }) => {
  const index = prioritySymbols.indexOf(candidate.symbol)
  return index === -1 ? prioritySymbols.length : index
}

// Public quotes may be reused within a warm instance. The caller's own
// financial evidence is required and checked separately on every request.
export function createOpportunityQuoteEvaluation({ marketDataService, clock }) {
  const cache = new Map()
  let pauseUntil = 0
  return async ({ results, reserve }) => {
    const startedAt = Date.parse(clock())
    const eligible = selectPriceableResearch(results, startedAt)
    const chosen = [...eligible].sort((left, right) => priority(left) - priority(right)).slice(0, OPPORTUNITY_QUOTE_LIMIT)
    const fits = ({ candidate, valuation }, quote, at) => quote?.marketOpen === true && quote.provenance?.provider === 'twelvedata'
      && quote.provenance.sourceTimestampStatus === 'VALID' && Boolean(markFromCache(candidate, valuation, quote, at))
    const missing = chosen.filter(item => !fits(item, cache.get(item.candidate.symbol), startedAt))
    const accounting = { plannedSymbols: missing.map(({ candidate }) => candidate.symbol), reservedCredits: 0,
      submittedRequests: 0, confirmedCredits: null, providerReportedWindowUsed: null }
    let issue = null
    if (missing.length && startedAt < pauseUntil) issue = 'PROVIDER_PAUSED'
    else if (missing.length) {
      const symbols = missing.map(({ candidate }) => candidate.symbol)
      if (!await reserve(symbols.length, WATCHLIST_ACQUISITION_LIMIT)) issue = 'SHARED_BUDGET_UNAVAILABLE'
      else {
        const quoteIdentities = Object.fromEntries(missing.map(({ candidate, identity }) => [candidate.symbol, identity]))
        const response = await marketDataService.getQuotes(symbols, { quoteIdentities, strictResearchQuotes: true })
        Object.assign(accounting, response?.usage)
        if (!response?.ok || response.rateLimited) {
          const limited = response?.rateLimited || response?.marketDataIssue?.classification === 'RATE_LIMITED'
          issue = limited ? 'PROVIDER_PAUSED' : 'QUOTES_UNAVAILABLE'
          if (limited) pauseUntil = Date.parse(clock()) + 1000 * Math.max(1, response.marketDataIssue?.retryAfterSeconds ?? 60)
        }
        for (const item of missing) {
          const symbol = item.candidate.symbol
          const matches = (response?.data ?? []).filter(quote => quote.symbol === symbol)
          if (matches.length === 1 && fits(item, matches[0], Date.parse(clock()))) cache.set(symbol, matches[0])
        }
      }
    }
    const now = Date.parse(clock())
    const currentSymbols = new Set(selectPriceableResearch(results, now).map(({ candidate }) => candidate.symbol))
    const quotes = chosen.flatMap(item => {
      const quote = cache.get(item.candidate.symbol)
      return currentSymbols.has(item.candidate.symbol) && fits(item, quote, now) ? [quote] : []
    })
    return { quotes, accounting, issue, eligible: eligible.map(({ candidate }) => candidate.symbol),
      evaluated: chosen.map(({ candidate }) => candidate.symbol) }
  }
}
