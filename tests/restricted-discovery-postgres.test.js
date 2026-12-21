import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import pg from 'pg'
import { randomUUID } from 'node:crypto'
import { MIGRATIONS, runMigrations } from '../lib/db/migrations.js'
import { RESTRICTED_DISCOVERY_ACCESS_MIGRATION } from '../lib/db/restrictedDiscoveryMigration.js'
import { scanMigrationSafety } from '../scripts/release-verify.mjs'
import { createDurableDiscoveryRepository } from '../lib/discovery/durableDiscoveryRepository.js'
import { runRestrictedDiscoveryPilot } from '../lib/discovery/restrictedDiscoveryPilot.js'
import { broadMarketSnapshotAt } from '../lib/research/broadMarketUniverse.js'
import { createLongTermMonitoringProviderBudget } from '../lib/research/longTermMonitoringProviderBudget.js'

const url = process.env.ATLAS_RESTRICTED_DISCOVERY_TEST_DATABASE_URL
const owner = { organizationId: 'restricted-org-a', userId: 'netlify-identity:restricted-a', teamWorkspaceId: null }
const other = { organizationId: 'restricted-org-b', userId: 'netlify-identity:restricted-b', teamWorkspaceId: null }
const allowance = { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 2, secPerDay: 4 }
const clock = () => new Date().toISOString()
function adapter(pool) {
  return { connected: true, query: (sql, params) => pool.query(sql, params), async transaction(fn) {
    const client = await pool.connect()
    try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result }
    catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
  } }
}
function pageFor(batch) {
  const time = clock()
  const point = { symbol: batch.targets[0].symbol, issuer: 'Synthetic issuer', sourceRank: batch.offset + 1, score: 4,
    stage: 'RESEARCH_QUALIFIED', sourceUrl: 'https://www.sec.gov/Archives/fixture', reasons: [], riskSignals: [],
    expiresAt: new Date(Date.parse(time) + 3600000).toISOString(), evidenceReusableUntil: new Date(Date.parse(time) + 3600000).toISOString(),
    valuationStatus: 'UNAVAILABLE', comparisonIndustry: '35', cashExpenditureBasis: 'PPE_CASH_PURCHASES' }
  return { universe: batch.universe, offset: batch.offset, candidates: [point], generatedAt: time, status: 'COMPLETE', universeSize: 100,
    snapshot: broadMarketSnapshotAt(time), boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' },
    providerBudget: { maxSecRequests: batch.maxSecRequests, quoteRequests: 0 } }
}

it('uses only additive reviewed database statements and grants one restricted routine', () => {
  const sql = RESTRICTED_DISCOVERY_ACCESS_MIGRATION.statements.join('\n')
  expect(scanMigrationSafety(sql).ok).toBe(true)
  expect(sql).toContain('NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS')
  expect(sql).not.toMatch(/ALTER TABLE public\.|GRANT (?:SELECT|INSERT|UPDATE|ALL) ON (?:TABLE )?public\./i)
  expect(sql).toContain('SECURITY DEFINER SET search_path = pg_catalog, pg_temp')
  expect(sql).toContain('REVOKE ALL ON FUNCTION atlas_discovery_private.pilot_call(text,text,jsonb) FROM PUBLIC')
})

