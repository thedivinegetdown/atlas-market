import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { buildLongTermDecisionIntelligence } from '../lib/intelligence/longTermDecisionIntelligence.js'
import { LONG_TERM_ACTION_POLICY } from '../lib/intelligence/longTermActionPolicy.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { getSupportedFundamentalIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { evaluateReviewedThesisExit, INVESTMENT_THESIS_EXIT_RULE } from '../lib/research/investmentThesisExitRule.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import SymbolResearchWorkspace from '../src/workspaces/Research/SymbolResearchWorkspace.jsx'

const now = '2026-03-01T12:00:00.000Z'
const annual = { accn: '0001045810-26-000021', form: '10-K', filed: '2026-02-25', fy: 2026, fp: 'FY' }
const sourceUrl = 'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm'
const assumptions = getValuationAssumptions('NVDA')

function packet() {
  // Figures come from the income and cash flow statements in the FY2026 10-K.
  const duration = (unit, latest, prior) => ({ units: { [unit]: [
    { ...annual, start: '2025-01-27', end: '2026-01-25', val: latest },
    { ...annual, start: '2024-01-29', end: '2025-01-26', val: prior },
  ] } })
  const acquisition = {
    submissions: { ok: true, retrievedAt: now, data: { cik: '0001045810', name: 'NVIDIA CORP', tickers: ['NVDA'],
      filings: { recent: { form: [annual.form], accessionNumber: [annual.accn], filingDate: [annual.filed],
        reportDate: ['2026-01-25'], primaryDocument: ['nvda-20260125.htm'] } } } },
    companyFacts: { ok: true, retrievedAt: now, data: { cik: 1045810, entityName: 'NVIDIA CORP', facts: { 'us-gaap': {
      EarningsPerShareDiluted: duration('USD/shares', 4.90, 2.94),
      NetIncomeLoss: duration('USD', 120_067_000_000, 72_880_000_000),
      NetCashProvidedByUsedInOperatingActivities: duration('USD', 102_718_000_000, 64_089_000_000),
    } } } },
  }
  return buildFundamentalEvidencePacket({ symbol: 'NVDA', identity: getSupportedFundamentalIdentity('NVDA'), acquisition, generatedAt: now })
}

