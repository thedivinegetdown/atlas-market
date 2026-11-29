import { describe, expect, it, vi } from 'vitest'
import { createInvestmentThesisRepository } from '../lib/research/investmentThesisRepository.js'

const scope = (overrides = {}) => ({ organizationId: 'org-a', teamWorkspaceId: 'team-a', userId: 'owner-a', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', ...overrides })
const thesis = { version: 'structured-investment-thesis-v1', symbol: 'AAPL', status: 'DRAFT_EVIDENCE_ONLY', facts: [], boundaries: { liveBrokerExecution: 'NEVER' } }

describe('investment thesis version repository', () => {
  it('requires explicit human Save Review and a connected durable repository', async () => {
    const disconnected = createInvestmentThesisRepository({ database: { connected: false, query: vi.fn() } })
    await expect(disconnected.saveReviewedVersion({ thesis, scope: scope(), reviewedByUserId: 'owner-a', reviewedAt: '2026-11-29T18:00:00Z', reviewConfirmed: true }))
      .resolves.toEqual({ ok: false, code: 'investment_thesis_persistence_unavailable' })
    const query = vi.fn()
    const repository = createInvestmentThesisRepository({ database: { connected: true, query } })
    await expect(repository.saveReviewedVersion({ thesis, scope: scope(), reviewedByUserId: 'owner-a', reviewedAt: '2026-11-29T18:00:00Z', reviewConfirmed: false }))
      .resolves.toEqual({ ok: false, code: 'human_save_review_required' })
    expect(query).not.toHaveBeenCalled()
  })

  it('appends an immutable tenant/account-scoped version and is idempotent by content', async () => {
    const saved = { id: 'investment-thesis-id', payload: { kind: 'long-term-investment-thesis-version-v1' }, created_at: '2026-11-29T18:00:00Z' }
    const query = vi.fn().mockResolvedValueOnce({ rows: [saved] })
    const repository = createInvestmentThesisRepository({ database: { connected: true, query } })
    const result = await repository.saveReviewedVersion({ thesis, scope: scope(), reviewedByUserId: 'owner-a', reviewedAt: '2026-11-29T18:00:00Z', reviewConfirmed: true })
    expect(result).toEqual({ ok: true, idempotent: false, version: saved })
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT (id) DO NOTHING')
    expect(query.mock.calls[0][0]).not.toContain('DO UPDATE')
    expect(query.mock.calls[0][1]).toEqual(expect.arrayContaining(['org-a', 'team-a', 'owner-a', '2026-11-29T18:00:00Z']))
    expect(query.mock.calls[0][1][1]).toMatchObject({ accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', symbol: 'AAPL' })
  })

  it('filters history by physical tenant scope plus account, domain and symbol', async () => {
    const query = vi.fn(async () => ({ rows: [{ id: 'v1' }] }))
    const repository = createInvestmentThesisRepository({ database: { connected: true, query } })
    await expect(repository.listVersionHistory({ symbol: 'aapl', scope: scope(), limit: 500 })).resolves.toEqual([{ id: 'v1' }])
    expect(query.mock.calls[0][0]).toContain("payload->>'accountId' = $5")
    expect(query.mock.calls[0][0]).toContain("payload->>'symbol' = $7")
    expect(query.mock.calls[0][1]).toEqual(['org-a', 'team-a', 'owner-a', 'long-term-investment-thesis-version-v1', 'fidelity-roth-ira', 'LONG_TERM_INVESTMENT', 'AAPL', 100])
  })
})
