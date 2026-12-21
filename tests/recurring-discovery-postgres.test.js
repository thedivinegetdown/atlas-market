import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import pg from 'pg'
import { randomUUID } from 'node:crypto'
import { runMigrations } from '../lib/db/migrations.js'
import { createDurableDiscoveryRepository } from '../lib/discovery/durableDiscoveryRepository.js'
import { runRestrictedRecurringDiscovery } from '../lib/discovery/restrictedRecurringDiscovery.js'
import { DISCOVERY_CYCLE_TARGETS } from '../lib/discovery/researchUniverse.js'
import { broadMarketSnapshotAt } from '../lib/research/broadMarketUniverse.js'
import { summarizeDiscoveryCycle } from '../lib/discovery/investmentDiscoveryCycle.js'
import { createLongTermMonitoringProviderBudget, recordLongTermSecCooldown } from '../lib/research/longTermMonitoringProviderBudget.js'

const url = process.env.ATLAS_RECURRING_DISCOVERY_TEST_DATABASE_URL
const scope = { organizationId: 'recurring-fixture-a', userId: 'netlify-identity:recurring-fixture-a', teamWorkspaceId: null }
const other = { organizationId: 'recurring-fixture-b', userId: 'netlify-identity:recurring-fixture-b', teamWorkspaceId: null }
const allowance = { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 2, secPerDay: 220 }
function adapter(pool) {
  return { connected: true, query: (...args) => pool.query(...args), async transaction(fn) {
    const client = await pool.connect()
    try { await client.query('BEGIN'); const r = await fn(client); await client.query('COMMIT'); return r }
    catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
  } }
}

function pageFor(batch) {
  const now = new Date().toISOString()
  const target = batch.targets[0]
  const candidate = { symbol: target.symbol, issuer: 'Synthetic public issuer', stage: target.offset === 4 ? 'SCREENED' : 'RESEARCH_QUALIFIED',
    sourceUrl: 'https://www.sec.gov/Archives/fixture', reasons: target.offset === 4 ? ['Missing compatible statements'] : [],
    expiresAt: new Date(Date.now() + 4 * 3600000).toISOString(), evidenceReusableUntil: new Date(Date.now() + 4 * 3600000).toISOString(),
    valuationStatus: 'UNAVAILABLE', ...(target.universe === 'top100' ? { sourceRank: target.offset + 1 } : {}) }
  return { universe: target.universe, offset: target.offset, generatedAt: now, status: 'COMPLETE', candidates: [candidate],
    ...(target.universe === 'top100' ? { snapshot: broadMarketSnapshotAt(now) } : {}),
    boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' },
    providerBudget: { maxSecRequests: batch.maxSecRequests, quoteRequests: 0 } }
}

