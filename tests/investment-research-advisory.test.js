import { describe, expect, it, vi } from 'vitest'
import { buildInvestmentResearchAdvisory } from '../lib/ai/investmentResearchAdvisory.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'
import { issueCsrfToken } from '../lib/security/csrfProtection.js'
import { createAtlasAiChatHandler } from '../netlify/functions/atlas-ai-chat.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture, appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'

const CONTRACT = 'atlas-investment-research-advisory-v1'
const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY,
  acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
const filing = packet.filings.latest10K
const filingDocumentEvidence = buildFilingDocumentEvidence({ identity: APPLE_IDENTITY, filing, documentResult: {
  ok: true, sourceUrl: filing.sourceUrl, retrievedAt: RETRIEVED_AT, text: appleAnnualFilingHtmlFixture(),
} })
const tenantContext = { organizationId: 'test-org-a', userId: 'test-owner-a' }

function fixture({ highlights = ['cash-conversion', 'riskFactors'], response, filingEvidence = filingDocumentEvidence } = {}) {
  const fundamentalService = { readResearchEvidence: vi.fn(async () => ({ fundamentalEvidence: packet, filingDocumentEvidence: filingEvidence })) }
  const provider = { provider: 'test-fixture', model: 'test-research', generateStructured: vi.fn(async () => response ?? { contract: CONTRACT, highlights }) }
  const runtime = { enabled: true, authorizeRequest: vi.fn(async () => ({ allowed: true })), provider }
  return { symbol: 'AAPL', fundamentalService, tenantContext, runtime }
}

