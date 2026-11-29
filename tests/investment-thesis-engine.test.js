import { describe, expect, it } from 'vitest'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildStructuredInvestmentThesis } from '../lib/research/investmentThesisEngine.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'

const inputs = () => {
  const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
  return { packet, valuation: buildValuationAnalysis({ packet, assumptions: getValuationAssumptions('AAPL') }) }
}

describe('structured investment thesis', () => {
  it('separates verified facts, deterministic interpretations, risks and research gaps', () => {
    const thesis = buildStructuredInvestmentThesis(inputs())
    expect(thesis).toMatchObject({ status: 'DRAFT_EVIDENCE_ONLY', thesisType: 'LONG_TERM_INVESTMENT',
      boundaries: { aiGenerated: false, recommendationAuthority: false, liveBrokerExecution: 'NEVER', persistenceStatus: 'NOT_PERSISTED' } })
    expect(thesis.facts.map((item) => item.key)).toEqual(['revenue', 'netIncome', 'freeCashFlow', 'cash', 'debt', 'sharesOutstanding'])
    expect(thesis.facts.every((item) => item.evidence.sourceUrl.startsWith('https://www.sec.gov/Archives/edgar/data/320193/'))).toBe(true)
    expect(thesis.interpretations).toContainEqual(expect.objectContaining({ classification: 'DETERMINISTIC_MODEL_INTERPRETATION' }))
    expect(thesis.risks).toContainEqual(expect.objectContaining({ key: 'qualitativeCoverage', classification: 'RESEARCH_GAP' }))
    expect(thesis.invalidationCriteria.map((item) => item.key)).toContain('fcfNonPositive')
    expect(thesis.missingResearch).toContain('Owner-entered holdings, cash and allocation context')
    expect(thesis.reviewFingerprint).toContain('0000320193-24-000123')
    expect(thesis.reviewFingerprint).toContain('aapl-valuation-assumptions-v1')
    expect(thesis.assumptionProfileVersion).toBe('aapl-valuation-assumptions-v1')
  })

  it('fails closed without matching available evidence and records no false version history', () => {
    const { packet, valuation } = inputs()
    const mismatched = structuredClone(valuation); mismatched.symbol = 'MSFT'
    const thesis = buildStructuredInvestmentThesis({ packet, valuation: mismatched, createdAt: RETRIEVED_AT })
    expect(thesis.status).toBe('INSUFFICIENT_EVIDENCE')
    expect(thesis.facts).toEqual([])
    expect(thesis.boundaries.persistenceStatus).toBe('NOT_PERSISTED')
  })
})
