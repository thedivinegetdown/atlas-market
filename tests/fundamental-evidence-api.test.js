import { describe, expect, it, vi } from 'vitest'
import { createFundamentalEvidenceHandler } from '../netlify/functions/fundamental-evidence.js'
import { createWorkspaceApiClient } from '../src/api/workspaceApiClient.js'

const options = (read = vi.fn(async () => ({ version: 'fundamental-evidence-packet-v1', status: 'AVAILABLE' }))) => ({
  serviceFactory: () => ({ read }),
  organizationMembershipRepository: { getMembership: vi.fn(async (_organizationId, userId) => ({ organizationId: 'org-atlas-local', userId, role: 'owner', status: 'active' })) },
  repositoryFactory: () => ({ end: vi.fn() }),
  logger: { info: vi.fn(), error: vi.fn() },
  env: {},
})
const event = (query = {}, method = 'GET') => ({ httpMethod: method, headers: { authorization: 'Bearer private-session' }, queryStringParameters: { organizationId: 'org-atlas-local', ...query } })

describe('Fundamental Evidence API boundary', () => {
  it('is authenticated, organization-scoped, GET-only and accepts only the bound issuer', async () => {
    const read = vi.fn(async () => ({ status: 'AVAILABLE' }))
    const handler = createFundamentalEvidenceHandler(options(read))
    expect((await handler({ ...event({ symbol: 'AAPL' }), headers: {} })).statusCode).toBe(401)
    expect((await handler(event({ symbol: 'AAPL', organizationId: 'org-other' }))).statusCode).toBe(403)
    expect((await handler(event({ symbol: 'MSFT' }))).statusCode).toBe(400)
    expect((await handler(event({ symbol: 'AAPL', url: 'https://example.test' }))).statusCode).toBe(400)
    expect((await handler(event({ symbol: 'AAPL' }, 'POST'))).statusCode).toBe(405)
    expect(read).not.toHaveBeenCalled()
    const response = await handler(event({ symbol: 'AAPL' }))
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data).toMatchObject({ fundamentalEvidence: { status: 'AVAILABLE' }, readOnly: true, governedTradingAuthority: false })
    expect(read).toHaveBeenCalledExactlyOnceWith('AAPL')
  })

  it('uses the authenticated workspace client without a mutation or arbitrary URL', async () => {
    const transport = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { fundamentalEvidence: { symbol: 'AAPL' } } }) }))
    const client = createWorkspaceApiClient({ fetchImpl: transport, accessTokenProvider: () => 'session' })
    await expect(client.getFundamentalEvidence('AAPL')).resolves.toEqual({ symbol: 'AAPL' })
    expect(transport).toHaveBeenCalledExactlyOnceWith('/.netlify/functions/fundamental-evidence?symbol=AAPL&organizationId=org-atlas-local', expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ authorization: 'Bearer session' }) }))
  })
})
