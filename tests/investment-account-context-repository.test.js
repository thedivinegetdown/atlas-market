import { describe, expect, it, vi } from 'vitest'
import { createInvestmentAccountContextRepository } from '../lib/investment/investmentAccountContextRepository.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'

const scope = () => ({ organizationId: 'org-a', teamWorkspaceId: 'team-a', userId: 'owner-a', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' })
const snapshot = normalizeOwnerPortfolioInput({ decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2026-11-29', cashUsd: 200,
  totalContributionsUsd: 200, holdings: [{ symbol: 'AAPL', quantity: 0.5, averageCostUsd: 190 }] }, { now: '2026-11-29T12:00:00Z' }).data

describe('investment account context repository', () => {
  it('fails closed without durable storage or human review', async () => {
    const disconnected = createInvestmentAccountContextRepository({ database: { connected: false, query: vi.fn() } })
    await expect(disconnected.saveSnapshot({ snapshot, scope: scope(), reviewedByUserId: 'owner-a', reviewedAt: '2026-11-29T12:00:00Z', reviewConfirmed: true }))
      .resolves.toMatchObject({ ok: false, code: 'investment_account_persistence_unavailable' })
    const repository = createInvestmentAccountContextRepository({ database: { connected: true, query: vi.fn() } })
    await expect(repository.saveSnapshot({ snapshot, scope: scope(), reviewedByUserId: 'owner-a', reviewedAt: '2026-11-29T12:00:00Z', reviewConfirmed: false }))
      .resolves.toMatchObject({ ok: false, code: 'human_save_review_required' })
  })

  it('inserts immutable content-addressed snapshots and handles exact repeats idempotently', async () => {
    const row = { id: 'snapshot-v1', payload: { snapshot }, created_at: '2026-11-29T12:00:00Z' }
    const query = vi.fn().mockResolvedValueOnce({ rows: [row] })
    const repository = createInvestmentAccountContextRepository({ database: { connected: true, query } })
    await expect(repository.saveSnapshot({ snapshot, scope: scope(), reviewedByUserId: 'owner-a', reviewedAt: '2026-11-29T12:00:00Z', reviewConfirmed: true }))
      .resolves.toMatchObject({ ok: true, idempotent: false, record: row })
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT (id) DO NOTHING')
    expect(query.mock.calls[0][1]).toEqual(expect.arrayContaining(['org-a', 'team-a', 'owner-a']))

    const repeatQuery = vi.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [row] })
    const repeat = createInvestmentAccountContextRepository({ database: { connected: true, query: repeatQuery } })
    await expect(repeat.saveSnapshot({ snapshot, scope: scope(), reviewedByUserId: 'owner-a', reviewedAt: '2026-11-29T12:00:00Z', reviewConfirmed: true }))
      .resolves.toMatchObject({ ok: true, idempotent: true })
  })

  it('loads only the latest physically and logically scoped account snapshot', async () => {
    const query = vi.fn(async () => ({ rows: [{ id: 'latest' }] }))
    await createInvestmentAccountContextRepository({ database: { connected: true, query } }).getLatest({ scope: scope() })
    expect(query.mock.calls[0][0]).toContain("payload->>'accountId' = $5")
    expect(query.mock.calls[0][1]).toEqual(['org-a', 'team-a', 'owner-a', 'investment-account-context-v1', 'fidelity-roth-ira', 'LONG_TERM_INVESTMENT'])
  })
})
