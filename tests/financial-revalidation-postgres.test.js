import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { MIGRATIONS } from '../lib/db/migrations.js'
import { createDurableDiscoveryRepository, DISCOVERY_MIGRATION } from '../lib/discovery/durableDiscoveryRepository.js'
import { createFinancialRevalidationRepository } from '../lib/discovery/financialRevalidationRepository.js'
import { createLongTermMonitoringProviderBudget, recordLongTermSecCooldown } from '../lib/research/longTermMonitoringProviderBudget.js'

const url = process.env.ATLAS_FINANCIAL_REVALIDATION_TEST_DATABASE_URL
const scope = { organizationId: 'revalidation-fixture-org', userId: 'owner-a', teamWorkspaceId: null }
const allowance = { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 2, secPerDay: 220 }
const clock = () => new Date().toISOString()

describe.runIf(Boolean(url))('single-issuer verification with isolated PostgreSQL', () => {
  let pool
  let database
  beforeAll(async () => {
    const parsed = new URL(url)
    if (parsed.protocol !== 'postgresql:' || parsed.hostname !== '127.0.0.1' || parsed.port !== '55393'
      || parsed.username !== 'atlas_revalidation_test' || parsed.pathname !== '/atlas_revalidation_test') throw Error('Dedicated loopback revalidation database required')
    pool = new pg.Pool({ connectionString: url, max: 4, allowExitOnIdle: true })
    database = { connected: true, query: (sql, params) => pool.query(sql, params) }
    const local = await database.query('SELECT current_database() AS name, current_user AS owner')
    if (local.rows[0]?.name !== 'atlas_revalidation_test' || local.rows[0]?.owner !== 'atlas_revalidation_test') throw Error('Unexpected database identity')
    const statements = MIGRATIONS.flatMap(migration => migration.id === DISCOVERY_MIGRATION ? migration.statements
      : migration.statements.filter(sql => /(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE|ON) atlas_operator_actions\b/.test(sql)))
    for (const statement of statements) await database.query(statement)
  }, 30_000)
  afterAll(async () => { await pool?.end() })

  it('shares the worker lease, existing daily limits and SEC cooldown without changing quote counters', async () => {
    const worker = createDurableDiscoveryRepository({ database })
    const refresh = createDurableDiscoveryRepository({ database })
    const gate = await worker.acquireGate(clock())
    expect(gate).toBeTruthy()
    expect(await refresh.acquireGate(clock())).toBeNull()
    await worker.releaseGate(gate, clock())

    const reserve = createLongTermMonitoringProviderBudget({ database, allowance })
    const id = 'long-term-monitor-provider-budget-v1'
    await database.query('DELETE FROM atlas_operator_actions WHERE id=$1', [id])
    await database.query(`WITH now_at AS (SELECT statement_timestamp() AS stamp)
      INSERT INTO atlas_operator_actions (id,status,severity,payload,created_at,updated_at)
      SELECT $1,'active','information',jsonb_build_object('kind',$1::text,'minute',floor(extract(epoch FROM stamp)/60)::bigint-1,
        'day',floor(extract(epoch FROM stamp)/86400)::bigint,'limits','[0,2,0,220]'::jsonb,
        'minuteQuotes',0,'dayQuotes',0,'minuteSec',2,'daySec',218),stamp,stamp FROM now_at`, [id])
    const demand = { maxQuoteRequests: 0, maxSecRequests: 2 }
    const outcomes = await Promise.all([reserve(demand), reserve(demand)])
    expect(outcomes.map(item => item.allowed).sort()).toEqual([false, true])
    expect(await recordLongTermSecCooldown(database, 60)).toBe(true)
    const { rows: [budget] } = await database.query('SELECT payload FROM atlas_operator_actions WHERE id=$1', [id])
    expect(budget.payload).toMatchObject({ daySec: 220, minuteSec: 2, dayQuotes: 0, limits: [0,2,0,220] })
    expect(Date.parse(budget.payload.secCooldownUntil)).toBeGreaterThan(Date.now())
    expect(await reserve(demand)).toEqual({ allowed: false })
  })

  it('appends immutable issuer receipts and denies cross-tenant, invalid-gate and duplicate activation', async () => {
    const jobs = createDurableDiscoveryRepository({ database })
    const store = createFinancialRevalidationRepository(database)
    await database.query("DELETE FROM atlas_investment_discovery_provider_state WHERE payload->>'organizationId'=$1", [scope.organizationId])
    const gate = await jobs.acquireGate(clock())
    const first = { symbol: 'AAPL', verifiedAt: clock(), expiresAt: new Date(Date.now() + 3600_000).toISOString(), financialEvidenceId: 'first' }
    const revised = { ...first, financialEvidenceId: 'revised' }
    expect(await store.append(scope, first, 'wrong-token')).toBe(false)
    expect(await store.append(scope, first, gate)).toBe(true)
    expect(await store.append(scope, revised, gate)).toBe(true)
    expect(await createFinancialRevalidationRepository(database).list(scope)).toMatchObject([{ financialEvidenceId: 'revised' }])
    expect(await store.list({ ...scope, userId: 'other-owner' })).toEqual([])
    expect(await store.list({ ...scope, organizationId: 'other-org' })).toEqual([])
    expect(await store.list({ ...scope, teamWorkspaceId: 'team-a' })).toEqual([])
    const { rows: [stored] } = await database.query(`SELECT count(*)::int AS count
      FROM atlas_investment_discovery_provider_state WHERE payload->>'financialEvidenceId' IN ('first','revised')`)
    expect(stored.count).toBe(2)
    expect((await database.query('SELECT count(*)::int AS count FROM atlas_investment_discovery_runs')).rows[0].count).toBe(0)
    await jobs.releaseGate(gate, clock())
    expect(await store.append(scope, revised, gate)).toBe(false)
  })
})