describe.runIf(Boolean(url))('restricted discovery on isolated PostgreSQL', () => {
  let adminPool, rolePool, admin, pilot, jobs, env, runId, otherRunId, expiry, snapshot, cacheId
  beforeAll(async () => {
    const parsed = new URL(url)
    if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55310' || parsed.pathname !== '/atlas_restricted_test' || parsed.username !== 'atlas_restricted_test') throw Error('Dedicated restricted discovery database required')
    adminPool = new pg.Pool({ connectionString: url, allowExitOnIdle: true, max: 4 })
    admin = adapter(adminPool)
    expect((await admin.query('SELECT current_database() AS db,current_user AS role')).rows[0]).toEqual({ db: 'atlas_restricted_test', role: 'atlas_restricted_test' })
    const beforePilot = MIGRATIONS.slice(0, MIGRATIONS.findIndex(migration => migration.id === RESTRICTED_DISCOVERY_ACCESS_MIGRATION.id))
    expect((await runMigrations(admin, { migrations: beforePilot })).ok).toBe(true)
    await expect(admin.transaction(async client => {
      for (const statement of RESTRICTED_DISCOVERY_ACCESS_MIGRATION.statements) await client.query(statement)
      throw new Error('intentional isolated rollback')
    })).rejects.toThrow('intentional isolated rollback')
    expect((await admin.query("SELECT to_regnamespace('atlas_discovery_private') IS NULL AS schema_absent, NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='atlas_discovery_pilot') AS role_absent")).rows[0]).toEqual({schema_absent:true,role_absent:true})
    // Prove an unexpected inherited PUBLIC grant is rejected without modifying it.
    await admin.query('GRANT SELECT ON public.atlas_operator_actions TO PUBLIC')
    await expect(runMigrations(admin, { migrations: [RESTRICTED_DISCOVERY_ACCESS_MIGRATION] })).rejects.toThrow('Existing grants prevent least-privilege discovery access')
    expect((await admin.query("SELECT to_regnamespace('atlas_discovery_private') IS NULL AS schema_absent, NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='atlas_discovery_pilot') AS role_absent")).rows[0]).toEqual({schema_absent:true,role_absent:true})
    await admin.query('REVOKE SELECT ON public.atlas_operator_actions FROM PUBLIC')
    const before = await admin.query("SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema='public'")
    expect((await runMigrations(admin, { migrations: [RESTRICTED_DISCOVERY_ACCESS_MIGRATION] })).applied).toEqual([RESTRICTED_DISCOVERY_ACCESS_MIGRATION.id])
    expect((await admin.query("SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema='public'")).rows).toEqual(before.rows)
    expect((await runMigrations(admin, { migrations: [RESTRICTED_DISCOVERY_ACCESS_MIGRATION] })).applied).toEqual([])
    // LOGIN only exists in the isolated fixture cluster; never in migration SQL.
    await admin.query('ALTER ROLE atlas_discovery_pilot LOGIN')
    parsed.username = 'atlas_discovery_pilot'
    rolePool = new pg.Pool({ connectionString: parsed.toString(), allowExitOnIdle: true, max: 2 })
    pilot = adapter(rolePool)
    jobs = createDurableDiscoveryRepository({ database: admin })
  }, 60000)
  afterAll(async () => { await rolePool?.end(); await adminPool?.end() })
  beforeEach(async () => {
    await admin.query('DELETE FROM atlas_discovery_private.pilot_authorization')
    await admin.query('DELETE FROM atlas_investment_discovery_runs')
    await admin.query('DELETE FROM atlas_investment_discovery_provider_state')
    await admin.query("DELETE FROM atlas_operator_actions WHERE id IN ('long-term-monitor-provider-budget-v1','financial-fixture')")
    await admin.query("INSERT INTO atlas_operator_actions(id,status,severity,payload) VALUES('financial-fixture','active','information','{\"private\":true}')")
    for (const scope of [owner, other]) {
      await admin.query("INSERT INTO atlas_users(id,provider,provider_subject,role) VALUES($1,'netlify-identity',$2,'owner') ON CONFLICT(id) DO UPDATE SET role='owner'", [scope.userId,scope.userId.split(':')[1]])
      await admin.query("INSERT INTO atlas_organizations(id,name,status) VALUES($1,$1,'active') ON CONFLICT(id) DO UPDATE SET status='active'", [scope.organizationId])
      await admin.query("INSERT INTO atlas_organization_memberships(id,organization_id,user_id,role,status) VALUES($1,$2,$3,'owner','active') ON CONFLICT(id) DO UPDATE SET status='active',revoked_at=NULL,role='owner'", [scope.organizationId,scope.organizationId,scope.userId])
    }
    expiry = new Date(Date.now()+15*60000).toISOString()
    runId = randomUUID(); otherRunId = randomUUID(); snapshot = broadMarketSnapshotAt(clock())
    cacheId = `discovery-page-v1:top100:AAPL:${snapshot.asOf}`
    const approval = { reference: 'restricted-fixture', expiresAt: expiry }
    for (const [scope,id] of [[owner,runId],[other,otherRunId]]) {
      expect(await jobs.start({ scope, expectedRunId: null, runId:id, approval, now:clock(), maxSecRequests:4, frequencyHours:null, ownerConfirmed:true })).toBeTruthy()
    }
    await admin.query(`INSERT INTO atlas_discovery_private.pilot_authorization(run_id,organization_id,user_id,approval_ref,cache_id,expires_at) VALUES($1,$2,$3,$4,$5,$6)`, [runId,owner.organizationId,owner.userId,approval.reference,cacheId,expiry])
    env = { LIVE_BROKER_EXECUTION:'NEVER', TRADING_MODE:'paper', SEC_USER_AGENT:'Atlas Test test@example.invalid', ATLAS_DISCOVERY_RUN_ID:runId,
      ATLAS_DISCOVERY_APPROVAL:JSON.stringify({enabled:true,...approval,providerAllowance:allowance}) }
  })
  const run = (overrides={}) => runRestrictedDiscoveryPilot({repository:pilot,env,clock,requestPage:async batch=>pageFor(batch),...overrides})
  const rpc = async (id,op,args={}) => (await pilot.query('SELECT atlas_discovery_private.pilot_call($1,$2,$3::jsonb) AS result',[id,op,args])).rows[0].result

  it('keeps financial records, all underlying tables, administrative privileges and other tenant grants inaccessible', async () => {
    for (const sql of ['SELECT * FROM atlas_operator_actions','UPDATE atlas_operator_actions SET payload=\'{}\' WHERE id=\'financial-fixture\'',
      'INSERT INTO atlas_operator_actions(id,payload) VALUES(\'forbidden\',\'{}\')','SELECT * FROM atlas_users','SELECT * FROM atlas_organizations',
      'SELECT * FROM atlas_organization_memberships','SELECT * FROM atlas_investment_discovery_runs','SELECT * FROM atlas_investment_discovery_provider_state',
      'SELECT * FROM atlas_discovery_private.pilot_authorization','CREATE TABLE public.forbidden_restricted_test(id int)','SET ROLE atlas_restricted_test']) {
      await expect(pilot.query(sql)).rejects.toMatchObject({code:'42501'})
    }
    expect(await rpc(otherRunId,'inspect')).toBeNull()
    expect(await rpc(otherRunId,'acquire')).toBeNull()
    expect(await rpc(runId,'reserve')).toBeNull()
    expect(await rpc(runId,'unexpected')).toBeNull()
    expect((await admin.query("SELECT payload FROM atlas_operator_actions WHERE id='financial-fixture'")).rows[0].payload).toEqual({private:true})
  })

  it('runs the real worker once with fixture evidence, preserves shared budget and leaves the other tenant untouched', async () => {
    const requestPage = vi.fn(async batch => pageFor(batch))
    expect(await run({requestPage})).toEqual({status:'QUEUED'})
    expect(requestPage).toHaveBeenCalledOnce()
    expect(await jobs.get(owner)).toMatchObject({status:'queued',cycle:{pages:1,reservedSec:2,checked:['AAPL']}})
    expect(await jobs.get(other)).toMatchObject({status:'queued',cycle:{pages:0,reservedSec:0,checked:[]}})
    const budget = (await admin.query("SELECT payload FROM atlas_operator_actions WHERE id='long-term-monitor-provider-budget-v1'")).rows[0].payload
    expect(budget).toMatchObject({daySec:2,dayQuotes:0,limits:[0,2,0,4]})
    const sharedReserve = createLongTermMonitoringProviderBudget({database:admin,allowance})
    expect(await sharedReserve({maxQuoteRequests:0,maxSecRequests:2})).toEqual({allowed:false})
    expect(await run({requestPage})).toEqual({status:'DISABLED'})
    expect(requestPage).toHaveBeenCalledOnce()
    expect(await rpc(runId,'reserve')).toBeNull()
    expect((await admin.query("SELECT payload FROM atlas_operator_actions WHERE id='financial-fixture'")).rows[0].payload).toEqual({private:true})
    expect((await jobs.control({scope:owner,runId,operation:'cancel',now:clock()})).status).toBe('cancelled')
    expect(await run({requestPage})).toEqual({status:'DISABLED'})
  })

  it('reuses the existing public cache without reserving or contacting a provider', async () => {
    const page = pageFor({universe:'top100',offset:0,targets:[{symbol:'AAPL'}],maxSecRequests:2})
    await admin.query('INSERT INTO atlas_investment_discovery_provider_state(id,payload,expires_at) VALUES($1,$2,$3)',[cacheId,page,page.candidates[0].evidenceReusableUntil])
    const requestPage = vi.fn()
    expect(await run({requestPage})).toEqual({status:'QUEUED'})
    expect(requestPage).not.toHaveBeenCalled()
    expect(await jobs.get(owner)).toMatchObject({cycle:{checked:['AAPL'],reservedSec:0}})
    expect((await admin.query("SELECT id FROM atlas_operator_actions WHERE id='long-term-monitor-provider-budget-v1'")).rowCount).toBe(0)
  })

  it('enforces the grant, expiry, current membership and one-shot claim under concurrency', async () => {
    const [one,two] = await Promise.all([rpc(runId,'acquire'),rpc(runId,'acquire')])
    expect([one,two].filter(Boolean)).toHaveLength(1)
    const claim = await rpc(runId,'claim')
    expect(claim.scope).toEqual(owner)
    expect(await rpc(runId,'claim')).toBeNull()
    expect(await rpc(runId,'reserve',{claimToken:'wrong'})).toBeNull()
    expect(await rpc(runId,'reserve',{claimToken:claim.token})).toBe(true)
    expect(await rpc(runId,'reserve',{claimToken:claim.token})).toBeNull()
    await admin.query('UPDATE atlas_discovery_private.pilot_authorization SET withdrawn_at=statement_timestamp()')
    expect(await rpc(runId,'is_current',{claimToken:claim.token})).toBeNull()
    expect(await rpc(runId,'checkpoint',{claimToken:claim.token})).toBeNull()
    expect(await rpc(runId,'release',{token:one??two})).toBe(true)
    expect(await run()).toEqual({status:'DISABLED'})
  })

  it('retains a real shared cooldown without retry', async () => {
    const requestPage = vi.fn(async batch => ({...pageFor(batch),status:'PROVIDER_PAUSED',candidates:[],nextOffset:batch.offset,retryAfterSeconds:120}))
    expect(await run({requestPage})).toEqual({status:'QUEUED'})
    expect(requestPage).toHaveBeenCalledOnce()
    expect(await jobs.get(owner)).toMatchObject({cycle:{checked:[],reservedSec:2,pages:1}})
    const budget = (await admin.query("SELECT payload FROM atlas_operator_actions WHERE id='long-term-monitor-provider-budget-v1'")).rows[0].payload
    expect(Date.parse(budget.secCooldownUntil)).toBeGreaterThan(Date.now()+60000)
    expect(await run({requestPage})).toEqual({status:'DISABLED'})
  })

  it('withholds the in-flight result and permits Owner cancellation after grant withdrawal', async () => {
    const requestPage = vi.fn(async batch => {
      await admin.query('UPDATE atlas_discovery_private.pilot_authorization SET withdrawn_at=statement_timestamp()')
      return pageFor(batch)
    })
    expect(await run({requestPage})).toEqual({status:'CLAIM_LOST'})
    expect(requestPage).toHaveBeenCalledOnce()
    expect(await jobs.get(owner)).toMatchObject({cycle:{checked:[],reservedSec:2}})
    expect(await jobs.get(other)).toMatchObject({cycle:{checked:[],reservedSec:0}})
    expect(await jobs.control({scope:owner,runId,operation:'cancel',now:clock()})).toMatchObject({status:'cancelled'})
    expect(await run({requestPage})).toEqual({status:'DISABLED'})
  })

  it('denies expired authorization, revoked membership and incompatible shared allowances', async () => {
    await admin.query("UPDATE atlas_discovery_private.pilot_authorization SET issued_at=statement_timestamp()-interval '20 minutes',expires_at=statement_timestamp()-interval '1 minute'")
    expect(await rpc(runId,'inspect')).toBeNull()
    await admin.query('UPDATE atlas_discovery_private.pilot_authorization SET issued_at=statement_timestamp(),expires_at=$1',[expiry])
    await admin.query("UPDATE atlas_organization_memberships SET revoked_at=statement_timestamp() WHERE id=$1",[owner.organizationId])
    expect(await rpc(runId,'inspect')).toBeNull()
    await admin.query('UPDATE atlas_organization_memberships SET revoked_at=NULL WHERE id=$1',[owner.organizationId])
    const reserve = createLongTermMonitoringProviderBudget({database:admin,allowance:{...allowance,secPerMinute:3,secPerDay:9}})
    expect(await reserve({maxQuoteRequests:0,maxSecRequests:2})).toEqual({allowed:true})
    const requestPage=vi.fn()
    expect(await run({requestPage})).toEqual({status:'QUEUED'})
    expect(requestPage).not.toHaveBeenCalled()
    expect(await jobs.get(owner)).toMatchObject({cycle:{checked:[],reservedSec:0}})
  })
})
