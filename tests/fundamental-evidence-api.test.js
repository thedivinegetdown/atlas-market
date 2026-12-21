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
  it('is authenticated, organization-scoped, GET-only and accepts only supported bound issuers', async () => {
    const read = vi.fn(async () => ({ status: 'AVAILABLE' }))
    const handler = createFundamentalEvidenceHandler(options(read))
    expect((await handler({ ...event({ symbol: 'AAPL' }), headers: {} })).statusCode).toBe(401)
    expect((await handler(event({ symbol: 'AAPL', organizationId: 'org-other' }))).statusCode).toBe(403)
    const microsoft = await handler(event({ symbol: 'MSFT' }))
    expect(microsoft.statusCode).toBe(200)
    expect(read).toHaveBeenCalledExactlyOnceWith('MSFT')
    expect((await handler(event({ symbol: 'NU' }))).statusCode).toBe(400)
    expect((await handler(event({ symbol: 'SPCX' }))).statusCode).toBe(400)
    expect((await handler(event({ symbol: 'OTCM' }))).statusCode).toBe(400)
    expect((await handler(event({ symbol: 'AAPL', url: 'https://example.test' }))).statusCode).toBe(400)
    expect((await handler(event({ symbol: 'AAPL' }, 'POST'))).statusCode).toBe(405)
    read.mockClear()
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
    await expect(client.getFundamentalResearchEvidence('AAPL')).resolves.toMatchObject({ fundamentalEvidence: { symbol: 'AAPL' } })
    expect(transport).toHaveBeenCalledTimes(2)
  })

  it('permits the bounded quarterly filing option only through the existing authenticated GET', async () => {
    const readResearchEvidence = vi.fn(async () => ({ fundamentalEvidence: { status: 'AVAILABLE' }, quarterlyFilingDocumentEvidence: { status: 'AVAILABLE' } }))
    const handler = createFundamentalEvidenceHandler({ ...options(), serviceFactory: () => ({ readResearchEvidence }) })
    expect((await handler({ ...event({ symbol: 'AAPL', includeQuarterly: 'true' }), headers: {} })).statusCode).toBe(401)
    expect((await handler(event({ symbol: 'AAPL', includeQuarterly: 'true', organizationId: 'org-other' }))).statusCode).toBe(403)
    expect((await handler(event({ symbol: 'AAPL', includeQuarterly: 'arbitrary' }))).statusCode).toBe(400)
    expect((await handler(event({ symbol: 'AAPL', includeQuarterly: 'true' }, 'POST'))).statusCode).toBe(405)
    expect(readResearchEvidence).not.toHaveBeenCalled()
    const response = await handler(event({ symbol: 'AAPL', includeQuarterly: 'true' }))
    expect(response.statusCode).toBe(200)
    expect(readResearchEvidence).toHaveBeenCalledExactlyOnceWith('AAPL', { includeQuarterly: true })
    expect(JSON.parse(response.body).data).toMatchObject({ readOnly: true, recommendationAuthority: false, governedTradingAuthority: false })
  })

  it('keeps thesis history and explicit Save Review on separate authenticated methods', async () => {
    const transport = vi.fn(async (url) => ({ ok: true, status: 200, json: async () => url.endsWith('/csrf-token')
      ? ({ ok: true, data: { token: 'csrf-test', expiresAt: '2099-01-01T00:00:00Z' } })
      : ({ ok: true, data: { versions: [] } }) }))
    const client = createWorkspaceApiClient({ fetchImpl: transport, accessTokenProvider: () => 'session' })
    await client.getInvestmentThesisVersions('AAPL')
    expect(transport.mock.calls[0][0]).toBe('/.netlify/functions/investment-theses?symbol=AAPL&organizationId=org-atlas-local&accountId=fidelity-roth-ira')
    expect(transport.mock.calls[0][1]).toMatchObject({ method: 'GET' })
    await client.saveReviewedInvestmentThesis({ symbol: 'AAPL', reviewFingerprint: 'review-v1', assumptionProfileVersion: 'assumptions-v1' })
    expect(transport.mock.calls[1][0]).toBe('/.netlify/functions/csrf-token')
    expect(transport.mock.calls[2][0]).toBe('/.netlify/functions/investment-theses')
    expect(transport.mock.calls[2][1]).toMatchObject({ method: 'POST', headers: expect.objectContaining({ 'x-csrf-token': 'csrf-test' }), body: JSON.stringify({ organizationId: 'org-atlas-local', symbol: 'AAPL', accountId: 'fidelity-roth-ira', reviewConfirmed: true,
      expectedReviewFingerprint: 'review-v1', expectedAssumptionProfileVersion: 'assumptions-v1' }) })
  })
})
