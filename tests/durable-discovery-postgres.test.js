import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import pg from 'pg'
import { randomUUID } from 'node:crypto'
import { runMigrations, MIGRATIONS } from '../lib/db/migrations.js'
import { createDurableDiscoveryRepository, DISCOVERY_MIGRATION } from '../lib/discovery/durableDiscoveryRepository.js'
import { createDurableDiscoveryWorker } from '../lib/discovery/durableDiscoveryWorker.js'
import { readDiscoveryApproval } from '../lib/discovery/discoveryActivation.js'
import { summarizeDiscoveryCycle } from '../lib/discovery/investmentDiscoveryCycle.js'
import { broadMarketSnapshotAt } from '../lib/research/broadMarketUniverse.js'
import { createLongTermMonitoringProviderBudget, recordLongTermSecCooldown } from '../lib/research/longTermMonitoringProviderBudget.js'

const url = process.env.ATLAS_DISCOVERY_TEST_DATABASE_URL
const START = Date.parse('2026-12-20T12:00:00Z')
const allowance = { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 220, secPerDay: 220 }
const env = { LIVE_BROKER_EXECUTION: 'NEVER', TRADING_MODE: 'paper', SEC_USER_AGENT: 'Atlas Test test@example.invalid',
  ATLAS_DISCOVERY_APPROVAL: JSON.stringify({ enabled: true, reference: 'isolated-test', expiresAt: '2026-12-21T12:00:00Z', providerAllowance: allowance }) }
const owner = { organizationId: 'discovery-org-a', userId: 'owner-a', teamWorkspaceId: null }
const other = { organizationId: 'discovery-org-b', userId: 'owner-b', teamWorkspaceId: null }
const authority = async scope => ({ tenantContext: scope, user: { id: scope.userId }, role: 'owner' })

function pageFor(batch, now) {
  const target = batch.targets[0]
  const candidate = { symbol: target.symbol, issuer: 'Synthetic issuer', stage: 'RESEARCH_QUALIFIED', sourceUrl: 'https://www.sec.gov/Archives/fixture',
    reasons: [], suitability: { label: 'Test issuer' }, riskSignals: [], quality: 'MEETS_INITIAL_CRITERIA',
    ...(target.universe === 'top100' ? { sourceRank: target.offset + 1, score: 4, comparisonIndustry: '35', cashExpenditureBasis: 'PPE_CASH_PURCHASES' } : {}),
    expiresAt: new Date(Date.parse(now) + 21600000).toISOString(), evidenceReusableUntil: new Date(Date.parse(now) + 21600000).toISOString(), valuationStatus: 'UNAVAILABLE' }
  return { universe: batch.universe, offset: batch.offset, candidates: [candidate], generatedAt: now, status: 'COMPLETE',
    universeSize: batch.universe === 'top100' ? 100 : 13, ...(batch.universe === 'top100' ? { snapshot: broadMarketSnapshotAt(now) } : {}),
    boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' },
    providerBudget: { maxSecRequests: batch.maxSecRequests, quoteRequests: 0 } }
}