describe('NVIDIA historical earnings scenarios', () => {
  it('uses filed comparative EPS with explicit research-only assumptions and no price comparison', () => {
    const result = buildValuationAnalysis({ packet: packet(), assumptions,
      priceEvidence: { price: 70, source: 'fixture-provider', observedAt: now, dataStatus: 'LIVE' } })
    expect(result).toMatchObject({ status: 'AVAILABLE', method: 'HISTORICAL_EARNINGS_MULTIPLE', contextSourceUrl: sourceUrl,
      basis: { referenceEps: 2.94, currentEps: { value: 4.90, sourceUrl }, priorEps: { value: 2.94, sourceUrl } },
      intrinsicValueRange: { low: 44.1, base: 58.8, high: 73.5, unit: 'USD/share' },
      issues: ['historical_scenario_research_only'],
      boundaries: { decisionEligible: false, researchOnly: true, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } })
    expect(result.basis.operatingCashConversion.map(({ end, percent, operatingCashFlow, netIncome }) => ({
      end, percent: Number(percent.toFixed(2)), operatingCashFlow: operatingCashFlow.value, netIncome: netIncome.value,
    }))).toEqual([
      { end: '2026-01-25', percent: 85.55, operatingCashFlow: 102_718_000_000, netIncome: 120_067_000_000 },
      { end: '2025-01-26', percent: 87.94, operatingCashFlow: 64_089_000_000, netIncome: 72_880_000_000 },
    ])
    expect(Object.values(result.scenarios).every(({ priceAssessment }) => !priceAssessment.available)).toBe(true)
  })

  it('abstains with the wrong issuer, stale evidence or incompatible annual observations', () => {
    const evidence = packet()
    for (const invalid of [{ ...evidence, issuer: { cik: '0000320193' } }, { ...evidence, freshness: { status: 'STALE' } },
      { ...evidence, generatedAt: '2027-05-01T00:00:00.000Z' }]) {
      expect(buildValuationAnalysis({ packet: invalid, assumptions }).status).toBe('INSUFFICIENT_EVIDENCE')
    }
    const mixed = structuredClone(evidence)
    mixed.metrics.dilutedEps.history.annual[1].unit = 'CAD/shares'
    expect(buildValuationAnalysis({ packet: mixed, assumptions }).status).toBe('INSUFFICIENT_EVIDENCE')
    mixed.metrics.dilutedEps.history.annual[1].unit = 'USD/shares'
    mixed.metrics.dilutedEps.history.annual[1].end = '2025-02-02'
    expect(buildValuationAnalysis({ packet: mixed, assumptions }).status).toBe('INSUFFICIENT_EVIDENCE')
  })

  it('requires a common comparative filing and withholds unaligned or uninterpretable cash conversion', () => {
    const mixed = structuredClone(packet())
    mixed.metrics.dilutedEps.history.annual[1].accessionNumber = '0001045810-25-000023'
    expect(buildValuationAnalysis({ packet: mixed, assumptions }).status).toBe('INSUFFICIENT_EVIDENCE')

    const cash = structuredClone(packet())
    cash.metrics.operatingCashFlow.history.annual[0].accessionNumber = '0001045810-25-000023'
    cash.metrics.netIncome.history.annual[1].value = 0
    const valuation = buildValuationAnalysis({ packet: cash, assumptions })
    expect(valuation).toMatchObject({ status: 'AVAILABLE', basis: { operatingCashConversion: [] },
      intrinsicValueRange: { base: 58.8 }, boundaries: { decisionEligible: false } })
  })

  it('withholds SELL even with hypothetical observations that satisfy the independent thesis exit rule', () => {
    const evidence = packet()
    const losses = evidence.metrics.dilutedEps.history.annual.map((point) => ({ ...point, unit: 'USD', value: -1_000_000 }))
    const fundamentalEvidence = { ...evidence, status: 'AVAILABLE', metrics: {
      ...evidence.metrics, operatingIncome: { history: { annual: losses } }, freeCashFlow: { history: { annual: losses } },
    } }
    const filingDocumentEvidence = { status: 'AVAILABLE', issuer: evidence.issuer,
      filing: evidence.filings.latest10K, documentSha256: 'a'.repeat(64) }
    const priorReviewedThesis = { id: 'hypothetical-review', payload: { reviewedAt: '2025-01-01T12:00:00.000Z',
      thesis: { status: 'DRAFT_EVIDENCE_ONLY', symbol: 'NVDA', issuer: evidence.issuer, reviewFingerprint: 'fixture-review',
        exitRule: INVESTMENT_THESIS_EXIT_RULE, facts: [{ key: 'freeCashFlow', value: 1_000_000, unit: 'USD', evidence: { filed: '2024-02-21' } }] } } }
    expect(evaluateReviewedThesisExit({ packet: fundamentalEvidence, filingEvidence: filingDocumentEvidence,
      reviewedVersion: priorReviewedThesis, generatedAt: now })).not.toBeNull()
    const priceEvidence = { symbol: 'NVDA', price: 70, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
      provenance: { provider: 'fixture-provider', asOf: now, dataStatus: 'LIVE', fallbackUsed: false } }
    const accountContext = normalizeOwnerPortfolioInput({ decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2026-03-01',
      cashUsd: 200, holdings: [{ symbol: 'NVDA', quantity: 1 }] }, { now }).data
    const valuation = buildValuationAnalysis({ packet: fundamentalEvidence, assumptions })
    expect(buildLongTermDecisionIntelligence({ fundamentalEvidence, valuation, filingDocumentEvidence, priorReviewedThesis,
      priceEvidence, accountContext, actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt: now })).toMatchObject({
      recommendation: 'INSUFFICIENT_EVIDENCE', recommendationEligibility: 'BLOCKED',
      sizing: { proposedAmountUsd: null, proposedShareQuantity: null },
    })
  })

  it('shows the filing and scenario limitations inside the existing NVIDIA Research view', () => {
    const node = document.createElement('div')
    const root = createRoot(node)
    try {
      act(() => root.render(<SymbolResearchWorkspace symbol="NVDA" initialFundamentalEvidence={packet()} autoLoad={false} />))
      const valuation = node.querySelector('#valuation-evidence')
      expect(valuation.textContent).toContain('Bear, base and bull historical earnings scenarios')
      expect(valuation.textContent).toContain('Research only')
      expect(valuation.textContent).toContain('customer concentration and export restrictions')
      expect(valuation.textContent).toContain('Annual operating cash conversion')
      expect(valuation.querySelector(`a[href="${sourceUrl}"]`)).not.toBeNull()
    } finally {
      act(() => root.unmount())
    }
  })
})
