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
    const wrongPeriod = structuredClone(filingEvidence()); wrongPeriod.sections[1].evidence.reportDate = '2023-09-30'
    expect(buildStructuredInvestmentThesis({ ...base, filingEvidence: wrongPeriod }).researchAssessment.filingTopics.every(topic => topic.status === 'INSUFFICIENT_EVIDENCE')).toBe(true)
    const inconsistentRetrieval = structuredClone(filingEvidence()); inconsistentRetrieval.retrievedAt = new Date(Date.parse(RETRIEVED_AT) + 10_000).toISOString()
    expect(buildStructuredInvestmentThesis({ ...base, filingEvidence: inconsistentRetrieval }).qualitativeEvidence).toEqual([])
  })

  it('presents financial support and financial counterarguments with cited inputs, and abstains on unsupported qualitative topics', () => {
    const base = inputs()
    const document = filingEvidence()
    const thesis = buildStructuredInvestmentThesis({ ...base, filingEvidence: document })
    const { financialSignals, filingTopics, unresolved } = thesis.researchAssessment
    expect(financialSignals).toContainEqual(expect.objectContaining({ key: 'operatingMargin', tone: 'SUPPORTING' }))
    expect(financialSignals).toContainEqual(expect.objectContaining({ key: 'freeCashFlow', tone: 'SUPPORTING' }))
    expect(financialSignals.every(signal => signal.evidence.every(point => point.sourceUrl.startsWith('https://www.sec.gov/Archives/edgar/data/320193/')))).toBe(true)
    expect(filingTopics).toContainEqual(expect.objectContaining({ key: 'businessRisks', status: 'ISSUER_REPORTED_CONTEXT', classification: 'ISSUER_REPORTED_FILING_EXCERPT' }))
    expect(filingTopics).toContainEqual(expect.objectContaining({ key: 'competitivePosition', status: 'INSUFFICIENT_EVIDENCE' }))
    expect(filingTopics).toContainEqual(expect.objectContaining({ key: 'customerConcentration', status: 'INSUFFICIENT_EVIDENCE' }))
    expect(unresolved.join(' ')).toContain('Durability of competitive advantages')
    const independent = buildStructuredInvestmentThesis({ packet: base.packet, filingEvidence: document })
    expect(independent.status).toBe('INSUFFICIENT_EVIDENCE')
    expect(independent.researchAssessment.financialSignals).toEqual(financialSignals)
    expect(independent.boundaries.recommendationAuthority).toBe(false)
  })

  it('withholds contradictory and misaligned financial conclusions and incomplete narrative evidence', () => {
    const { packet, valuation } = inputs()
    const modified = structuredClone(packet)
    modified.metrics.freeCashFlow.periods.annual.value += 1
    modified.metrics.operatingIncome.periods.annual.unit = 'EUR'
    const incomplete = structuredClone(filingEvidence())
    incomplete.sections[2].coverage = 'INCOMPLETE'
    const result = buildStructuredInvestmentThesis({ packet: modified, valuation, filingEvidence: incomplete })
    expect(result.researchAssessment.financialSignals.map(item => item.key)).not.toContain('freeCashFlow')
    expect(result.researchAssessment.financialSignals.map(item => item.key)).not.toContain('freeCashFlowGrowth')
    expect(result.researchAssessment.financialSignals.map(item => item.key)).not.toContain('operatingMargin')
    expect(result.researchAssessment.filingTopics.every(item => item.status === 'INSUFFICIENT_EVIDENCE')).toBe(true)
    expect(result.qualitativeEvidence).toEqual([])
  })

  it('identifies an aligned reported decline as counterevidence and preserves measurable human review conditions', () => {
    const { packet, valuation } = inputs()
    const declined = structuredClone(packet)
    const prior = declined.metrics.revenue.history.annual[1]
    declined.metrics.revenue.periods.annual.value = prior.value * 0.9
    declined.metrics.revenue.history.annual[0].value = prior.value * 0.9
    const result = buildStructuredInvestmentThesis({ packet: declined, valuation, filingEvidence: filingEvidence() })
    const trend = result.researchAssessment.financialSignals.find(signal => signal.key === 'revenueGrowth')
    expect(trend.tone).toBe('COUNTERARGUMENT')
    expect(trend.calculation.value).toBeCloseTo(-10)
    expect(result.invalidationCriteria.map(criterion => criterion.key)).toContain('annualDeteriorationReview')
    expect(result.boundaries).toMatchObject({ recommendationAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' })
  })
})
