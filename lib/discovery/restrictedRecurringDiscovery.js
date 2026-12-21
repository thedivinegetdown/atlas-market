import { createDurableDiscoveryWorker } from './durableDiscoveryWorker.js'
import { nextDiscoveryBatch } from './investmentDiscoveryCycle.js'
import { broadMarketSnapshotAt } from '../research/broadMarketUniverse.js'
import { DISCOVERY_CYCLE_TARGETS, DISCOVERY_CYCLE_PAGE_BUDGET } from './researchUniverse.js'
import { WEEKLY_DISCOVERY_WORK_MINUTES } from './recurringDiscoveryPolicy.js'
import { readWeeklyDiscoveryApproval } from './recurringDiscoveryActivation.js'

const RPC = 'SELECT atlas_discovery_private.recurring_call($1,$2,$3::jsonb) AS result'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const cacheKey = (batch, snapshot) => `discovery-page-v1:${batch.universe}:${batch.targets[0].symbol}:${snapshot}`

// Runs the existing one-page worker sequentially. The scoped database routine
// is authoritative for the grant, admission ledger, reservation and claim.
export async function runRestrictedRecurringDiscovery({ repository, env = process.env, clock = () => new Date().toISOString(),
  wait = delay, requestPage, workerFactory = createDurableDiscoveryWorker } = {}) {
  const start = Date.parse(clock())
  const approval = readWeeklyDiscoveryApproval(env, start)
  const snapshot = broadMarketSnapshotAt(clock())
  if (!repository?.connected || !approval || snapshot.status !== 'DATED') return { status: 'DISABLED' }
  let sessionToken, claimToken, batch, previousChanges, previousQualification
  let reservedAt = null
  let stopReason = null
  const call = async (operation, args = {}) => {
    const result = await repository.query(RPC, [approval.reference, operation,
      { ...args, ...(sessionToken ? { sessionToken } : {}), ...(claimToken ? { claimToken } : {}) }])
    return result.rows?.[0]?.result ?? null
  }
  const admission = await call('admit', { manifest: DISCOVERY_CYCLE_TARGETS, snapshot: snapshot.asOf, expiresAt: approval.expiresAt })
  if (!admission?.sessionToken || !Number.isFinite(Date.parse(admission.deadline))) return { status: 'NOT_ADMITTED' }
  sessionToken = admission.sessionToken
  const deadline = Math.min(start + WEEKLY_DISCOVERY_WORK_MINUTES * 60_000, Date.parse(admission.deadline))
  const jobs = {
    ready: async () => Boolean(await call('inspect')),
    acquireGate: () => call('acquire'),
    gateCurrent: async token => (await call('gate_current', { token })) === true,
    releaseGate: async token => { await call('release', { token }); claimToken = null },
    async claim() {
      const claim = await call('claim')
      if (!claim?.token) return null
      claimToken = claim.token
      batch = nextDiscoveryBatch(claim.payload.cycle.checked, 1)
      previousChanges = claim.payload.cycle.changes.length
      previousQualification = (claim.payload.cycle.qualificationChanges ?? []).length
      return claim
    },
    isCurrent: async () => (await call('is_current')) === true,
    async checkpoint(claim, payload, _now, nextRunId = claim.run_id) {
      if (nextRunId !== claim.run_id || await call('checkpoint') !== true) return false
      claim.payload = payload
      return true
    },
    async finish(_claim, { status, payload }) {
      const { cycle } = payload
      const target = batch?.targets[0]
      const accepted = target && cycle.checked.includes(target.symbol)
      const result = accepted ? cycle.results[batch.universe] : null
      const page = result ? { ...result, candidates: result.candidates.filter(candidate => candidate.symbol === target.symbol) } : null
      return await call('finish', { status, page, notice: cycle.notice,
        changes: cycle.changes.slice(previousChanges), qualificationChanges: (cycle.qualificationChanges ?? []).slice(previousQualification) }) === true
    },
    readCache: (targetBatch, date) => call('read_cache', { cacheId: cacheKey(targetBatch, date) }),
    saveCache: async (targetBatch, date, page, expiresAt) => (await call('save_cache', { cacheId: cacheKey(targetBatch, date), page, expiresAt })) === true,
  }
  const worker = workerFactory({ repository, env, clock, jobs, resolveAuthority: () => call('authority'),
    async reserveProviderCapacity({ maxQuoteRequests, maxSecRequests }) {
      const allowed = maxQuoteRequests === 0 && maxSecRequests === 2 && await call('reserve') === true
      if (allowed) reservedAt = Date.parse(clock())
      else stopReason = 'PROVIDER_BUDGET_PAUSED'
      return { allowed }
    },
    async recordCooldown(seconds) { stopReason = 'PROVIDER_PAUSED'; return await call('cooldown', { seconds }) === true },
    ...(requestPage ? { requestPage } : {}),
  })
  for (let index = 0; index < DISCOVERY_CYCLE_PAGE_BUDGET; index++) {
    const state = await call('inspect')
    if (!state || !readWeeklyDiscoveryApproval(env, Date.parse(clock()))) return { status: 'DISABLED' }
    if (!['queued', 'running', 'completed'].includes(state.status)) return { status: state.status === 'paused' ? 'PAUSED' : 'DISABLED' }
    const due = Date.parse(state.dueAt)
    if (!Number.isFinite(due)) return { status: 'FAILED' }
    const nextMinute = reservedAt == null ? 0 : (Math.floor(reservedAt / 60_000) + 1) * 60_000 + 250
    const readyAt = Math.max(Date.parse(clock()), due + 250, nextMinute)
    if (readyAt + 90_000 >= deadline) return { status: 'PARTIAL' }
    await wait(Math.max(0, readyAt - Date.parse(clock())))
    if (Date.parse(clock()) + 90_000 >= deadline) return { status: 'PARTIAL' }
    const outcome = await worker()
    if (stopReason) return { status: stopReason }
    if (outcome.status !== 'QUEUED') return { status: outcome.status }
  }
  return { status: 'PARTIAL' }
}