describe.runIf(Boolean(url))('isolated PostgreSQL unattended discovery', () => {
  let pool, database, jobs, time
  const clock = () => new Date(time).toISOString()
  beforeAll(async () => {
    const parsed = new URL(url)
    if (parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/atlas_discovery_test' || parsed.username !== 'atlas_discovery_test') throw Error('Dedicated discovery database required')
    pool = new pg.Pool({ connectionString: url, allowExitOnIdle: true, max: 4 })
    database = { connected: true, query: (sql, params) => pool.query(sql, params), async transaction(fn) {
      const client = await pool.connect()
      try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result }
      catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    } }
    const result = await database.query('SELECT current_database() AS name, current_user AS owner')
    if (result.rows[0]?.name !== 'atlas_discovery_test' || result.rows[0]?.owner !== 'atlas_discovery_test') throw Error('Unexpected database')
    // Exercise the migration alongside the actual existing persistence schema.
    const migration = await runMigrations(database)
    expect(migration.ok).toBe(true)
    expect(MIGRATIONS.some(migration => migration.id === DISCOVERY_MIGRATION)).toBe(true)
    jobs = createDurableDiscoveryRepository({ database })
    expect(await jobs.ready()).toBe(true)
  }, 60_000)
  afterAll(async () => { await pool?.end() })
  beforeEach(async () => {
    time = START
    await database.query('DELETE FROM atlas_investment_discovery_runs')
    await database.query('DELETE FROM atlas_investment_discovery_provider_state')
    await database.query("DELETE FROM atlas_operator_actions WHERE id='long-term-monitor-provider-budget-v1'")
  })
  async function start(scope = owner, frequencyHours = null, maxSecRequests = 220) {
    return jobs.start({ scope, expectedRunId: null, runId: randomUUID(), approval: readDiscoveryApproval(env, time), now: clock(), maxSecRequests, frequencyHours, ownerConfirmed: true })
  }
  const worker = (options = {}) => createDurableDiscoveryWorker({ repository: database, jobs, env, clock,
    resolveAuthority: authority, requestPage: async batch => pageFor(batch, clock()), ...options })

  it('runs all 110 securities through independent private invocations; a second tenant uses the public cache without new reservations', async () => {
    await start(owner, 6)
    const requestPage = vi.fn(async batch => pageFor(batch, clock()))
    for (let i = 0; i < 110; i += 1) { const result = await worker({ requestPage })(); expect(result.status).toBe(i === 109 ? 'COMPLETED' : 'QUEUED'); time += 2001 }
    const completed = await jobs.get(owner)
    expect(completed.status).toBe('completed')
    expect(completed.cycle).toMatchObject({ pages: 110, reservedSec: 216 })
    expect(summarizeDiscoveryCycle(completed.cycle, time)).toMatchObject({ screened: 110, broadScreened: 100, researchQualified: 110 })
    expect(requestPage).toHaveBeenCalledTimes(110)
    expect(await jobs.get(other)).toBeNull()
    await start(other)
    for (let i = 0; i < 110; i += 1) { await worker({ requestPage })(); time += 2001 }
    const cached = await jobs.get(other)
    expect(cached.status).toBe('completed')
    expect(cached.cycle.reservedSec).toBe(0)
    expect(requestPage).toHaveBeenCalledTimes(110)
    expect((await jobs.control({ scope: owner, runId: completed.runId, operation: 'pause', now: clock() })).status).toBe('paused')
    time = Date.parse(completed.dueAt) + 1
    expect((await worker({ requestPage })()).status).toBe('IDLE')
    expect((await jobs.control({ scope: owner, runId: completed.runId, operation: 'resume', now: clock(), approval: readDiscoveryApproval(env, time) })).status).toBe('completed')
    time += 2001
    expect((await worker({ requestPage })()).status).toBe('QUEUED')
    const recurring = await jobs.get(owner)
    expect(recurring.runId).not.toBe(completed.runId)
    expect(recurring.cycle.checked).toContain('AAPL')
    expect(requestPage).toHaveBeenCalledTimes(111)
  }, 60_000)

  it('claims concurrently only once; cancels an in-flight page without committing it or exposing a lease token', async () => {
    const initial = await start()
    let release, entered
    const began = new Promise(resolve => { entered = resolve })
    const requestPage = vi.fn(batch => new Promise(resolve => { release = () => resolve(pageFor(batch, clock())); entered() }))
    const first = worker({ requestPage })()
    await began
    expect(await worker({ requestPage })()).toEqual({ status: 'BUSY' })
    const running = await jobs.get(owner)
    expect(running.cycle.reservedSec).toBe(2)
    expect(JSON.stringify(running)).not.toContain('claim_token')
    expect(await jobs.control({ scope: other, runId: initial.runId, operation: 'cancel', now: clock() })).toBeNull()
    await jobs.control({ scope: owner, runId: initial.runId, operation: 'cancel', now: clock() })
    release()
    expect((await first).status).toBe('CLAIM_LOST')
    expect((await jobs.get(owner)).status).toBe('cancelled')
    expect((await jobs.get(owner)).cycle.checked).toEqual([])
    expect(requestPage).toHaveBeenCalledOnce()
  })

  it('reclaims an expired worker after interruption and never refunds its prior reservation', async () => {
    await start()
    const gate = await jobs.acquireGate(clock())
    const claim = await jobs.claim(clock())
    expect(gate).toBeTruthy()
    expect(await jobs.checkpoint(claim, { ...claim.payload, cycle: { ...claim.payload.cycle, reservedSec: 2, pages: 1, inFlight: true } }, clock())).toBe(true)
    expect(await worker()()).toEqual({ status: 'BUSY' })
    time += 91_000
    expect((await worker()()).status).toBe('QUEUED')
    const recovered = await jobs.get(owner)
    expect(recovered.cycle).toMatchObject({ checked: ['AAPL'], reservedSec: 4, pages: 2 })
    expect(await jobs.finish(claim, { status: 'completed', payload: claim.payload, dueAt: clock(), now: clock() })).toBe(false)
  })

  it('preserves a paused recurring job, rejects revoked authority and enforces deployment-wide budgets and cooldowns', async () => {
    const initial = await start(owner, 24)
    expect((await jobs.control({ scope: owner, runId: initial.runId, operation: 'pause', now: clock() })).status).toBe('paused')
    expect((await worker()()).status).toBe('IDLE')
    await jobs.control({ scope: owner, runId: initial.runId, operation: 'resume', now: clock(), approval: readDiscoveryApproval(env, time) })
    time += 2001
    const request = vi.fn(batch => pageFor(batch, clock()))
    expect((await worker({ requestPage: request, resolveAuthority: async () => null })()).status).toBe('DISABLED')
    expect(request).not.toHaveBeenCalled()
    const reserve = createLongTermMonitoringProviderBudget({ database, allowance: { ...allowance, secPerMinute: 2, secPerDay: 4 } })
    expect(await reserve({ maxSecRequests: 2, maxQuoteRequests: 0 })).toEqual({ allowed: true })
    expect(await reserve({ maxSecRequests: 2, maxQuoteRequests: 0 })).toEqual({ allowed: false })
    expect(await recordLongTermSecCooldown(database, 120)).toBe(true)
    const differing = createLongTermMonitoringProviderBudget({ database, allowance })
    expect(await differing({ maxSecRequests: 2, maxQuoteRequests: 0 })).toEqual({ allowed: false })
    expect(await worker({ env: { ...env, ATLAS_DISCOVERY_APPROVAL: '' } })()).toEqual({ status: 'DISABLED' })
  })

  it('records a real shared provider cooldown before another worker may acquire evidence', async () => {
    await start()
    const request = vi.fn(batch => ({ ...pageFor(batch, clock()), candidates: [], status: 'PROVIDER_PAUSED', nextOffset: batch.offset, retryAfterSeconds: 120 }))
    expect((await worker({ requestPage: request })()).status).toBe('QUEUED')
    const paused = await jobs.get(owner)
    expect(paused.cycle).toMatchObject({ reservedSec: 2, checked: [] })
    expect(paused.dueAt).toBe(new Date(START + 120000).toISOString())
    expect((await worker({ requestPage: request })()).status).toBe('BUSY')
    const reserve = createLongTermMonitoringProviderBudget({ database, allowance })
    expect(await reserve({ maxSecRequests: 2, maxQuoteRequests: 0 })).toEqual({ allowed: false })
    expect(request).toHaveBeenCalledOnce()
  })

  it('withholds the in-flight result when authorization expires during acquisition', async () => {
    const shortEnv = { ...env, ATLAS_DISCOVERY_APPROVAL: JSON.stringify({ enabled: true, reference: 'short', expiresAt: new Date(START + 5000).toISOString(), providerAllowance: allowance }) }
    await jobs.start({ scope: owner, expectedRunId: null, runId: randomUUID(), approval: readDiscoveryApproval(shortEnv, time), now: clock(), maxSecRequests: 220, frequencyHours: null, ownerConfirmed: true })
    const requestPage = vi.fn(batch => { time += 6000; return pageFor(batch, clock()) })
    expect((await worker({ env: shortEnv, requestPage })()).status).toBe('DISABLED')
    expect(await jobs.get(owner)).toMatchObject({ status: 'disabled', cycle: { checked: [], reservedSec: 2 } })
    expect(requestPage).toHaveBeenCalledOnce()
  })
})
