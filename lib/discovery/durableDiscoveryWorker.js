import { randomUUID } from 'node:crypto'
import { broadMarketSnapshotAt } from '../research/broadMarketUniverse.js'
import { createFundamentalEvidenceService } from '../research/fundamentalEvidenceService.js'
import { createBroadMarketScreen, screenInvestmentResearch } from './investmentResearchScreen.js'
import { acceptedDiscoveryPage, mergeDiscoveryPage, newDiscoveryCycle, nextDiscoveryBatch } from './investmentDiscoveryCycle.js'
import { DISCOVERY_CYCLE_PAGE_BUDGET, DISCOVERY_PAGE_DELAY_MS } from './researchUniverse.js'
import { createDurableDiscoveryRepository } from './durableDiscoveryRepository.js'
import { createDiscoveryAuthorityResolver, readDiscoveryApproval } from './discoveryActivation.js'
import { createLongTermMonitoringProviderBudget, recordLongTermSecCooldown } from '../research/longTermMonitoringProviderBudget.js'

const delayUntil = (now, ms) => new Date(Date.parse(now) + ms).toISOString()
const providerPause = 60_000

// At most one issuer or fund per private invocation. This leaves the existing
// bounded SEC client timeouts and the lease sufficient even on a cold host.
export function createDurableDiscoveryWorker({ repository, env = process.env, clock = () => new Date().toISOString(),
  jobs = createDurableDiscoveryRepository({ database: repository }), resolveAuthority = createDiscoveryAuthorityResolver({ repository, env, clock }),
  fundamentalService = createFundamentalEvidenceService({ clock }), reserveProviderCapacity, recordCooldown,
  requestPage } = {}) {
  const broad = createBroadMarketScreen({ fundamentalService, clock })
  const acquirePage = requestPage ?? (batch => batch.universe === 'top100' ? broad(batch.offset, 1)
    : screenInvestmentResearch({ offset: batch.offset, limit: 1, fundamentalService, now: clock(), clock }))
  return async () => {
    const approval = readDiscoveryApproval(env, Date.parse(clock()))
    if (!approval) return { status: 'DISABLED' }
    if (!await jobs.ready()) return { status: 'PERSISTENCE_UNAVAILABLE' }
    const reserve = reserveProviderCapacity ?? createLongTermMonitoringProviderBudget({ database: repository, allowance: approval.providerAllowance })
    if (!reserve) return { status: 'DISABLED' }
    const gate = await jobs.acquireGate(clock())
    if (!gate) return { status: 'BUSY' }
    let cooldownUntil = null
    let claim
    try {
      claim = await jobs.claim(clock())
      if (!claim) return { status: 'IDLE' }
      let payload = claim.payload
      const authorized = async () => {
        const current = readDiscoveryApproval(env, Date.parse(clock()))
        if (claim.payload?.ownerConfirmed !== true || !current || current.reference !== claim.approval_ref || current.reference !== approval.reference
          || Object.keys(approval.providerAllowance).some(key => approval.providerAllowance[key] !== current.providerAllowance[key])
          || !(Date.parse(claim.authorization_expires_at) > Date.parse(clock())) || !await jobs.gateCurrent(gate, clock())
          || !await jobs.isCurrent(claim, clock())) return false
        const identity = await resolveAuthority(claim.scope)
        return identity?.user?.id === claim.scope.userId && identity.tenantContext?.organizationId === claim.scope.organizationId
          && identity.tenantContext?.teamWorkspaceId == null && ['owner', 'admin'].includes(identity.role)
          && readDiscoveryApproval(env, Date.parse(clock()))?.reference === approval.reference
          && await jobs.gateCurrent(gate, clock()) && await jobs.isCurrent(claim, clock())
      }
      const finish = async (status, notice, dueAt = clock(), requireAuthorization = true) => {
        payload = { ...payload, schedule: status === 'disabled' ? { ...payload.schedule, enabled: false } : payload.schedule, cycle: { ...payload.cycle, notice, updatedAt: Date.parse(clock()), inFlight: false } }
        return await jobs.finish(claim, { status, payload, dueAt, now: clock(), requireAuthorization }) ? { status: status.toUpperCase() } : { status: 'CLAIM_LOST' }
      }
      if (!await authorized()) return await finish('disabled', 'Discovery authorization expired or was withdrawn.', clock(), false)
      const snapshot = broadMarketSnapshotAt(clock())
      if (snapshot.status !== 'DATED') return await finish('paused', 'The dated research universe requires an authoritative refresh.')
      if (claim.previous_status === 'completed') {
        payload = { ...payload, cycle: newDiscoveryCycle(payload.cycle.results, Date.parse(clock())) }
        if (!await jobs.checkpoint(claim, payload, clock(), randomUUID())) return { status: 'CLAIM_LOST' }
      }
      const batch = nextDiscoveryBatch(payload.cycle.checked, 1)
      const complete = () => finish('completed', 'Discovery cycle complete.', payload.schedule.enabled
        ? delayUntil(clock(), payload.schedule.frequencyHours * 3_600_000) : clock())
      if (!batch) return await complete()
      if (payload.cycle.pages >= DISCOVERY_CYCLE_PAGE_BUDGET) return await finish('failed', 'Cycle page allowance reached. Start a new Owner-confirmed cycle to reuse current evidence.')
      const cached = await jobs.readCache(batch, snapshot.asOf, clock())
      let page
      if (cached) {
        try {
          const candidate = cached.candidates?.[0]
          if (Date.parse(candidate?.evidenceReusableUntil) > Date.parse(clock())) page = acceptedDiscoveryPage({ ...cached,
            providerBudget: { cacheHits: 1, issuerAcquisitions: 0, maxSecRequests: 0, quoteRequests: 0 } }, batch, Date.parse(clock()))
        } catch { /* Invalidate malformed or incompatible cached evidence. */ }
      }
      const demand = page ? 0 : batch.maxSecRequests
      if (payload.cycle.reservedSec + demand > payload.maxSecRequests) return await finish('failed', 'Cycle SEC allowance reached. Current research is retained.')
      if (demand && !(await reserve({ maxQuoteRequests: 0, maxSecRequests: demand }))?.allowed) {
        return await finish('queued', 'Waiting for shared provider capacity or SEC cooldown.', delayUntil(clock(), providerPause))
      }
      payload = { ...payload, cycle: { ...payload.cycle, pages: payload.cycle.pages + 1,
        reservedSec: payload.cycle.reservedSec + demand, inFlight: true } }
      if (!await jobs.checkpoint(claim, payload, clock())) return { status: 'CLAIM_LOST' }
      if (!await authorized()) return await finish('disabled', 'Discovery authority is no longer current.', clock(), false)
      if (!page) {
        page = acceptedDiscoveryPage(await acquirePage(batch), batch, Date.parse(clock()))
        if (page.status === 'PROVIDER_PAUSED') {
          const seconds = Math.max(60, page.retryAfterSeconds)
          cooldownUntil = delayUntil(clock(), seconds * 1000)
          const recorded = await (recordCooldown ?? (seconds => recordLongTermSecCooldown(repository, seconds)))(seconds)
          if (!recorded) return await finish('failed', 'SEC cooldown could not be recorded. No retry was attempted.', cooldownUntil, false)
        }
        const point = page.candidates[0]
        if (page.status === 'COMPLETE' && Date.parse(point?.evidenceReusableUntil) > Date.parse(clock())) {
          await jobs.saveCache(batch, snapshot.asOf, page, point.evidenceReusableUntil, gate, clock())
        }
      }
      if (!await authorized()) return await finish('disabled', 'Discovery authority is no longer current.', clock(), false)
      payload = { ...payload, cycle: mergeDiscoveryPage(payload.cycle, page, Date.parse(clock())) }
      if (page.status === 'REFRESH_REQUIRED') return await finish('paused', 'The dated research universe requires an authoritative refresh.')
      if (page.status === 'PROVIDER_PAUSED') return await finish('queued', 'Waiting for shared SEC cooldown.', cooldownUntil)
      if (!nextDiscoveryBatch(payload.cycle.checked, 1)) return await complete()
      return await finish('queued', 'Screening progress saved.', delayUntil(clock(), DISCOVERY_PAGE_DELAY_MS))
    } catch {
      if (claim) {
        const payload = { ...claim.payload, cycle: { ...claim.payload.cycle, inFlight: false, notice: 'Screening failed safely. No automatic retry was attempted.' } }
        try { await jobs.finish(claim, { status: 'failed', payload, dueAt: clock(), now: clock(), requireAuthorization: false }) } catch { /* Expired lease permits bounded recovery. */ }
      }
      return { status: 'FAILED' }
    } finally {
      await jobs.releaseGate(gate, clock(), cooldownUntil ?? delayUntil(clock(), DISCOVERY_PAGE_DELAY_MS))
    }
  }
}