describe.runIf(Boolean(url))('recurring restricted access against isolated PostgreSQL', () => {
  let pool, runnerPool, admin, runner, jobs, env, expiry, jobId, runId, snapshot, syntheticTime
  const clock = () => new Date(syntheticTime).toISOString()
  beforeAll(async () => {
    const parsed = new URL(url)
    if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55311' || parsed.pathname !== '/atlas_recurring_test' || parsed.username !== 'atlas_recurring_test') throw Error('Dedicated recurring discovery database required')
    pool = new pg.Pool({ connectionString: url, max: 4, allowExitOnIdle: true })
    admin = adapter(pool)
    expect((await admin.query('SELECT current_database() AS db,current_user AS role')).rows[0]).toEqual({ db: 'atlas_recurring_test', role: 'atlas_recurring_test' })
    expect((await runMigrations(admin)).ok).toBe(true)
    expect((await runMigrations(admin)).applied).toEqual([])
    await admin.query('ALTER ROLE atlas_discovery_recurring LOGIN')
    parsed.username = 'atlas_discovery_recurring'
    runnerPool = new pg.Pool({ connectionString: parsed.toString(), max: 2, allowExitOnIdle: true })
    runner = adapter(runnerPool)
    jobs = createDurableDiscoveryRepository({ database: admin })
    expect(await jobs.readyRecurring()).toBe(true)
  }, 60_000)
  afterAll(async () => { await runnerPool?.end(); await pool?.end() })
  beforeEach(async () => {
    syntheticTime = Date.now()
    await admin.query('DELETE FROM atlas_discovery_private.recurring_execution')
    await admin.query('DELETE FROM atlas_discovery_private.recurring_authorization')
    await admin.query('DELETE FROM atlas_investment_discovery_runs')
    await admin.query('DELETE FROM atlas_investment_discovery_provider_state')
    await admin.query("DELETE FROM atlas_enterprise_audit_records WHERE category='discovery-sec-budget-approval' AND organization_id=$1", [scope.organizationId])
    await admin.query("DELETE FROM atlas_operator_actions WHERE id IN ('long-term-monitor-provider-budget-v1','recurring-financial-fixture')")
    await admin.query("INSERT INTO atlas_operator_actions(id,status,severity,payload) VALUES('recurring-financial-fixture','active','information','{\"private\":true}')")
    for (const tenant of [scope, other]) {
      await admin.query("INSERT INTO atlas_users(id,provider,provider_subject,role) VALUES($1,'netlify-identity',$2,'owner') ON CONFLICT(id) DO UPDATE SET role='owner'", [tenant.userId, tenant.userId.split(':')[1]])
      await admin.query("INSERT INTO atlas_organizations(id,name,status) VALUES($1,$1,'active') ON CONFLICT(id) DO UPDATE SET status='active'", [tenant.organizationId])
      await admin.query("INSERT INTO atlas_organization_memberships(id,organization_id,user_id,role,status) VALUES($1,$2,$3,'owner','active') ON CONFLICT(id) DO UPDATE SET status='active',revoked_at=NULL", [tenant.organizationId, tenant.organizationId, tenant.userId])
    }
    expiry = new Date(Date.now() + 10 * 86_400_000).toISOString()
    const approval = { reference: 'recurring-fixture', expiresAt: expiry }
    runId = randomUUID()
    for (const tenant of [scope, other]) expect(await jobs.start({ scope: tenant, expectedRunId: null, runId: tenant === scope ? runId : randomUUID(), approval,
      now: clock(), maxSecRequests: 220, frequencyHours: 156, ownerConfirmed: true })).toBeTruthy()
    jobId = (await admin.query('SELECT id FROM atlas_investment_discovery_runs WHERE run_id=$1', [runId])).rows[0].id
    snapshot = broadMarketSnapshotAt(clock())
    await admin.query(`INSERT INTO atlas_discovery_private.recurring_authorization(job_id,run_id,organization_id,user_id,approval_ref,snapshot_date,manifest,expires_at,
      capacity_month,capacity_verified_at,available_runner_minutes,available_neon_cu_hours,available_neon_transfer_mb,available_neon_storage_mb)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,date_trunc('month',statement_timestamp() AT TIME ZONE 'America/New_York')::date,statement_timestamp(),600,21,1750,100)`,
      [jobId, runId, scope.organizationId, scope.userId, approval.reference, snapshot.asOf, JSON.stringify(DISCOVERY_CYCLE_TARGETS), expiry])
    env = { LIVE_BROKER_EXECUTION: 'NEVER', TRADING_MODE: 'paper', SEC_USER_AGENT: 'Atlas Test test@example.invalid',
      ATLAS_DISCOVERY_APPROVAL: JSON.stringify({ ...approval, enabled: true, weeklyRecurring: true, providerAllowance: allowance }) }
  })
  const rpc = async (operation, args = {}, reference = 'recurring-fixture') => (await runner.query('SELECT atlas_discovery_private.recurring_call($1,$2,$3::jsonb) AS result', [reference, operation, args])).rows[0].result
  const admissionArgs = () => ({ manifest: DISCOVERY_CYCLE_TARGETS, snapshot: snapshot.asOf, expiresAt: expiry })
  const approveBudget = (overrides={}) => jobs.authorizeSecBudget({ scope, runId, approval:{reference:'recurring-fixture',expiresAt:expiry,providerAllowance:allowance},maxSecRequests:220,ownerConfirmed:true,...overrides })
  const budgetRow = async () => (await admin.query("SELECT payload FROM atlas_operator_actions WHERE id='long-term-monitor-provider-budget-v1'")).rows[0]?.payload
  const seedPilotReservation = async () => {
    const reserve = createLongTermMonitoringProviderBudget({database:admin,allowance:{...allowance,secPerDay:4}})
    expect(await reserve({maxQuoteRequests:0,maxSecRequests:2})).toEqual({allowed:true})
  }

  // Simulate passage of time in the dedicated test cluster, not in the worker:
  // provider reservations still execute the actual SQL and retain the daily total.
  async function fastForward(ms) {
    syntheticTime += ms
    await admin.query("UPDATE atlas_investment_discovery_runs SET due_at=statement_timestamp()-interval '1 second' WHERE id=$1 AND status='queued'", [jobId])
    await admin.query("UPDATE atlas_investment_discovery_provider_state SET expires_at=statement_timestamp()-interval '1 second' WHERE id='discovery-worker-gate-v1' AND claim_token IS NULL")
    await admin.query("UPDATE atlas_operator_actions SET payload=jsonb_set(payload,'{minute}',to_jsonb(floor(extract(epoch FROM statement_timestamp())/60)::bigint-1)) WHERE id='long-term-monitor-provider-budget-v1'")
  }
  const run = (overrides = {}) => runRestrictedRecurringDiscovery({ repository: runner, env, clock, wait: fastForward, requestPage: async batch => pageFor(batch), ...overrides })

  it('rejects direct access, wrong grants, unauthorized manifests and pre-claim operations', async () => {
    for (const sql of ['SELECT * FROM atlas_operator_actions', 'SELECT * FROM atlas_users', 'SELECT * FROM atlas_investment_discovery_runs',
      'SELECT * FROM atlas_discovery_private.recurring_authorization', 'SELECT * FROM atlas_discovery_private.recurring_execution',
      "SELECT atlas_discovery_private.pilot_call('x','inspect','{}')", 'CREATE TABLE public.forbidden_recurring(id int)', 'SET ROLE atlas_recurring_test']) {
      await expect(runner.query(sql)).rejects.toMatchObject({ code: '42501' })
    }
    expect(await rpc('admit', admissionArgs(), 'wrong')).toBeNull()
    expect(await rpc('admit', { ...admissionArgs(), manifest: [] })).toBeNull()
    expect(await rpc('reserve')).toBeNull()
    expect(await rpc('finish', { status: 'completed' })).toBeNull()
    expect(await jobs.weeklyAuthorization(other, runId, clock())).toBe(false)
  })

  it('atomically approves a same-day increase once and keeps every prior request and outstanding minute reservation', async () => {
    await seedPilotReservation()
    // Keep even a rate-limit cooldown intact during the allowance adjustment.
    expect(await recordLongTermSecCooldown(admin,120)).toBe(true)
    const before=await budgetRow()
    expect(before).toMatchObject({limits:[0,2,0,4],minuteSec:2,daySec:2,dayQuotes:0})
    await expect(runner.query("UPDATE public.atlas_operator_actions SET payload=jsonb_set(payload,'{limits,3}','220') WHERE id='long-term-monitor-provider-budget-v1'")).rejects.toMatchObject({code:'42501'})
    await expect(runner.query('SELECT * FROM public.atlas_enterprise_audit_records')).rejects.toMatchObject({code:'42501'})
    expect(await rpc('authorize-sec-budget',{maxSecRequests:220})).toBeNull()
    expect(await approveBudget({scope:other})).toBeNull()
    expect(await approveBudget({ownerConfirmed:false})).toBeNull()
    expect(await approveBudget({maxSecRequests:221})).toBeNull()
    expect(await approveBudget({approval:{reference:'wrong',expiresAt:expiry,providerAllowance:allowance}})).toBeNull()
    const results=await Promise.all([approveBudget(),approveBudget()])
    expect(results.map(result=>result.status).sort()).toEqual(['ALREADY_AUTHORIZED','INCREASED'])
    expect(await budgetRow()).toEqual({...before,limits:[0,2,0,220]})
    const audits=(await admin.query("SELECT organization_id,user_id,payload FROM atlas_enterprise_audit_records WHERE category='discovery-sec-budget-approval' AND organization_id=$1",[scope.organizationId])).rows
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({organization_id:scope.organizationId,user_id:scope.userId,payload:{runId,previousSecPerDay:4,approvedSecPerDay:220,reservedSec:2,liveOrders:false}})
    const reserve = createLongTermMonitoringProviderBudget({database:admin,allowance})
    expect(await reserve({maxQuoteRequests:0,maxSecRequests:2})).toEqual({allowed:false})
    expect(await budgetRow()).toEqual({...before,limits:[0,2,0,220]})
  })

  it('withholds an increase for expired, withdrawn, unqualified or conflicting grants', async () => {
    await seedPilotReservation()
    const before=await budgetRow()
    await admin.query("UPDATE atlas_discovery_private.recurring_authorization SET capacity_month=capacity_month-interval '1 month'")
    expect(await approveBudget()).toBeNull()
    await admin.query("UPDATE atlas_discovery_private.recurring_authorization SET capacity_month=date_trunc('month',statement_timestamp() AT TIME ZONE 'America/New_York')::date")
    await admin.query("UPDATE atlas_organization_memberships SET role='admin' WHERE organization_id=$1 AND user_id=$2",[scope.organizationId,scope.userId])
    expect(await approveBudget()).toBeNull()
    await admin.query("UPDATE atlas_organization_memberships SET role='owner' WHERE organization_id=$1 AND user_id=$2",[scope.organizationId,scope.userId])
    await admin.query("UPDATE atlas_operator_actions SET payload=jsonb_set(payload,'{limits,2}','1') WHERE id='long-term-monitor-provider-budget-v1'")
    expect(await approveBudget()).toBeNull()
    expect(await budgetRow()).toEqual({...before,limits:[0,2,1,4]})
    await admin.query("UPDATE atlas_operator_actions SET payload=$1 WHERE id='long-term-monitor-provider-budget-v1'",[before])
    await admin.query("UPDATE atlas_discovery_private.recurring_authorization SET issued_at=statement_timestamp()-interval '1 day',expires_at=statement_timestamp()-interval '1 second'")
    expect(await approveBudget()).toBeNull()
    await admin.query("UPDATE atlas_discovery_private.recurring_authorization SET issued_at=statement_timestamp(),expires_at=$1,withdrawn_at=statement_timestamp()",[expiry])
    expect(await approveBudget()).toBeNull()
    expect(await budgetRow()).toEqual(before)
    expect((await admin.query("SELECT count(*)::int AS n FROM atlas_enterprise_audit_records WHERE category='discovery-sec-budget-approval' AND organization_id=$1",[scope.organizationId])).rows[0].n).toBe(0)
  })

  it('serializes a concurrent reservation under the prior daily limit with the Owner adjustment', async () => {
    await seedPilotReservation()
    await fastForward(0)
    const reserve = createLongTermMonitoringProviderBudget({database:admin,allowance:{...allowance,secPerDay:4}})
    const [adjustment,reservation]=await Promise.all([approveBudget(),reserve({maxQuoteRequests:0,maxSecRequests:2})])
    expect(adjustment).toEqual({status:'INCREASED'})
    const expected=reservation.allowed ? 4 : 2
    expect(await budgetRow()).toMatchObject({limits:[0,2,0,220],daySec:expected,dayQuotes:0})
    const {rows:[audit]}=await admin.query("SELECT payload FROM atlas_enterprise_audit_records WHERE category='discovery-sec-budget-approval' AND organization_id=$1",[scope.organizationId])
    expect(audit.payload.reservedSec).toBe(expected)
  })

  it('continues the same-day weekly cycle after explicit approval without resetting the prior two reservations', async () => {
    await seedPilotReservation()
    // Use the existing fixture clock progression to let the first minute elapse.
    expect(await approveBudget()).toEqual({status:'INCREASED'})
    await fastForward(0)
    const requestPage=vi.fn(async batch=>pageFor(batch))
    expect(await run({requestPage})).toEqual({status:'COMPLETED'})
    expect(requestPage).toHaveBeenCalledTimes(110)
    expect((await jobs.get(scope)).cycle).toMatchObject({reservedSec:216,checked:DISCOVERY_CYCLE_TARGETS.map(target=>target.symbol)})
    expect(await budgetRow()).toMatchObject({limits:[0,2,0,220],daySec:218,dayQuotes:0})
    expect(await approveBudget()).toBeNull()
    expect(await jobs.control({scope,runId,operation:'disable',now:clock(),weeklyRecurring:true})).toMatchObject({status:'disabled'})
    expect(await approveBudget()).toBeNull()
    expect((await budgetRow()).daySec).toBe(218)
    // The deployment-wide ceiling still includes every earlier reservation.
    const reserve=createLongTermMonitoringProviderBudget({database:admin,allowance})
    await fastForward(0)
    expect(await reserve({maxQuoteRequests:0,maxSecRequests:2})).toEqual({allowed:true})
    await fastForward(0)
    expect(await reserve({maxQuoteRequests:0,maxSecRequests:2})).toEqual({allowed:false})
    expect((await budgetRow()).daySec).toBe(220)
  },120_000)

  it('completes the full universe through the real worker and restricted RPC, then reuses a cached next cycle', async () => {
    const requestPage = vi.fn(async batch => pageFor(batch))
    const cycle = await run({ requestPage })
    expect(cycle).toEqual({ status: 'COMPLETED' })
    expect(requestPage).toHaveBeenCalledTimes(110)
    let saved = await jobs.get(scope)
    expect(saved).toMatchObject({ status: 'completed', cycle: { pages: 110, reservedSec: 216, reportedSecCeiling: 216 } })
    expect(summarizeDiscoveryCycle(saved.cycle, syntheticTime).screened).toBe(110)
    expect(saved.cycle.checked).toEqual(DISCOVERY_CYCLE_TARGETS.map(target => target.symbol))
    expect(saved.cycle.results.top100.candidates[4].stage).toBe('SCREENED')
    expect((await jobs.get(other)).cycle.checked).toEqual([])
    expect((await admin.query("SELECT payload FROM atlas_operator_actions WHERE id='recurring-financial-fixture'")).rows[0].payload).toEqual({ private: true })
    expect((await admin.query("SELECT payload FROM atlas_operator_actions WHERE id='long-term-monitor-provider-budget-v1'")).rows[0].payload).toMatchObject({daySec:216,dayQuotes:0})
    // Same weekly slot cannot be admitted even after a completed scan.
    expect(await rpc('admit', admissionArgs())).toBeNull()
    // Simulate a subsequent weekly slot while cache entries remain valid.
    await admin.query("UPDATE atlas_discovery_private.recurring_execution SET week_start=week_start-7,deadline=statement_timestamp()-interval '1 second'")
    await admin.query("UPDATE atlas_investment_discovery_runs SET due_at=statement_timestamp()-interval '1 second' WHERE id=$1", [jobId])
    syntheticTime = Date.now()
    expect(await run({ requestPage })).toEqual({ status: 'COMPLETED' })
    expect(requestPage).toHaveBeenCalledTimes(110)
    saved = await jobs.get(scope)
    expect(saved).toMatchObject({ status:'completed', cycle: { pages:110,reservedSec:0,reportedSecCeiling:0 } })
    expect(saved.runId).not.toBe(runId)
    expect((await admin.query('SELECT count(*)::int AS count,sum(runner_minutes)::int AS minutes,sum(claims)::int AS claims,sum(transfer_mb)::int AS transfer FROM atlas_discovery_private.recurring_execution')).rows[0]).toEqual({count:2,minutes:240,claims:220,transfer:700})
  }, 120_000)

  it('retains interrupted progress, denies overlapping runs and resumes only in a later admitted slot', async () => {
    const request = vi.fn(async batch => pageFor(batch))
    const first = await run({ requestPage: request, wait: async ms => { if (request.mock.calls.length) syntheticTime += 114 * 60_000; else await fastForward(ms) } })
    expect(first.status).toBe('PARTIAL')
    expect((await jobs.get(scope)).cycle.checked).toEqual(['AAPL'])
    expect(await rpc('admit', admissionArgs())).toBeNull()
    await admin.query("UPDATE atlas_discovery_private.recurring_execution SET week_start=week_start-7,deadline=statement_timestamp()-interval '1 second'")
    await admin.query("UPDATE atlas_investment_discovery_runs SET due_at=statement_timestamp()-interval '1 second' WHERE id=$1", [jobId])
    await fastForward(0)
    syntheticTime = Date.now()
    expect(await run({ requestPage: request })).toEqual({ status: 'COMPLETED' })
    expect(request).toHaveBeenCalledTimes(110)
    expect((await jobs.get(scope)).cycle.checked).toHaveLength(110)
  }, 120_000)

  it('records rate-limit cooldown, stops after one page and does not issue an automatic retry', async () => {
    const requestPage = vi.fn(async batch => ({ ...pageFor(batch), status: 'PROVIDER_PAUSED', candidates: [], nextOffset: batch.offset, retryAfterSeconds: 120 }))
    expect(await run({ requestPage })).toEqual({ status: 'PROVIDER_PAUSED' })
    expect(requestPage).toHaveBeenCalledOnce()
    expect((await jobs.get(scope)).cycle).toMatchObject({ reservedSec: 2, pages: 1, checked: [] })
    expect((await admin.query("SELECT payload FROM atlas_operator_actions WHERE id='long-term-monitor-provider-budget-v1'")).rows[0].payload.secCooldownUntil).toBeTruthy()
  })

  it('recovers a cached page after a host dies between acquisition and finish without consuming another reservation', async () => {
    const admitted = await rpc('admit', admissionArgs())
    const authorization = { sessionToken:admitted.sessionToken }
    const gate = await rpc('acquire', authorization)
    expect(gate).toBeTruthy()
    const claim = await rpc('claim', authorization)
    const lease = { ...authorization, claimToken:claim.token }
    expect(await rpc('reserve', lease)).toBe(true)
    expect(await rpc('reserve', lease)).toBeNull()
    expect(await rpc('checkpoint', lease)).toBe(true)
    const target = DISCOVERY_CYCLE_TARGETS[0]
    const page = pageFor({ universe:target.universe,offset:target.offset,targets:[target],maxSecRequests:2 })
    const key = `discovery-page-v1:top100:AAPL:${snapshot.asOf}`
    expect(await rpc('save_cache', { ...lease,cacheId:key,page:{...page,candidates:[{...page.candidates[0],recommendation:'BUY'}]},expiresAt:page.candidates[0].evidenceReusableUntil })).toBeNull()
    expect(await rpc('save_cache', { ...lease,cacheId:key,page,expiresAt:page.candidates[0].evidenceReusableUntil })).toBe(true)
    expect(await rpc('read_cache', { ...lease,cacheId:key.replace('AAPL','MSFT') })).toBeNull()
    // Simulate a killed runner, expired lease, and subsequent authorized weekly slot.
    await admin.query("UPDATE atlas_discovery_private.recurring_execution SET week_start=week_start-7,deadline=statement_timestamp()-interval '1 second'")
    await admin.query("UPDATE atlas_investment_discovery_runs SET lease_until=statement_timestamp()-interval '1 second',due_at=statement_timestamp()-interval '1 second' WHERE id=$1", [jobId])
    await admin.query("UPDATE atlas_investment_discovery_provider_state SET expires_at=statement_timestamp()-interval '1 second' WHERE id='discovery-worker-gate-v1'")
    const requestPage = vi.fn(async batch => pageFor(batch))
    syntheticTime = Date.now()
    expect(await run({ requestPage })).toEqual({status:'COMPLETED'})
    expect(requestPage).toHaveBeenCalledTimes(109)
    expect((await jobs.get(scope)).cycle).toMatchObject({reservedSec:216,pages:111})
    expect((await jobs.get(scope)).cycle.checked).toHaveLength(110)
  }, 120_000)

  it('rejects exhausted monthly reservations and expired or withdrawn authority; scoped Owner disable revokes the grant', async () => {
    await admin.query(`INSERT INTO atlas_discovery_private.recurring_execution(week_start,month_start,approval_ref,started_at,deadline,session_token)
      SELECT current_date-i,date_trunc('month',statement_timestamp() AT TIME ZONE 'America/New_York')::date,'fixture-old',statement_timestamp()-interval '1 day',statement_timestamp()-interval '1 hour',i::text FROM generate_series(1,5) i`)
    expect(await rpc('admit', admissionArgs())).toBeNull()
    await admin.query('DELETE FROM atlas_discovery_private.recurring_execution')
    await admin.query("UPDATE atlas_discovery_private.recurring_authorization SET capacity_month=capacity_month-interval '1 month'")
    expect(await rpc('admit', admissionArgs())).toBeNull()
    await admin.query("UPDATE atlas_discovery_private.recurring_authorization SET capacity_month=date_trunc('month',statement_timestamp() AT TIME ZONE 'America/New_York')::date")
    expect(await jobs.weeklyAuthorization(scope, runId, clock())).toBe(true)
    expect(await jobs.control({ scope, runId, operation:'disable', now:clock(), weeklyRecurring:true })).toMatchObject({status:'disabled',schedule:{enabled:false}})
    expect(await jobs.weeklyAuthorization(scope, runId, clock())).toBe(false)
    expect(await rpc('admit', admissionArgs())).toBeNull()
    const denied = vi.fn(async batch => pageFor(batch))
    expect(await run({ requestPage:denied })).toEqual({status:'NOT_ADMITTED'})
    expect(denied).not.toHaveBeenCalled()
  })
})
