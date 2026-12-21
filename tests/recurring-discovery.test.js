import { describe, expect, it, vi } from 'vitest'
import { nextWeeklyDiscoveryTime } from '../lib/discovery/recurringDiscoveryPolicy.js'
import { readWeeklyDiscoveryApproval } from '../lib/discovery/recurringDiscoveryActivation.js'
import { runRestrictedRecurringDiscovery } from '../lib/discovery/restrictedRecurringDiscovery.js'
import { DISCOVERY_CYCLE_TARGETS } from '../lib/discovery/researchUniverse.js'
import { RECURRING_DISCOVERY_ACCESS_MIGRATION } from '../lib/db/recurringDiscoveryMigration.js'
import { scanMigrationSafety } from '../scripts/release-verify.mjs'

const START = Date.parse('2026-12-21T11:00:00Z')
const env = { LIVE_BROKER_EXECUTION: 'NEVER', TRADING_MODE: 'paper', SEC_USER_AGENT: 'Atlas Test test@example.invalid',
  ATLAS_DISCOVERY_APPROVAL: JSON.stringify({ enabled: true, weeklyRecurring: true, reference: 'fixture-weekly', expiresAt: '2026-12-28T12:00:00Z',
    providerAllowance: { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 2, secPerDay: 220 } }) }

describe('weekly discovery contract', () => {
  it('targets Monday at 6 Eastern across daylight-saving transitions', () => {
    expect(nextWeeklyDiscoveryTime('2026-03-07T12:00:00Z')).toBe('2026-03-09T10:00:00.000Z')
    expect(nextWeeklyDiscoveryTime('2026-10-31T12:00:00Z')).toBe('2026-11-02T11:00:00.000Z')
    expect(nextWeeklyDiscoveryTime('2026-12-21T11:01:00Z')).toBe('2026-12-28T11:00:00.000Z')
  })
  it('requires separately scoped weekly consent with fixed provider allowances and expiry', () => {
    expect(readWeeklyDiscoveryApproval(env, START)).toBeTruthy()
    for (const override of [{ weeklyRecurring: false }, { expiresAt: '2027-02-01T00:00:00Z' },
      { providerAllowance: { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 2, secPerDay: 4 } }]) {
      expect(readWeeklyDiscoveryApproval({ ...env, ATLAS_DISCOVERY_APPROVAL: JSON.stringify({ ...JSON.parse(env.ATLAS_DISCOVERY_APPROVAL), ...override }) }, START)).toBeNull()
    }
    expect(readWeeklyDiscoveryApproval({ ...env, ATLAS_LONG_TERM_MONITOR_APPROVAL: 'enabled' }, START)).toBeNull()
    expect(readWeeklyDiscoveryApproval(env, Date.parse('2026-12-29T12:00:00Z'))).toBeNull()
  })
  it('keeps the pilot role unchanged and grants only the scoped recurring RPC', () => {
    const sql = RECURRING_DISCOVERY_ACCESS_MIGRATION.statements.join('\n')
    expect(scanMigrationSafety(sql).ok).toBe(true)
    expect(sql).toContain('CREATE ROLE atlas_discovery_recurring NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS')
    expect(sql).not.toMatch(/ALTER TABLE public\.|GRANT (?:SELECT|INSERT|UPDATE|ALL) ON (?:TABLE )?public\./i)
    expect(sql).toContain('REVOKE ALL ON FUNCTION atlas_discovery_private.recurring_call(text,text,jsonb) FROM PUBLIC')
  })
  it('completes a paced 110-target cold-cycle time model inside the work deadline', async () => {
    let now = START
    let index = 0
    let due = START
    let reserved = 0
    const clock = () => new Date(now).toISOString()
    const repository = { connected: true, query: vi.fn(async (_sql, [, operation]) => {
      const result = operation === 'admit' ? { sessionToken: 'fixture', deadline: new Date(START + 115 * 60_000).toISOString() }
        : operation === 'inspect' ? { status: 'queued', dueAt: new Date(due).toISOString() } : operation === 'reserve' ? true : null
      return { rows: [{ result }] }
    }) }
    const outcome = await runRestrictedRecurringDiscovery({ repository, env, clock, wait: async ms => { now += ms },
      workerFactory: ({ reserveProviderCapacity }) => async () => {
        const target = DISCOVERY_CYCLE_TARGETS[index++]
        if (target.maxSecRequests) {
          expect(await reserveProviderCapacity({ maxQuoteRequests: 0, maxSecRequests: 2 })).toEqual({ allowed: true })
          reserved += 2
          now += 2000 // measured pilot research step, modeled per issuer
        }
        due = now + 2000
        return { status: index === 110 ? 'COMPLETED' : 'QUEUED' }
      } })
    expect(outcome.status).toBe('COMPLETED')
    expect(index).toBe(110)
    expect(reserved).toBe(216)
    expect(now - START).toBeLessThan(110 * 60_000)
  })
  it('stops before the deadline and never retries a denied provider allocation', async () => {
    let now = START
    const clock = () => new Date(now).toISOString()
    const repository = { connected: true, query: vi.fn(async (_sql, [, operation]) => ({ rows: [{ result:
      operation === 'admit' ? { sessionToken: 'fixture', deadline: new Date(START + 115 * 60_000).toISOString() }
        : operation === 'inspect' ? { status: 'queued', dueAt: clock() } : null }] })) }
    const worker = vi.fn(async () => { now += 114 * 60_000; return { status: 'QUEUED' } })
    expect(await runRestrictedRecurringDiscovery({ repository, env, clock, wait: async ms => { now += ms }, workerFactory: () => worker })).toEqual({ status: 'PARTIAL' })
    expect(worker).toHaveBeenCalledOnce()
    now = START
    const reserve = vi.fn(async ({ reserveProviderCapacity }) => { await reserveProviderCapacity({ maxQuoteRequests: 0, maxSecRequests: 2 }); return { status: 'QUEUED' } })
    expect(await runRestrictedRecurringDiscovery({ repository, env, clock, wait: async ms => { now += ms }, workerFactory: options => () => reserve(options) })).toEqual({ status: 'PROVIDER_BUDGET_PAUSED' })
    expect(reserve).toHaveBeenCalledOnce()
  })
})
