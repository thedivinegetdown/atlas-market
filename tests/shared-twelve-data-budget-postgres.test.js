import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPgPoolClient } from '../lib/db/pgClient.js'
import { MIGRATIONS } from '../lib/db/migrations.js'
import { recordTwelveDataCooldown, reserveDashboardCredits } from '../lib/market/dashboardCreditReservation.js'

const url = process.env.ATLAS_QUOTE_BUDGET_TEST_DATABASE_URL
const id = 'dashboard-twelvedata-budget-v1'
const isolated = url && new URL(url).hostname === '127.0.0.1' && new URL(url).pathname === '/atlas_quote_budget_test'

describe.skipIf(!isolated)('shared Twelve Data quota on isolated PostgreSQL', () => {
  let database
  beforeAll(async () => {
    database = createPgPoolClient({ connectionString: url, env: { DATABASE_SSL_MODE: 'disable' } })
    const statements = MIGRATIONS.flatMap(migration => migration.statements).filter(sql =>
      /(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE|ON) atlas_operator_actions\b/.test(sql))
    for (const sql of statements) await database.query(sql)
  })
  afterAll(async () => { await database?.end() })

  it('preserves prior reservations, serializes competing consumers and retains a shared cooldown', async () => {
    await database.query('DELETE FROM atlas_operator_actions WHERE id = $1', [id])
    const seeded = await database.query(`INSERT INTO atlas_operator_actions (id, status, severity, payload, created_at, updated_at)
      SELECT $1, 'active', 'information', jsonb_build_object('minute',floor(extract(epoch FROM statement_timestamp())/60)-1,
        'day',floor(extract(epoch FROM statement_timestamp())/86400),'minuteCredits',5,'dayCredits',5),
        statement_timestamp() - interval '1 second', statement_timestamp() - interval '1 second' RETURNING id`, [id])
    expect(seeded.rows[0]?.id).toBe(id)
    const results = await Promise.all(Array.from({ length: 10 }, () => reserveDashboardCredits(database, 1)))
    expect(results.filter(Boolean).length).toBeLessThanOrEqual(3)
    const reserved = 5 + results.filter(Boolean).length
    const { rows: [record] } = await database.query('SELECT payload FROM atlas_operator_actions WHERE id = $1', [id])
    expect(record.payload.dayCredits).toBe(reserved)
    expect(record.payload.minuteEvents.reduce((sum, event) => sum + event.credits, 0)).toBe(reserved)
    expect(await reserveDashboardCredits(database, 0, true)).toBe(true)
    expect(await reserveDashboardCredits(database, 0, true)).toBe(false)
    await recordTwelveDataCooldown(database, 60)
    expect(await reserveDashboardCredits(database, 1)).toBe(false)
    const { rows: [updated] } = await database.query('SELECT payload FROM atlas_operator_actions WHERE id = $1', [id])
    expect(updated.payload.dayCredits).toBe(reserved)
    expect(Date.parse(updated.payload.providerCooldownUntil)).toBeGreaterThan(Date.now())
  })
})
