import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { randomUUID } from 'node:crypto'
import { MIGRATIONS } from '../lib/db/migrations.js'
import { createLongTermRecommendationRepository } from '../lib/intelligence/longTermRecommendationRepository.js'
import { createPostgresRepository } from '../lib/db/postgresRepository.js'
import { RESEARCH_OBSERVATION_ACCOUNT, RESEARCH_OBSERVATION_DOMAIN, RESEARCH_OBSERVATION_VERSION,
  RESEARCH_OBSERVATION_BOUNDARIES, RESEARCH_EVIDENCE_ONLY } from '../lib/intelligence/researchObservationContract.js'

const databaseUrl = process.env.ATLAS_RESEARCH_TEST_DATABASE_URL
const NOW = '2026-12-20T12:00:00.000Z'
const NEXT = '2026-12-21T12:00:00.000Z'
const scoped = { organizationId: 'test-research-' + randomUUID(), teamWorkspaceId: 'team-a', userId: 'research-user',
  accountId: RESEARCH_OBSERVATION_ACCOUNT, decisionDomain: RESEARCH_OBSERVATION_DOMAIN }
const source = { ...scoped, version: RESEARCH_OBSERVATION_VERSION, eligibility: 'RESEARCH_QUALIFIED',
  symbol: 'AAPL', observedAt: NOW, research: { symbol: 'AAPL', stage: 'RESEARCH_QUALIFIED', expiresAt: '2026-12-20T18:00:00Z' },
  sources: { price: null }, boundaries: RESEARCH_OBSERVATION_BOUNDARIES }
