import { describe, expect, it, vi } from 'vitest'
import { createInvestmentAccountContextsHandler } from '../netlify/functions/investment-account-contexts.js'
import { createWorkspaceApiClient } from '../src/api/workspaceApiClient.js'

const membership = (role = 'owner') => ({ getMembership: vi.fn(async (_organizationId, userId) => ({ organizationId: 'org-atlas-local', userId, role, status: 'active' })) })
const event = ({ method = 'GET', query = {}, body } = {}) => ({ httpMethod: method,
  headers: { authorization: 'Bearer private-session', ...(method === 'POST' ? { 'x-csrf-token': 'test-csrf', 'content-type': 'application/json' } : {}) },
  queryStringParameters: { organizationId: 'org-atlas-local', decisionDomain: 'LONG_TERM_INVESTMENT', ...query }, ...(body ? { body: JSON.stringify(body) } : {}) })
const options = (overrides = {}) => ({ accountContextRepository: { getLatest: vi.fn(async () => null), saveSnapshot: vi.fn(async () => ({ ok: true, idempotent: false, record: { id: 'context-v1' } })) },
  organizationMembershipRepository: membership(), repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() },
  env: { NODE_ENV: 'test' }, clock: () => '2026-11-29T12:00:00Z', ...overrides })

describe('investment account context API boundary', () => {
  it('is authenticated and derives the separated account from the decision domain', async () => {
    const configured = options()
    const handler = createInvestmentAccountContextsHandler(configured)
    expect((await handler({ ...event(), headers: {} })).statusCode).toBe(401)
    const response = await handler(event())
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data).toMatchObject({ decisionDomain: 'LONG_TERM_INVESTMENT', accountId: 'fidelity-roth-ira', latest: null, readOnly: true })
    expect(configured.accountContextRepository.getLatest).toHaveBeenCalledWith({ scope: expect.objectContaining({ accountId: 'fidelity-roth-ira', userId: 'local-development:local-operator' }) })
    expect((await handler(event({ query: { decisionDomain: 'PAPER_PORTFOLIO' } }))).statusCode).toBe(400)
  })

  it('requires Owner Save Review and validates an unverified snapshot before persistence', async () => {
    const configured = options()
    const handler = createInvestmentAccountContextsHandler(configured)
    const base = { organizationId: 'org-atlas-local', decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2026-11-29', cashUsd: 200,
      totalContributionsUsd: 200, holdings: [{ symbol: 'AAPL', quantity: 0.5, averageCostUsd: 190 }], fractionalPlanningSymbols: [' msft ', 'aapl', 'AAPL'],
      vtiTargetAllocationPercent: '60' }
    expect((await handler(event({ method: 'POST', body: base }))).statusCode).toBe(400)
    const saved = await handler(event({ method: 'POST', body: { ...base, reviewConfirmed: true, accountId: 'attacker-account' } }))
    expect(saved.statusCode).toBe(200)
    expect(JSON.parse(saved.body).data).toMatchObject({ accountId: 'fidelity-roth-ira', humanSaveReview: true, evidenceClassification: 'OWNER_REPORTED_UNVERIFIED', brokerageConnected: false, liveBrokerExecution: 'NEVER' })
    expect(configured.accountContextRepository.saveSnapshot).toHaveBeenCalledWith(expect.objectContaining({ snapshot: expect.objectContaining({
      accountId: 'fidelity-roth-ira', cashUsd: 200, fractionalPlanningSymbols: ['AAPL', 'MSFT'], vtiTargetAllocationPercent: 60,
      evidenceClassification: 'OWNER_REPORTED_UNVERIFIED',
    }), scope: expect.objectContaining({ accountId: 'fidelity-roth-ira' }), reviewConfirmed: true }))
  })

  it('rejects invalid/future/duplicate holdings and denies non-owner writes', async () => {
    const invalid = options()
    const body = { organizationId: 'org-atlas-local', decisionDomain: 'SWING_TRADE', reviewConfirmed: true, asOfDate: '2026-12-01', cashUsd: 100, holdings: [] }
    expect((await createInvestmentAccountContextsHandler(invalid)(event({ method: 'POST', body }))).statusCode).toBe(400)
    expect((await createInvestmentAccountContextsHandler(invalid)(event({ method: 'POST', body: {
      ...body, asOfDate: '2026-11-29', fractionalPlanningSymbols: ['AAPL'],
    } }))).statusCode).toBe(400)
    expect((await createInvestmentAccountContextsHandler(invalid)(event({ method: 'POST', body: {
      ...body, asOfDate: '2026-11-29', decisionDomain: 'LONG_TERM_INVESTMENT', fractionalPlanningSymbols: ['AAPL:NYSE'],
    } }))).statusCode).toBe(400)
    for (const evidence of [{ vtiTargetAllocationPercent: 30 }, { decisionDomain: 'LONG_TERM_INVESTMENT', vtiTargetAllocationPercent: 101 },
      { decisionDomain: 'LONG_TERM_INVESTMENT', vtiTargetAllocationPercent: true }]) {
      expect((await createInvestmentAccountContextsHandler(invalid)(event({ method: 'POST', body: {
        ...body, asOfDate: '2026-11-29', ...evidence,
      } }))).statusCode).toBe(400)
    }
    expect(invalid.accountContextRepository.saveSnapshot).not.toHaveBeenCalled()
    const denied = options({ organizationMembershipRepository: membership('viewer') })
    const valid = { ...body, asOfDate: '2026-11-29' }
    expect((await createInvestmentAccountContextsHandler(denied)(event({ method: 'POST', body: valid }))).statusCode).toBe(403)
    expect(denied.accountContextRepository.saveSnapshot).not.toHaveBeenCalled()
  })

  it('uses separate authenticated GET and CSRF-protected Save Review client contracts', async () => {
    const transport = vi.fn(async (url) => ({ ok: true, status: 200, json: async () => url.endsWith('/csrf-token')
      ? ({ ok: true, data: { token: 'csrf-context', expiresAt: '2099-01-01T00:00:00Z' } })
      : ({ ok: true, data: { decisionDomain: 'LONG_TERM_INVESTMENT', latest: null } }) }))
    const client = createWorkspaceApiClient({ fetchImpl: transport, accessTokenProvider: () => 'session' })
    await client.getInvestmentAccountContext('LONG_TERM_INVESTMENT')
    expect(transport.mock.calls[0]).toEqual(['/.netlify/functions/investment-account-contexts?organizationId=org-atlas-local&decisionDomain=LONG_TERM_INVESTMENT',
      expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ authorization: 'Bearer session' }) })])
    await client.saveInvestmentAccountContext({ decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2026-11-29', cashUsd: 200,
      totalContributionsUsd: 200, holdings: [], fractionalPlanningSymbols: ['AAPL'], vtiTargetAllocationPercent: 60 })
    expect(transport.mock.calls[1][0]).toBe('/.netlify/functions/csrf-token')
    expect(transport.mock.calls[2][1]).toMatchObject({ method: 'POST', headers: expect.objectContaining({ 'x-csrf-token': 'csrf-context' }),
      body: JSON.stringify({ organizationId: 'org-atlas-local', decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2026-11-29', cashUsd: 200,
        totalContributionsUsd: 200, holdings: [], fractionalPlanningSymbols: ['AAPL'], vtiTargetAllocationPercent: 60, reviewConfirmed: true }) })
  })
})
