import { createDurableDiscoveryWorker } from './durableDiscoveryWorker.js'
import { readDiscoveryApproval } from './discoveryActivation.js'
import { broadMarketSnapshotAt } from '../research/broadMarketUniverse.js'
import { DISCOVERY_CYCLE_TARGETS } from './researchUniverse.js'

const blocked = () => ({ status: 'DISABLED' })

// Adapter for the dedicated single-use role. Never issue a direct query against
// application tables. The database independently binds the run, role, scope,
// lease, expiry and fixed SEC budget. The original worker remains authoritative
// for acquisition, research validation and lifecycle processing.
export async function runRestrictedDiscoveryPilot({ repository, env = process.env, clock = () => new Date().toISOString(), requestPage } = {}) {
  const approval = readDiscoveryApproval(env, Date.parse(clock()))
  const allowance = approval?.providerAllowance
  const runId = env.ATLAS_DISCOVERY_RUN_ID
  if (!repository?.connected || !approval || allowance.quotesPerMinute !== 0 || allowance.quotesPerDay !== 0
    || allowance.secPerMinute !== 2 || allowance.secPerDay !== 4 || env.ATLAS_LONG_TERM_MONITOR_APPROVAL
    || Date.parse(approval.expiresAt) - Date.parse(clock()) > 30 * 60_000
    || typeof runId !== 'string' || !/^[0-9a-f-]{36}$/i.test(runId)) return blocked()

  let claimToken = null
  const call = async (operation, args = {}) => {
    const result = await repository.query('SELECT atlas_discovery_private.pilot_call($1,$2,$3::jsonb) AS result',
      [runId, operation, { ...args, ...(claimToken ? { claimToken } : {}) }])
    return result.rows?.[0]?.result ?? null
  }
  const cacheKey = (batch, snapshot) => `discovery-page-v1:${batch.universe}:${batch.targets[0].symbol}:${snapshot}`
  const snapshot = broadMarketSnapshotAt(clock())
  const initial = DISCOVERY_CYCLE_TARGETS[0]
  const inspect = async () => {
    const grant = await call('inspect')
    return grant?.ready === true && grant.approvalReference === approval.reference
      && Date.parse(grant.expiresAt) === Date.parse(approval.expiresAt) && snapshot.status === 'DATED'
      && grant.cacheId === cacheKey({ universe: initial.universe, targets: [initial] }, snapshot.asOf)
  }
  if (!await inspect()) return blocked()
  const jobs = {
    ready: inspect,
    acquireGate: () => call('acquire'),
    gateCurrent: async token => (await call('gate_current', { token })) === true,
    releaseGate: token => call('release', { token }),
    async claim() {
      const claim = await call('claim')
      if (claim?.token) claimToken = claim.token
      return claim
    },
    isCurrent: async () => (await call('is_current')) === true,
    async checkpoint(claim, payload, _now, nextRunId = claim.run_id) {
      if (nextRunId !== claim.run_id || nextRunId !== runId || await call('checkpoint') !== true) return false
      claim.payload = payload
      return true
    },
    finish: async (_claim, { status, payload }) => (await call('finish', { status, payload })) === true,
    readCache: (batch, date) => call('read_cache', { cacheId: cacheKey(batch, date) }),
    saveCache: async (batch, date, page, expiresAt) => (await call('save_cache', { cacheId: cacheKey(batch, date), page, expiresAt })) === true,
  }
  const worker = createDurableDiscoveryWorker({ repository, env, clock, jobs, resolveAuthority: () => call('authority'),
    reserveProviderCapacity: async ({ maxQuoteRequests, maxSecRequests }) => ({ allowed: maxQuoteRequests === 0 && maxSecRequests === 2 && await call('reserve') === true }),
    recordCooldown: async seconds => (await call('cooldown', { seconds })) === true,
    ...(requestPage ? { requestPage } : {}),
  })
  return worker()
}
