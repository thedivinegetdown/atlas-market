import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'
import { createWorkspaceDataService } from '../../lib/workspace/workspaceDataService.js'
import { normalizeWatchlistGroup } from '../../lib/market/longTermWatchlist.js'

export function createWatchlistRefreshHandler({ serviceFactory = createWorkspaceDataService, ...options } = {}) {
  const pending = new Map()
  return createOrganizationAuthenticatedApiHandler(async ({ body, query }) => {
    const group = normalizeWatchlistGroup(body.group)
    if (!group || Object.keys(query).length || Object.keys(body).some(key => !['organizationId', 'group'].includes(key))) {
      return { ok: false, statusCode: 400, error: { code: 'invalid_watchlist_refresh', message: 'Choose a supported Watchlist group.' } }
    }
    // The quotes are public instrument data. Only authenticated callers may acquire them.
    if (pending.has(group)) return pending.get(group)
    const request = serviceFactory().getWatchlist(group)
    pending.set(group, request)
    try { return await request } finally { pending.delete(group) }
  }, { allowedMethods: ['POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'watchlist-refresh', ...options })
}

export const handler = createWatchlistRefreshHandler()