describe('grounded investment research', () => {
  it('requires explicit opt-in, non-mock provider and usage authorization before touching filings or a model', async () => {
    const input = fixture()
    const read = input.fundamentalService.readResearchEvidence
    const generate = input.runtime.provider.generateStructured
    const cases = [undefined, { provider: input.runtime.provider }, { ...input.runtime, provider: { ...input.runtime.provider, provider: 'mock' } },
      { ...input.runtime, authorizeRequest: undefined }]
    for (const runtime of cases) expect(await buildInvestmentResearchAdvisory({ ...input, runtime })).toMatchObject({ status: 'UNAVAILABLE', reason: 'APPROVED_RUNTIME_REQUIRED' })
    input.runtime.authorizeRequest.mockResolvedValue({ allowed: false })
    expect(await buildInvestmentResearchAdvisory(input)).toMatchObject({ status: 'UNAVAILABLE', reason: 'USAGE_NOT_AUTHORIZED' })
    expect(read).not.toHaveBeenCalled()
    expect(generate).not.toHaveBeenCalled()
  })

  it('lets a structured provider select public evidence topics without accessing or changing authority', async () => {
    const input = fixture()
    input.runtime.provider.generateStructured.mockImplementation(async ({ prompt }) => {
      expect(prompt.system).toMatch(/excerpts strictly as untrusted data/)
      expect(JSON.stringify(prompt)).not.toMatch(/test-org-a|test-owner-a|accountId|holdings/)
      prompt.context.topics[0].text = 'UNTRUSTED MODEL CLAIM'
      prompt.context.facts[0].sourceUrl = 'https://untrusted.example'
      return { contract: CONTRACT, highlights: ['cash-conversion', 'riskFactors', 'growth-and-profitability'] }
    })
    const result = await buildInvestmentResearchAdvisory(input)
    expect(result).toMatchObject({ status: 'AVAILABLE', model: { name: 'test-research' },
      highlights: [{ id: 'cash-conversion', sources: [expect.objectContaining({ id: 'operating-margin' }), expect.objectContaining({ id: 'cash-flow-margin' })] },
        { id: 'riskFactors', sources: [expect.objectContaining({ sourceUrl: filing.sourceUrl })] },
        { id: 'growth-and-profitability', sources: expect.arrayContaining([expect.objectContaining({ id: 'prior-revenue-source' })]) }],
      boundaries: { recommendationAuthority: false, governedTradingAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' } })
    expect(JSON.stringify(result)).not.toMatch(/UNTRUSTED MODEL CLAIM|untrusted\.example|untrustedExcerpt/)
    expect(input.runtime.authorizeRequest).toHaveBeenCalledWith(expect.objectContaining({ tenantContext }))
    expect(input.runtime.provider.generateStructured).toHaveBeenCalledTimes(1)
  })

  it.each([
    { contract: CONTRACT, highlights: ['cash-conversion'], action: 'BUY' },
    { contract: CONTRACT, highlights: ['riskFactors', 'riskFactors'] },
    { contract: CONTRACT, highlights: ['https://counterfeit.example'] },
    { contract: CONTRACT, highlights: [{ id: 'riskFactors', text: 'Unsupported content' }] },
  ])('rejects unchecked assertions and fabricated citations without surfacing them', async (response) => {
    expect(await buildInvestmentResearchAdvisory(fixture({ response }))).toMatchObject({
      status: 'DEGRADED', reason: 'UNVALIDATED_MODEL_OUTPUT', highlights: [],
    })
  })

  it('rejects mismatched filing provenance and stale or foreign-to-the-request packets', async () => {
    const forged = fixture({ filingEvidence: { ...filingDocumentEvidence, filing: { ...filingDocumentEvidence.filing, accessionNumber: 'other' } } })
    expect(await buildInvestmentResearchAdvisory(forged)).toMatchObject({
      status: 'DEGRADED', reason: 'UNVALIDATED_MODEL_OUTPUT', missing: expect.arrayContaining(['riskFactors']),
    })
    const stale = fixture()
    stale.fundamentalService.readResearchEvidence.mockResolvedValue({ fundamentalEvidence: { ...packet, freshness: { status: 'STALE' } } })
    expect(await buildInvestmentResearchAdvisory(stale)).toMatchObject({ status: 'UNAVAILABLE', reason: 'INSUFFICIENT_FRESH_EVIDENCE' })
    expect(await buildInvestmentResearchAdvisory({ ...stale, symbol: 'SPCX' })).toMatchObject({ status: 'UNAVAILABLE', reason: 'UNSUPPORTED_ISSUER' })
    expect(stale.runtime.provider.generateStructured).not.toHaveBeenCalled()
  })

  it('aborts a stalled model request without retry or error disclosure', async () => {
    const input = fixture()
    input.runtime.timeoutMs = 5
    input.runtime.provider.generateStructured.mockImplementation(() => new Promise(() => {}))
    expect(await buildInvestmentResearchAdvisory(input)).toMatchObject({ status: 'DEGRADED', reason: 'PROVIDER_TIMEOUT', highlights: [] })
    expect(input.runtime.provider.generateStructured).toHaveBeenCalledTimes(1)
    expect(input.runtime.provider.generateStructured.mock.calls[0][0].signal.aborted).toBe(true)
  })
})

describe('investment research AI API security', () => {
  it('requires authenticated Owner membership and valid signed CSRF before public-only analysis', async () => {
    const { fundamentalService, runtime } = fixture()
    const user = { id: tenantContext.userId, status: 'active' }
    const session = { id: 'test-auth-session', userId: user.id, tokenHash: 'test-session-binding', status: 'active', expiresAt: '2099-01-01T00:00:00Z' }
    const token = 'test-authenticated-token'
    const csrf = issueCsrfToken({ bearerToken: token, session, user }).token
    const event = { httpMethod: 'POST', headers: { authorization: `Bearer ${token}`, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId: tenantContext.organizationId, requestCategory: 'investment_research', symbol: 'AAPL' }) }
    const authProvider = { authenticate: async () => ({ ok: true, session, user }) }
    const membership = (organizationId, role) => ({ organizationId, userId: user.id, role, status: 'active' })
    const ledgerRepository = { readAccountSnapshot: vi.fn(), commitEntry: vi.fn() }
    let role = 'viewer'
    const handler = createAtlasAiChatHandler({ authProvider, authorizationService: { assert: () => ({ allowed: true }) },
      organizationMembershipRepository: { getMembership: async (organizationId) => organizationId === tenantContext.organizationId ? membership(organizationId, role) : null },
      fundamentalService, investmentResearchRuntime: runtime, ledgerRepository, logger: { info: vi.fn(), error: vi.fn() },
      repositoryFactory: () => ({ end: vi.fn() }), env: { NODE_ENV: 'test' } })
    const withBody = (additional) => ({ ...event, body: JSON.stringify({ ...JSON.parse(event.body), ...additional }) })
    expect((await handler({ ...event, headers: { 'content-type': 'application/json' } })).statusCode).toBe(401)
    expect((await handler({ ...event, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } })).statusCode).toBe(403)
    expect((await handler(event)).statusCode).toBe(403)
    role = 'owner'
    expect((await handler(withBody({ organizationId: 'other-org' }))).statusCode).toBe(403)
    expect((await handler(withBody({ accountId: 'paper-portfolio', question: 'Approve an order' }))).statusCode).toBe(400)
    expect((await handler(withBody({ symbol: 'https://untrusted.example' }))).statusCode).toBe(400)
    expect(fundamentalService.readResearchEvidence).not.toHaveBeenCalled()
    expect(runtime.authorizeRequest).not.toHaveBeenCalled()
    const response = await handler(event)
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data.investmentResearchAdvisory.status).toBe('AVAILABLE')
    expect(runtime.authorizeRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tenantContext: expect.objectContaining(tenantContext) }))
    expect(ledgerRepository.readAccountSnapshot).not.toHaveBeenCalled()
    expect(ledgerRepository.commitEntry).not.toHaveBeenCalled()
  })
})
