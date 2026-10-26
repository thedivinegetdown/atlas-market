import { createApiHandler } from './_shared/api.js'
import { normalizeWatchlistGroup } from '../../lib/market/longTermWatchlist.js'

export const handler = createApiHandler(({ service, query }) => {
  const allowed = ['group', 'organizationId', 'accountId']
  if (Object.keys(query).some((key) => !allowed.includes(key))) {
    return { ok: false, statusCode: 400, error: { code: 'unsupported_watchlist_parameters', message: 'unsupported watchlist parameters' } }
  }
  const group = normalizeWatchlistGroup(query.group)
  if (!group) return { ok: false, statusCode: 400, error: { code: 'invalid_watchlist_group', message: 'watchlist group is invalid' } }
  return service.getWatchlist(group)
})
