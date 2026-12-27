import { createApiHandler } from './_shared/api.js'
import { getWatchlistSecurities, normalizeWatchlistGroup, RESEARCH_ONLY_SECURITIES } from '../../lib/market/longTermWatchlist.js'

export const handler = createApiHandler(({ query }) => {
  const allowed = ['group', 'organizationId', 'accountId']
  if (Object.keys(query).some((key) => !allowed.includes(key))) {
    return { ok: false, statusCode: 400, error: { code: 'unsupported_watchlist_parameters', message: 'unsupported watchlist parameters' } }
  }
  const group = normalizeWatchlistGroup(query.group)
  if (!group) return { ok: false, statusCode: 400, error: { code: 'invalid_watchlist_group', message: 'watchlist group is invalid' } }
  return { paperTrading: true, group, securities: getWatchlistSecurities(group), researchOnly: RESEARCH_ONLY_SECURITIES,
    quotes: [], acquisition: { mode: 'PASSIVE', plannedSymbols: [] } }
})
