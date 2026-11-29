import { describe, expect, it, vi } from 'vitest'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildStructuredInvestmentThesis } from '../lib/research/investmentThesisEngine.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { createInvestmentThesesHandler } from '../netlify/functions/investment-theses.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'

const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
const valuation = buildValuationAnalysis({ packet, assumptions: getValuationAssumptions('AAPL') })
const reviewFingerprint = buildStructuredInvestmentThesis({ packet, valuation }).reviewFingerprint
const membership = { getMembership: vi.fn(async (_organizationId, userId) => ({ organizationId: 'org-atlas-local', userId, role: 'owner', status: 'active' })) }
const event = ({ method = 'GET', query = {}, body } = {}) => ({ httpMethod: method,
  headers: { authorization: 'Bearer private-session', ...(method === 'POST' ? { 'x-csrf-token': 'test-csrf', 'content-type': 'application/json' } : {}) },
  queryStringParameters: { organizationId: 'org-atlas-local', symbol: 'AAPL', accountId: 'fidelity-roth-ira', ...query },
  ...(body ? { body: JSON.stringify(body) } : {}) })
const options = (overrides = {}) => ({
  fundamentalServiceFactory: () => ({ read: vi.fn(async () => packet) }),
  thesisRepository: { listVersionHistory: vi.fn(async () => []), saveReviewedVersion: vi.fn(async () => ({ ok: true, idempotent: false, version: { id: 'v1' } })) },
  organizationMembershipRepository: membership,
  repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() }, env: { NODE_ENV: 'test' }, ...overrides,
})

describe('Investment thesis API boundary', () => {
  it('lists only authenticated tenant/account-scoped long-term versions', async () => {
    const configured = options()
    const handler = createInvestmentThesesHandler(configured)
    expect((await handler({ ...event(), headers: {} })).statusCode).toBe(401)
    const response = await handler(event())
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data).toMatchObject({ symbol: 'AAPL', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', readOnly: true, versions: [] })
    expect(configured.thesisRepository.listVersionHistory).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'AAPL', scope: expect.objectContaining({ organizationId: 'org-atlas-local', accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }) }))
  })

  it('requires explicit Save Review and exact reviewed evidence before an immutable save', async () => {
    const configured = options()
    const handler = createInvestmentThesesHandler(configured)
    const missing = await handler(event({ method: 'POST', body: { organizationId: 'org-atlas-local', symbol: 'AAPL', accountId: 'fidelity-roth-ira' } }))
    expect(missing.statusCode).toBe(400)
    const stale = await handler(event({ method: 'POST', body: { organizationId: 'org-atlas-local', symbol: 'AAPL', accountId: 'fidelity-roth-ira', reviewConfirmed: true, expectedReviewFingerprint: 'wrong', expectedAssumptionProfileVersion: 'aapl-valuation-assumptions-v1' } }))
    expect(stale.statusCode).toBe(409)
    expect(configured.thesisRepository.saveReviewedVersion).not.toHaveBeenCalled()
    const saved = await handler(event({ method: 'POST', body: { organizationId: 'org-atlas-local', symbol: 'AAPL', accountId: 'fidelity-roth-ira', reviewConfirmed: true, expectedReviewFingerprint: reviewFingerprint, expectedAssumptionProfileVersion: 'aapl-valuation-assumptions-v1' } }))
    expect(saved.statusCode).toBe(200)
    expect(JSON.parse(saved.body).data).toMatchObject({ humanSaveReview: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' })
    expect(configured.thesisRepository.saveReviewedVersion).toHaveBeenCalledWith(expect.objectContaining({ reviewConfirmed: true, scope: expect.objectContaining({ accountId: 'fidelity-roth-ira' }) }))
  })

  it('rejects arbitrary methods and oversized/custom thesis input remains server-ignored', async () => {
    const configured = options()
    const handler = createInvestmentThesesHandler(configured)
    expect((await handler(event({ method: 'DELETE' }))).statusCode).toBe(405)
    const response = await handler(event({ method: 'POST', body: { organizationId: 'org-atlas-local', symbol: 'AAPL', accountId: 'fidelity-roth-ira', reviewConfirmed: true,
      expectedReviewFingerprint: reviewFingerprint, expectedAssumptionProfileVersion: 'aapl-valuation-assumptions-v1', thesis: { status: 'fabricated' } } }))
    expect(response.statusCode).toBe(200)
    expect(configured.thesisRepository.saveReviewedVersion.mock.calls[0][0].thesis.status).toBe('DRAFT_EVIDENCE_ONLY')
  })

  it('denies thesis saves to non-owner memberships', async () => {
    const configured = options({ organizationMembershipRepository: { getMembership: vi.fn(async (_organizationId, userId) => ({ organizationId: 'org-atlas-local', userId, role: 'viewer', status: 'active' })) } })
    const response = await createInvestmentThesesHandler(configured)(event({ method: 'POST', body: { organizationId: 'org-atlas-local', symbol: 'AAPL', accountId: 'fidelity-roth-ira', reviewConfirmed: true,
      expectedReviewFingerprint: reviewFingerprint, expectedAssumptionProfileVersion: 'aapl-valuation-assumptions-v1' } }))
    expect(response.statusCode).toBe(403)
    expect(configured.thesisRepository.saveReviewedVersion).not.toHaveBeenCalled()
  })
})
