import { describe, expect, it } from 'vitest'
import { buildLongTermDecisionIntelligence } from '../lib/intelligence/longTermDecisionIntelligence.js'
import { LONG_TERM_ACTION_POLICY } from '../lib/intelligence/longTermActionPolicy.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { getSupportedFundamentalIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'
import { buildStructuredInvestmentThesis } from '../lib/research/investmentThesisEngine.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { microsoftAcquisitionFixture, microsoftEarningsPacket, MICROSOFT_RETRIEVED_AT } from './fixtures/secMicrosoftEarningsFixture.js'

describe('Microsoft historical earnings research valuation', () => {
  const assumptions = getValuationAssumptions('MSFT')

  it('uses reported comparative years and identifies the research-only method and assumptions', () => {
    const packet = microsoftEarningsPacket()
    expect(packet).toMatchObject({ status: 'DEGRADED', identity: { valid: true } })
    const result = buildValuationAnalysis({ packet, assumptions })
    expect(result).toMatchObject({ status: 'AVAILABLE', method: 'HISTORICAL_EARNINGS_MULTIPLE',
      basis: { referenceEps: 13.64, currentEps: { value: 17.95, end: '2026-06-30' } },
      intrinsicValueRange: { low: 218.24, base: 286.44, high: 368.28 },
      boundaries: { decisionEligible: false, recommendationAuthority: false, liveBrokerExecution: 'NEVER' } })
    const decision = buildLongTermDecisionIntelligence({ fundamentalEvidence: packet, valuation: result, generatedAt: MICROSOFT_RETRIEVED_AT })
    expect(decision.recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(decision.missingEvidence.map(({ key }) => key)).toContain('valuation')
  })

  it('fails closed on ambiguous identity, mixed periods and incompatible EPS units', () => {
    for (const options of [{ cik: '789019-invalid' }, { ticker: 'AAPL' }, { entityName: 'Microsoft Holdings' }]) {
      expect(buildValuationAnalysis({ packet: microsoftEarningsPacket(options), assumptions }).status).toBe('INSUFFICIENT_EVIDENCE')
    }
    const packet = structuredClone(microsoftEarningsPacket())
    packet.metrics.dilutedEps.history.annual[1].unit = 'EUR/shares'
    expect(buildValuationAnalysis({ packet, assumptions }).issues).toContain('fresh_aligned_annual_diluted_eps_history_required')
    packet.metrics.dilutedEps.history.annual[1].unit = 'USD/shares'
    packet.metrics.dilutedEps.history.annual[1].end = '2024-06-30'
    expect(buildValuationAnalysis({ packet, assumptions }).status).toBe('INSUFFICIENT_EVIDENCE')
  })

  it('reconciles actual reported cash and lease amounts in separate calculations and caps qualified values', () => {
    const packet = microsoftEarningsPacket({ complete: true })
    expect(packet).toMatchObject({ status: 'AVAILABLE', identity: { valid: true }, completeness: { ratio: 1 } })
    const result = buildValuationAnalysis({ packet, assumptions })
    expect(result).toMatchObject({ status: 'AVAILABLE', method: 'EARNINGS_AND_LEASE_ADJUSTED_CASH_FLOW',
      basis: { referenceCashProxy: 42_379_000_000 / 7_500_000_000, leasePeriods: [
        { end: '2026-06-30', cashAfterCapexUsd: 66_987_000_000, cashAfterPrincipalUsd: 63_886_000_000, leaseInvestmentProxyUsd: 42_379_000_000 },
        { end: '2025-06-30', cashAfterCapexUsd: 71_611_000_000, cashAfterPrincipalUsd: 69_328_000_000, leaseInvestmentProxyUsd: 51_100_000_000 },
      ] },
      intrinsicValueRange: { low: 79.107467, base: 101.7096, high: 124.311733 },
      boundaries: { decisionEligible: true, governedTradingAuthority: false, automaticExecution: false } })
    expect(result.basis.leasePeriods[0].inputs.principalPayments).toMatchObject({ taxonomy: 'us-gaap', concept: 'FinanceLeasePrincipalPayments',
      unit: 'USD', accessionNumber: '0001193125-26-323660', sourceUrl: expect.stringContaining('/789019/') })
  })

  it('forbids decisions with missing or incompatible lease inputs, insufficient core coverage or old filings', () => {
    const partial = buildValuationAnalysis({ packet: microsoftEarningsPacket({ includeLeaseFacts: true }), assumptions })
    expect(partial).toMatchObject({ method: 'EARNINGS_AND_LEASE_ADJUSTED_CASH_FLOW', boundaries: { decisionEligible: false } })
    for (const alteration of [{ unit: 'EUR' }, { accessionNumber: '0001193125-26-323661' }, { value: -1 }, { start: '2025-08-01' }]) {
      const packet = structuredClone(microsoftEarningsPacket({ complete: true }))
      Object.assign(packet.financeLeases.metrics.principalPayments.history.annual[0], alteration)
      expect(buildValuationAnalysis({ packet, assumptions })).toMatchObject({ method: 'HISTORICAL_EARNINGS_MULTIPLE', boundaries: { decisionEligible: false } })
    }
    const generatedAt = '2028-03-01T12:00:00.000Z'
    const acquisition = microsoftAcquisitionFixture({ complete: true })
    acquisition.submissions.cache = 'HIT'
    acquisition.companyFacts.cache = 'HIT'
    const identity = getSupportedFundamentalIdentity('MSFT')
    const agedPacket = buildFundamentalEvidencePacket({ symbol: 'MSFT', identity, acquisition, generatedAt })
    expect(agedPacket).toMatchObject({ retrievedAt: MICROSOFT_RETRIEVED_AT, generatedAt, freshness: { status: 'STALE' },
      sourceRetrievalTimes: { submissions: MICROSOFT_RETRIEVED_AT, companyFacts: MICROSOFT_RETRIEVED_AT } })
    expect(buildValuationAnalysis({ packet: agedPacket, assumptions }).status).toBe('INSUFFICIENT_EVIDENCE')
  })

  it('feeds the existing decision policy only with a matching reviewed thesis and regenerates the review when a lease input changes', () => {
    const identity = getSupportedFundamentalIdentity('MSFT')
    const fundamentalEvidence = microsoftEarningsPacket({ complete: true })
    const filing = fundamentalEvidence.filings.latest10K
    const filingDocumentEvidence = buildFilingDocumentEvidence({ identity, filing, documentResult: { ok: true,
      text: appleAnnualFilingHtmlFixture(), retrievedAt: MICROSOFT_RETRIEVED_AT, sourceUrl: filing.sourceUrl } })
    const priceEvidence = { symbol: 'MSFT', price: 70, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
      provenance: { dataStatus: 'LIVE', provider: 'offline-fixture', asOf: MICROSOFT_RETRIEVED_AT, fallbackUsed: false } }
    const valuation = buildValuationAnalysis({ packet: fundamentalEvidence, assumptions, priceEvidence })
    const thesis = buildStructuredInvestmentThesis({ packet: fundamentalEvidence, valuation, filingEvidence: filingDocumentEvidence })
    const accountContext = normalizeOwnerPortfolioInput({ decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2026-08-15',
      cashUsd: 200, fractionalPlanningSymbols: ['MSFT'], holdings: [] }, { now: MICROSOFT_RETRIEVED_AT }).data
    const request = { fundamentalEvidence, filingDocumentEvidence, valuation, thesis, priceEvidence, accountContext,
      actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt: MICROSOFT_RETRIEVED_AT }
    expect(buildLongTermDecisionIntelligence(request)).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE',
      missingEvidence: [{ key: 'reviewedThesis', reason: expect.any(String) }] })
    expect(buildLongTermDecisionIntelligence({ ...request, thesisReview: { reviewFingerprint: thesis.reviewFingerprint, reviewedAt: MICROSOFT_RETRIEVED_AT } }))
      .toMatchObject({ recommendation: 'BUY', sizing: { proposedShareQuantity: expect.any(Number), manualOrderAssumptions: { quantityPrecision: 3 } },
        boundaries: { automaticExecution: false, liveBrokerExecution: 'NEVER', fundamentalEvidenceIsGovernedTradingEvidence: false } })
    const changed = structuredClone(fundamentalEvidence)
    changed.financeLeases.metrics.principalPayments.history.annual[0].value += 1_000_000
    const nextValuation = buildValuationAnalysis({ packet: changed, assumptions, priceEvidence })
    const nextThesis = buildStructuredInvestmentThesis({ packet: changed, valuation: nextValuation, filingEvidence: filingDocumentEvidence })
    expect(nextThesis.reviewFingerprint).not.toBe(thesis.reviewFingerprint)
  })
})
