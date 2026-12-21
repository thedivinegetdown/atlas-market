import { describe, expect, it, vi } from 'vitest'
import acquisitions from './fixtures/secOperatingValuationCoverageFixtures.json' with { type: 'json' }
import { BROAD_MARKET_SYMBOLS } from '../lib/research/broadMarketUniverse.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { createBroadMarketScreen } from '../lib/discovery/investmentResearchScreen.js'

const NOW = '2026-12-20T20:10:00Z'

describe('actual retained operating-company valuation eligibility', () => {
  it('screens separate capital structures with one shared assessment and does not promote incomplete evidence', async () => {
    const readIssuer = vi.fn(async identity => acquisitions[identity.symbol])
    const service = createFundamentalEvidenceService({ secClient: { readIssuer }, clock: () => NOW })
    const screen = createBroadMarketScreen({ fundamentalService: service, clock: () => NOW })
    const results = {}
    for (const symbol of ['COST', 'AVGO', 'TJX']) {
      const offset = BROAD_MARKET_SYMBOLS.indexOf(symbol)
      const candidate = (await screen(offset, 1)).candidates[0]
      expect(candidate).toMatchObject({ symbol, stage: 'SCREENED', valuationSummary: null })
      expect(candidate).not.toHaveProperty('recommendation')
      expect(candidate).not.toHaveProperty('sizing')
      expect((await screen(offset, 1)).providerBudget).toMatchObject({ cacheHits: 1, maxSecRequests: 0, quoteRequests: 0 })
      results[symbol] = candidate
    }
    expect(readIssuer).toHaveBeenCalledTimes(3)
    expect(results.COST).toMatchObject({ valuationStatus: 'INSUFFICIENT_EVIDENCE', valuationIssues: expect.arrayContaining(['aligned_current_borrowing_evidence_required', 'declared_distribution_and_equity_value_reconciliation_required']),
      valuationObligations: { dividendPayable: { value: 13314000000, accessionNumber: '0000909832-26-000185' } }, valuationLeaseEvidence: { operating: { value: null }, finance: { value: null } } })
    expect(results.AVGO).toMatchObject({ valuationStatus: 'SPECIALIZED_METHODOLOGY_REQUIRED', valuationIssues: expect.arrayContaining(['disclosed_contractual_commitments_require_reinvestment_modeling', 'aligned_annual_and_comparative_ytd_required']),
      valuationObligations: { otherCommitments: { value: 3660000000, accessionNumber: '0001730168-26-000094' } } })
    expect(results.TJX).toMatchObject({ valuationStatus: 'INSUFFICIENT_EVIDENCE', valuationIssues: expect.arrayContaining(['aligned_annual_and_comparative_ytd_required', 'aligned_current_borrowing_evidence_required']),
      valuationCapitalClaims: { preferredShares: null, preferredSharesIssued: { value: 0 } }, valuationLeaseEvidence: { operating: { value: 11545000000 }, finance: { value: null } } })
    expect(results.TJX.researchRoute).toBe('/research/TJX?view=financial-screen')
  })

  it('does not accept a similar-looking but unverified SEC filing name', async () => {
    const mismatch = structuredClone(acquisitions.TJX)
    mismatch.companyFacts.data.entityName = 'The Other TJX Companies, Inc.'
    const service = createFundamentalEvidenceService({ secClient: { readIssuer: async () => mismatch }, clock: () => NOW })
    const evidence = await service.readScreeningPacket('TJX')
    expect(evidence.packet.identity.valid).toBe(false)
    expect(evidence.valuationEligibility).toBeNull()
  })
})