// Keep the execution explicitly opt-in and reject every non-dedicated database.
describe.skipIf(!databaseUrl)('research observations on the existing PostgreSQL schema', () => {
  let pool
  let records
  beforeAll(async () => {
    const url = new URL(databaseUrl)
    if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.port !== '26924'
      || url.username !== 'atlas_research_test' || url.pathname !== '/atlas_research_test') throw new Error('Dedicated loopback research test database required.')
    pool = new pg.Pool({ connectionString: databaseUrl })
    const statements = MIGRATIONS.flatMap(migration => migration.statements).filter(sql =>
      /(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE|ON) atlas_operator_actions\b/.test(sql))
    for (const sql of statements) await pool.query(sql)
    records = createLongTermRecommendationRepository({ database: { connected: true, query: (...params) => pool.query(...params) } })
  })
  afterAll(async () => { await pool?.end() })

  it('atomically preserves the first baseline and daily observation, scopes reads, and rejects cross-tenant appends', async () => {
    const params = { scope: scoped, reviewedByUserId: scoped.userId, reviewedAt: NOW, reviewConfirmed: true }
    const [a, b] = await Promise.all([records.saveResearchBaseline({ ...params, evidence: source }),
      records.saveResearchBaseline({ ...params, evidence: { ...source, sources: { price: { value: 999 } } } })])
    expect(a.record.id).toBe(b.record.id)
    expect([a.idempotent, b.idempotent].sort()).toEqual([false, true])
    const baseline = a.record
    const sample = { status: RESEARCH_EVIDENCE_ONLY, classification: RESEARCH_EVIDENCE_ONLY, observedAt: NEXT, symbol: 'AAPL',
      researchOnly: true, research: { stage: 'SCREENED' }, boundaries: RESEARCH_OBSERVATION_BOUNDARIES }
    for (const other of [{ ...scoped, organizationId: 'other-org' }, { ...scoped, teamWorkspaceId: 'other-team' }, { ...scoped, userId: 'other-user' }]) {
      expect(await records.listHistory({ scope: other, symbol: 'AAPL' })).toEqual([])
      expect(await records.listResearchBaselines({ scope: other })).toEqual([])
      expect(await records.findReviewed({ scope: other, recordId: baseline.id, symbol: 'AAPL' })).toBeNull()
      expect(await records.saveObservation({ scope: other, recommendationRecord: baseline, observation: sample })).toBeNull()
    }
    expect(await records.saveObservation({ scope: scoped, recommendationRecord: baseline, observation: { ...sample, observedAt: NOW } })).toBeNull()
    const [one, duplicate] = await Promise.all([records.saveObservation({ scope: scoped, recommendationRecord: baseline, observation: sample }),
      records.saveObservation({ scope: scoped, recommendationRecord: baseline, observation: { ...sample, research: { stage: 'RESEARCH_QUALIFIED' } } })])
    expect(one.record.id).toBe(duplicate.record.id)
    expect([one.idempotent, duplicate.idempotent].sort()).toEqual([false, true])
    const reopened = createLongTermRecommendationRepository({ database: { connected: true, query: (...params) => pool.query(...params) } })
    expect(await reopened.listHistory({ scope: scoped, symbol: 'AAPL' })).toEqual([baseline])
    expect(await reopened.listResearchBaselines({ scope: scoped })).toEqual([baseline])
    expect(await reopened.listObservations({ scope: scoped, recordId: baseline.id, symbol: 'AAPL' })).toEqual([one.record])
    const financialScope = { ...scoped, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }
    expect(await reopened.listHistory({ scope: financialScope, symbol: 'AAPL' })).toEqual([])
    expect(await reopened.listObservations({ scope: financialScope, recordId: baseline.id, symbol: 'AAPL' })).toEqual([])
    const actionId = 'existing-paper-action-' + randomUUID()
    await pool.query('INSERT INTO atlas_operator_actions (id, payload, organization_id, team_workspace_id, user_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6)',
      [actionId, { accountId: 'paper-portfolio' }, scoped.organizationId, scoped.teamWorkspaceId, scoped.userId, '2026-12-19T12:00:00Z'])
    const operatorActions = createPostgresRepository({ database: { connected: true, query: (...params) => pool.query(...params) } }).getStore('operatorActions')
    expect((await operatorActions.listScoped({ ...scoped, limit: 1 })).map(row => row.id)).toEqual([actionId])
    expect(await operatorActions.getScoped(baseline.id, scoped)).toBeNull()
    expect(await operatorActions.get(baseline.id)).toBeNull()
  })

  it('enforces the comparative deadline at insert and preserves first-writer uniqueness', async () => {
    const tenant = { ...scoped, organizationId: 'test-comparative-' + randomUUID() }
    const databaseNow = new Date((await pool.query('SELECT clock_timestamp() AS now')).rows[0].now).getTime()
    const iso = offset => new Date(databaseNow + offset).toISOString()
    const price = (symbol, asOf) => ({ symbol, asOf, value: 100, source: 'fixture-provider', dataStatus: 'LIVE', currency: 'USD', mic: symbol === 'VTI' ? 'ARCX' : 'XNAS' })
    const comparative = (observedAt, quoteAt) => ({ ...source, observedAt, requireAlignedBenchmark: true,
      research: { ...source.research, expiresAt: iso(600_000) }, sources: { price: price('AAPL', quoteAt) },
      benchmark: { status: 'CAPTURED_AT_SAVE_REVIEW', mark: price('VTI', quoteAt) } })
    const save = (evidence, scope = tenant) => records.saveResearchBaseline({ evidence, scope, reviewedByUserId: scope.userId,
      reviewedAt: evidence.observedAt, reviewConfirmed: true })
    // Both prices were valid at application capture but have expired at actual persistence.
    expect(await save(comparative(iso(-100_000), iso(-100_000)))).toEqual({ code: 'research_comparative_quotes_required' })
    expect(await records.listHistory({ scope: tenant, symbol: 'AAPL' })).toEqual([])
    const current = comparative(iso(-1000), iso(-2000))
    const [a, b] = await Promise.all([save(current), save(current)])
    expect(a.record.id).toBe(b.record.id)
    expect([a.idempotent, b.idempotent].sort()).toEqual([false, true])
    expect(a.record.payload.evidence).toMatchObject({ requireAlignedBenchmark: true, sources: current.sources, benchmark: current.benchmark })
    expect(await records.listHistory({ scope: { ...tenant, userId: 'other' }, symbol: 'AAPL' })).toEqual([])
    const standaloneTenant = { ...tenant, organizationId: 'test-standalone-' + randomUUID() }
    const standalone = { ...current, requireAlignedBenchmark: false, benchmark: { status: 'UNAVAILABLE' } }
    const first = await save(standalone, standaloneTenant)
    expect(await save(current, standaloneTenant)).toEqual({ code: 'research_comparative_baseline_conflict' })
    expect(await records.listHistory({ scope: standaloneTenant, symbol: 'AAPL' })).toEqual([first.record])
  })
})
