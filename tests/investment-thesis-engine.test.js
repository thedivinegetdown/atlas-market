import { describe, expect, it } from 'vitest'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'
import { buildStructuredInvestmentThesis, getInvestmentThesisReviewSchedule } from '../lib/research/investmentThesisEngine.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture, appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'

const inputs = () => {
  const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
  return { packet, valuation: buildValuationAnalysis({ packet, assumptions: getValuationAssumptions('AAPL') }) }
}

const filingEvidence = () => buildFilingDocumentEvidence({ identity: { ...APPLE_IDENTITY, symbol: 'AAPL' },
  filing: { accessionNumber: '0000320193-24-000123', form: '10-K', filed: '2024-11-01', reportDate: '2024-09-28', primaryDocument: 'aapl-20240928.htm' },
  documentResult: { ok: true, text: appleAnnualFilingHtmlFixture(), sourceUrl: 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm', retrievedAt: RETRIEVED_AT } })

describe('structured investment thesis', () => {
  it('anchors the planning cadence to the actual saved review across legacy records', () => {
    const reviewedAt = '2026-11-29T20:00:00.000Z'
    const dueAt = '2027-02-27T20:00:00.000Z'
    const reviewed = { payload: { reviewedAt, thesis: { createdAt: '2026-11-24T20:00:00.000Z' } } }
    expect(getInvestmentThesisReviewSchedule(reviewed, Date.parse(dueAt) - 1)).toEqual({ reviewedAt, dueAt, intervalDays: 90, due: false })
    expect(getInvestmentThesisReviewSchedule({ created_at: reviewedAt }, Date.parse(dueAt))).toEqual({ reviewedAt, dueAt, intervalDays: 90, due: true })
    expect(getInvestmentThesisReviewSchedule(reviewed, Date.parse(reviewedAt) - 1)).toBeNull()
    expect(getInvestmentThesisReviewSchedule({ payload: { thesis: { createdAt: reviewedAt } } }, Date.parse(dueAt))).toBeNull()
  })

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

  it('adds only cited filing excerpts and binds them into the human-review fingerprint', () => {
    const base = inputs()
    const thesis = buildStructuredInvestmentThesis({ ...base, filingEvidence: filingEvidence() })
    expect(thesis.qualitativeEvidence.map((item) => item.key)).toEqual(['business', 'riskFactors', 'managementDiscussion'])
    expect(thesis.qualitativeEvidence.every((item) => item.classification === 'VERIFIED_FILING_SECTION_EXCERPT'
      && item.evidence.accessionNumber === '0000320193-24-000123')).toBe(true)
    expect(thesis.interpretations).toContainEqual(expect.objectContaining({ key: 'filingCoverage', classification: 'EVIDENCE_COVERAGE_INTERPRETATION' }))
    expect(thesis.reviewFingerprint).toContain(filingEvidence().documentSha256)
    const mismatched = structuredClone(filingEvidence()); mismatched.issuer.cik = '0000789019'
    const rejected = buildStructuredInvestmentThesis({ ...base, filingEvidence: mismatched })
    expect(rejected.qualitativeEvidence).toEqual([])
    expect(rejected.reviewFingerprint).not.toContain(mismatched.documentSha256)
  })
})
