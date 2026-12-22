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
import { createInAppNotificationRepository } from '../lib/system/inAppNotificationService.js'
import { createInvestmentThesisRepository } from '../lib/research/investmentThesisRepository.js'
import { DISCOVERY_NOTIFICATION_MIGRATION } from '../lib/db/discoveryNotificationMigration.js'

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

function appleFinancialCandidate(newer = false) {
  const cik = '0000320193'
  const period = (year, values) => ({ start: `${year-1}-10-01`, end: `${year}-09-30`, filed: `${year}-11-01`, form: '10-K',
    accessionNumber: `0000320193-${String(year).slice(2)}-000001`, sourceUrl: `https://www.sec.gov/Archives/edgar/data/320193/0000320193${String(year).slice(2)}000001/aapl.htm`,
    facts: Object.fromEntries(Object.entries(values).map(([key,value]) => [key,{ value, unit:key==='weightedAverageDilutedShares'?'shares':'USD', taxonomy:'us-gaap',concept:key }])) })
  const prior = period(2025,{ revenue:100, operatingIncome:25, netIncome:20, freeCashFlow:20, weightedAverageDilutedShares:10 })
  const latest = newer ? period(2026,{ revenue:120, operatingIncome:15, netIncome:20, freeCashFlow:10, weightedAverageDilutedShares:11 }) : prior
  const expiry = new Date(Date.now()+4*3600000).toISOString()
  return { symbol:'AAPL', issuer:'Apple Inc. (fixture)', cik, stage:'RESEARCH_QUALIFIED', freshness:'FRESH', asOf:latest.end,
    retrievedAt:new Date().toISOString(), expiresAt:expiry, evidenceReusableUntil:expiry, sourceUrl:latest.sourceUrl,
    comparisonIndustry:'35', cashExpenditureBasis:'PPE_CASH_PURCHASES', valuationStatus:'UNAVAILABLE',
    comparisonEvidence:{ cik, fiscalYears:newer?[latest,prior]:[prior], balance:{ debt:{ value:newer?30:20, unit:'USD',taxonomy:'us-gaap',concept:'debt',start:null,end:latest.end,sourceUrl:latest.sourceUrl,accessionNumber:latest.accessionNumber,filed:latest.filed } } } }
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
    expect(await jobs.readyNotifications()).toBe(true)
  }, 60_000)
  afterAll(async () => { await runnerPool?.end(); await pool?.end() })
  beforeEach(async () => {
    syntheticTime = Date.now()
    await admin.query('DELETE FROM atlas_discovery_private.discovery_notification_baseline')
    await admin.query("DELETE FROM atlas_in_app_notifications WHERE organization_id IN ($1,$2) AND id LIKE 'long-term-discovery-change-%'", [scope.organizationId,other.organizationId])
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

  it('silently establishes a baseline and atomically delivers scoped material changes after a complete scan', async () => {
    const approval = { reference:'recurring-fixture', expiresAt:expiry }
    const enable = (overrides={}) => jobs.controlNotifications({ scope, runId, approval, operation:'enable-notifications', ownerConfirmed:true,...overrides })
    expect(await enable({scope:other})).toBeNull()
    expect(await enable({ownerConfirmed:false})).toBeNull()
    expect(await enable()).toEqual({enabled:true})
    expect(await enable()).toEqual({enabled:true})
    // Even renewal with the same reference requires a fresh explicit opt-in.
    const extended=new Date(Date.parse(expiry)+3600000).toISOString()
    await admin.query('UPDATE atlas_discovery_private.recurring_authorization SET expires_at=$1',[extended])
    await admin.query('UPDATE atlas_investment_discovery_runs SET authorization_expires_at=$1 WHERE id=$2',[extended,jobId])
    expect(await jobs.notificationStatus(scope)).toMatchObject({enabled:false})
    expect(await enable()).toBeNull()
    expect(await enable({approval:{...approval,expiresAt:extended}})).toEqual({enabled:true})
    await admin.query('UPDATE atlas_discovery_private.recurring_authorization SET expires_at=$1',[expiry])
    await admin.query('UPDATE atlas_investment_discovery_runs SET authorization_expires_at=$1 WHERE id=$2',[expiry,jobId])
    expect(await jobs.notificationStatus(scope)).toMatchObject({enabled:false})
    expect(await enable()).toEqual({enabled:true})
    for (const sql of ['SELECT * FROM atlas_in_app_notifications','SELECT * FROM atlas_discovery_private.discovery_notification_baseline',"SELECT atlas_discovery_private.notification_changes('{}','{}',now(),now(),'0000320193')"]) {
      await expect(runner.query(sql)).rejects.toMatchObject({code:'42501'})
    }
    const page = (batch,newer=false) => {
      const result=pageFor(batch)
      if (batch.targets[0].symbol==='AAPL') Object.assign(result.candidates[0],appleFinancialCandidate(newer))
      return result
    }
    const requestPage=vi.fn(async batch=>page(batch))
    expect(await run({requestPage})).toEqual({status:'COMPLETED'})
    const notifications=createInAppNotificationRepository({database:admin})
    const list = tenantContext=>notifications.list({tenantContext,discoveryChanges:true})
    expect(await list(scope)).toEqual([])
    expect(await jobs.notificationStatus(scope)).toMatchObject({enabled:true,lastDelivered:0})
    const completed=await jobs.get(scope)
    expect(await enable({operation:'disable-notifications'})).toEqual({enabled:false})
    // A PostgreSQL Date must retain the exact millisecond of the completed run.
    const exactCompletedAt = completed.cycle.updatedAt + (completed.cycle.updatedAt % 1000 === 0 ? 1 : 0)
    await admin.query(`UPDATE atlas_investment_discovery_runs SET updated_at=to_timestamp($2::double precision/1000),
      payload=jsonb_set(payload,'{cycle,updatedAt}',to_jsonb($2::bigint)) WHERE id=$1`, [jobId,exactCompletedAt])
    expect(await enable()).toEqual({enabled:true})
    const boundary=(await admin.query(`SELECT baseline_at,(SELECT count(*)::int FROM jsonb_object_keys(baseline)) AS securities
      FROM atlas_discovery_private.discovery_notification_baseline WHERE job_id=$1`,[jobId])).rows[0]
    expect(boundary).toEqual({baseline_at:new Date(exactCompletedAt),securities:110})
    expect(await list(scope)).toEqual([])
    expect(await enable({operation:'disable-notifications'})).toEqual({enabled:false})
    // A later Owner pause/resume can advance the job timestamp while the
    // completed source evidence still belongs to the original comparison time.
    await admin.query("UPDATE atlas_investment_discovery_runs SET updated_at=statement_timestamp()+interval '1 day' WHERE id=$1",[jobId])
    await admin.query('DELETE FROM atlas_discovery_private.discovery_notification_baseline WHERE job_id=$1',[jobId])
    await admin.query(DISCOVERY_NOTIFICATION_MIGRATION.statements.find(sql=>sql.startsWith('INSERT INTO atlas_discovery_private.discovery_notification_baseline')))
    const seeded=(await admin.query('SELECT baseline_at,enabled FROM atlas_discovery_private.discovery_notification_baseline WHERE job_id=$1',[jobId])).rows[0]
    expect(seeded.enabled).toBe(false)
    expect(seeded.baseline_at.getTime()).toBe(exactCompletedAt)
    expect(await list(scope)).toEqual([])
    expect(await enable()).toEqual({enabled:true})
    expect((await admin.query('SELECT baseline_at FROM atlas_discovery_private.discovery_notification_baseline WHERE job_id=$1',[jobId])).rows[0].baseline_at.getTime()).toBe(exactCompletedAt)
    await admin.query('UPDATE atlas_investment_discovery_runs SET updated_at=statement_timestamp() WHERE id=$1',[jobId])
    await admin.query("UPDATE atlas_discovery_private.recurring_execution SET week_start=week_start-7,deadline=statement_timestamp()-interval '1 second'")
    await admin.query("UPDATE atlas_investment_discovery_runs SET due_at=statement_timestamp()-interval '1 second' WHERE id=$1",[jobId])
    await admin.query("UPDATE atlas_investment_discovery_provider_state SET expires_at=statement_timestamp()-interval '1 second' WHERE id LIKE 'discovery-page-v1:%:AAPL:%'")
    syntheticTime=Date.now()
    const requestNew=vi.fn(async batch=>page(batch,true))
    expect(await run({requestPage:requestNew})).toEqual({status:'COMPLETED'})
    expect(requestNew).toHaveBeenCalledTimes(1)
    const received=await list(scope)
    expect(received).toHaveLength(1)
    expect(received[0].researchChange).toMatchObject({symbol:'AAPL',events: expect.arrayContaining([
      expect.objectContaining({kind:'FINANCIAL_IMPROVEMENT',label:'Revenue'}), expect.objectContaining({kind:'FINANCIAL_DECLINE',label:'Operating income'}),
      expect.objectContaining({kind:'FINANCIAL_DECLINE',label:'Free cash flow'}),expect.objectContaining({kind:'DILUTION'}),expect.objectContaining({kind:'DEBT_INCREASE'})
    ])})
    expect(await list(other)).toEqual([])
    expect((await admin.query("SELECT payload FROM atlas_operator_actions WHERE id='recurring-financial-fixture'")).rows[0].payload).toEqual({private:true})
    expect(await jobs.notificationStatus(scope)).toMatchObject({enabled:true,lastDelivered:1})
    expect(await rpc('admit',admissionArgs())).toBeNull()
    expect(await list(scope)).toHaveLength(1)
    const saved=await jobs.get(scope)
    expect(await jobs.controlNotifications({scope,runId:saved.runId,approval,operation:'disable-notifications',ownerConfirmed:true})).toEqual({enabled:false})
    expect(await jobs.notificationStatus(scope)).toMatchObject({enabled:false})
    expect(await list(scope)).toHaveLength(1)
    await admin.query("UPDATE atlas_discovery_private.recurring_authorization SET withdrawn_at=statement_timestamp()")
    expect(await enable({runId:saved.runId})).toBeNull()
  },120_000)

  it('rejects stale, conflicting or noncomparable evidence and leaves unchanged observations silent', async () => {
    const prior=appleFinancialCandidate(), current=appleFinancialCandidate(true)
    const changes = async (old, next) => (await admin.query('SELECT atlas_discovery_private.notification_changes($1::jsonb,$2::jsonb,statement_timestamp(),statement_timestamp(),$3) AS events',[old,next,prior.cik])).rows[0].events
    expect(await changes(prior,prior)).toEqual([])
    expect(await changes(prior,{...current,expiresAt:'2025-01-01'})).toEqual([])
    expect(await changes(prior,{...current,cik:'0000000001'})).toEqual([])
    expect(await changes(prior,{...current,comparisonIndustry:'60'})).toEqual([])
    const contradicted=structuredClone(current)
    contradicted.comparisonEvidence.fiscalYears[1].facts.revenue.value=95
    expect((await changes(prior,contradicted)).some(event=>event.label==='Revenue')).toBe(false)
    const missing={...prior,stage:'SCREENED',freshness:'UNKNOWN',sourceUrl:null}
    expect(await changes(missing,current)).toEqual(expect.arrayContaining([expect.objectContaining({kind:'EVIDENCE_AVAILABLE'}),expect.objectContaining({kind:'RESEARCH_QUALIFIED'})]))
    const valuation={...current,valuationStatus:'VALUATION_QUALIFIED',valuationSummary:{sourceUrl:current.sourceUrl,periodEnd:current.asOf,assumptionProfileVersion:'fixture',method:'fixture',range:{low:10,base:20,high:30,unit:'USD/share'}}}
    expect(await changes(prior,valuation)).toEqual(expect.arrayContaining([expect.objectContaining({kind:'VALUATION_QUALIFIED'})]))
    const earlierValuation={...prior,valuationStatus:'VALUATION_QUALIFIED',valuationSummary:{...valuation.valuationSummary,sourceUrl:prior.sourceUrl,periodEnd:prior.asOf,range:{low:5,base:10,high:15,unit:'USD/share'}}}
    expect(await changes(earlierValuation,valuation)).toEqual(expect.arrayContaining([expect.objectContaining({kind:'VALUATION_CHANGED'})]))
    expect(await changes(earlierValuation,current)).toEqual(expect.arrayContaining([expect.objectContaining({kind:'VALUATION_WITHHELD'})]))
    const differentModel={...valuation,valuationSummary:{...valuation.valuationSummary,assumptionProfileVersion:'new-fixture'}}
    expect((await changes(earlierValuation,differentModel)).some(event=>event.kind==='VALUATION_CHANGED')).toBe(false)
    const incomplete=structuredClone(prior)
    incomplete.stage='SCREENED'; incomplete.comparisonEvidence.fiscalYears[0].facts.freeCashFlow=null; incomplete.comparisonEvidence.balance.debt=null
    expect(await changes(incomplete,{...current,stage:'SCREENED'})).toEqual(expect.arrayContaining([
      expect.objectContaining({kind:'EVIDENCE_AVAILABLE',label:'Free cash flow'}),expect.objectContaining({kind:'EVIDENCE_AVAILABLE',label:'Reported debt'})]))
    const revised=structuredClone(prior), amended=revised.comparisonEvidence.fiscalYears[0]
    amended.filed='2026-01-01'; amended.form='10-K/A'; amended.accessionNumber='0000320193-26-000002'
    amended.sourceUrl='https://www.sec.gov/Archives/edgar/data/320193/000032019326000002/aapl.htm'; revised.sourceUrl=amended.sourceUrl
    amended.facts.revenue.value=70
    expect(await changes(prior,revised)).toEqual([expect.objectContaining({kind:'FINANCIAL_REVISION',label:'Revenue'})])
    const ratioPrior=structuredClone(prior), ratioNext=structuredClone(current)
    const margin=(candidate,value)=>({value,unit:'percent',start:candidate.comparisonEvidence.fiscalYears[0].start,end:candidate.asOf,sourceUrl:candidate.sourceUrl})
    ratioPrior.metrics={operatingMargin:margin(prior,25)}; ratioNext.metrics={operatingMargin:margin(current,12.5)}
    ratioNext.comparisonEvidence.fiscalYears[1].ratios={operatingMargin:{value:25,unit:'percent'}}
    expect(await changes(ratioPrior,ratioNext)).toEqual(expect.arrayContaining([expect.objectContaining({kind:'FINANCIAL_RATIO_CHANGE',label:'Operating margin'})]))
    ratioNext.comparisonEvidence.fiscalYears[1].ratios.operatingMargin.value=20
    expect((await changes(ratioPrior,ratioNext)).some(event=>event.kind==='FINANCIAL_RATIO_CHANGE')).toBe(false)
  })

  it('signals a potential scoped reviewed-thesis breach without approving an exit or accessing another tenant', async () => {
    const repository=createInvestmentThesisRepository({database:admin})
    const prior=appleFinancialCandidate(),current=appleFinancialCandidate(true)
    for (const year of current.comparisonEvidence.fiscalYears) {
      year.facts.operatingIncome.value=-10
      year.facts.freeCashFlow.value=-15
    }
    const thesis={status:'DRAFT_EVIDENCE_ONLY',symbol:'AAPL',issuer:{cik:prior.cik},reviewFingerprint:'fixture',exitRule:{id:'two-year-operating-distress-v1'},
      facts:[{key:'freeCashFlow',unit:'USD',value:100,evidence:{filed:'2024-11-01'}}]}
    const saved=await repository.saveReviewedVersion({scope:{...scope,accountId:'fidelity-roth-ira',decisionDomain:'LONG_TERM_INVESTMENT'},thesis,reviewedByUserId:scope.userId,reviewedAt:'2024-12-01T00:00:00Z',reviewConfirmed:true})
    expect(saved.ok).toBe(true)
    const review=async tenant=>(await admin.query('SELECT atlas_discovery_private.notification_thesis_review($1::jsonb,$2::jsonb,$3,$4,statement_timestamp(),$5) AS events',[current,prior,tenant.organizationId,tenant.userId,prior.cik])).rows[0].events
    expect(await review(scope)).toEqual([expect.objectContaining({kind:'THESIS_REVIEW_REQUIRED',why:expect.stringContaining('human review')})])
    expect(await review(other)).toEqual([])
    current.comparisonEvidence.fiscalYears[1].facts.freeCashFlow.value=1
    expect(await review(scope)).toEqual([])
    expect((await admin.query('SELECT payload FROM atlas_operator_actions WHERE id=$1',[saved.version.id])).rows[0].payload.thesis).toEqual(thesis)
  })

  it('retains interrupted progress, denies overlapping runs and resumes only in a later admitted slot', async () => {
    expect(await jobs.controlNotifications({scope,runId,approval:{reference:'recurring-fixture',expiresAt:expiry},operation:'enable-notifications',ownerConfirmed:true})).toEqual({enabled:true})
    const request = vi.fn(async batch => pageFor(batch))
    const first = await run({ requestPage: request, wait: async ms => { if (request.mock.calls.length) syntheticTime += 114 * 60_000; else await fastForward(ms) } })
    expect(first.status).toBe('PARTIAL')
    expect((await jobs.get(scope)).cycle.checked).toEqual(['AAPL'])
    expect(await jobs.notificationStatus(scope)).toMatchObject({enabled:true,lastCompletedAt:null,lastDelivered:0})
    expect(await rpc('admit', admissionArgs())).toBeNull()
    await admin.query("UPDATE atlas_discovery_private.recurring_execution SET week_start=week_start-7,deadline=statement_timestamp()-interval '1 second'")
    await admin.query("UPDATE atlas_investment_discovery_runs SET due_at=statement_timestamp()-interval '1 second' WHERE id=$1", [jobId])
    await fastForward(0)
    syntheticTime = Date.now()
    expect(await run({ requestPage: request })).toEqual({ status: 'COMPLETED' })
    expect(request).toHaveBeenCalledTimes(110)
    expect((await jobs.get(scope)).cycle.checked).toHaveLength(110)
    expect(await jobs.notificationStatus(scope)).toMatchObject({enabled:true,lastDelivered:0,lastCompletedAt:expect.any(String)})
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
