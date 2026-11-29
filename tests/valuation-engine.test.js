import { describe, expect, it } from 'vitest'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'

const packet = () => buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })

describe('deterministic equity valuation', () => {
  it('exposes bear/base/bull formulas, inputs, assumptions and an ordered intrinsic range', () => {
    const result = buildValuationAnalysis({ packet: packet(), assumptions: getValuationAssumptions('AAPL') })
    expect(result).toMatchObject({ status: 'AVAILABLE', symbol: 'AAPL', assumptionStatus: 'ANALYST_ASSUMPTIONS_NOT_MARKET_FACTS',
      boundaries: { recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } })
    expect(result.intrinsicValueRange.low).toBeLessThan(result.intrinsicValueRange.base)
    expect(result.intrinsicValueRange.base).toBeLessThan(result.intrinsicValueRange.high)
    expect(result.scenarios.base.methods.equityFreeCashFlowDcf.formula).toMatch(/terminalValue/)
    expect(result.scenarios.base.methods.earningsMultiple.inputs).toEqual({ dilutedEps: 6.08, multiple: 24 })
    expect(result.scenarios.base.methods.freeCashFlowMultiple.inputs.freeCashFlowPerShare).toBeCloseTo(108000 / 15100, 6)
    expect(result.scenarios.base.priceAssessment).toMatchObject({ available: false, reason: 'verified_current_price_required' })
    expect(result.suitability).toMatchObject({ enterpriseValueModel: false, cashAdjustmentApplied: false, debtAdjustmentApplied: false })
    expect(result.sensitivity.cells).toHaveLength(9)
    expect(result.sensitivity.cells.find((cell) => cell.discountRate === 0.09 && cell.explicitGrowthRate === 0.06).valuePerShare)
      .toBe(result.scenarios.base.methods.equityFreeCashFlowDcf.valuePerShare)
  })

  it('calculates price-relative outputs only from identified LIVE price evidence', () => {
    const result = buildValuationAnalysis({ packet: packet(), assumptions: getValuationAssumptions('AAPL'),
      priceEvidence: { price: 200, provenance: { provider: 'fixture-authoritative', dataStatus: 'LIVE', observedAt: '2025-05-10T12:00:00Z' } } })
    expect(result.scenarios.base.priceAssessment).toMatchObject({ available: true, price: 200, source: 'fixture-authoritative', observedAt: '2025-05-10T12:00:00Z' })
    expect(result.scenarios.base.priceAssessment.impliedUpsidePercent).toBeCloseTo(((result.scenarios.base.intrinsicValuePerShare / 200) - 1) * 100, 5)
  })

  it('abstains on degraded evidence, non-positive fundamentals and invalid terminal assumptions', () => {
    const degraded = packet(); const degradedCopy = structuredClone(degraded); degradedCopy.status = 'DEGRADED'
    expect(buildValuationAnalysis({ packet: degradedCopy, assumptions: getValuationAssumptions('AAPL') }).issues)
      .toContain('available_identity_bound_fundamental_packet_required')
    const lossPacket = structuredClone(packet()); lossPacket.metrics.freeCashFlow.periods.annual.value = -1
    expect(buildValuationAnalysis({ packet: lossPacket, assumptions: getValuationAssumptions('AAPL') }).issues)
      .toContain('positive_fcf_eps_and_share_count_required')
    const invalid = structuredClone(getValuationAssumptions('AAPL')); invalid.scenarios.base.discountRate = invalid.scenarios.base.terminalGrowthRate
    expect(buildValuationAnalysis({ packet: packet(), assumptions: invalid }).issues).toContain('valuation_assumptions_invalid')
  })

  it('fails closed when absent current-year EPS falls back to otherwise valid older EPS', () => {
    const acquisition = appleAcquisitionFixture()
    const eps = acquisition.companyFacts.data.facts['us-gaap'].EarningsPerShareDiluted.units
    eps['USD/shares'] = eps['USD/shares'].filter(({ fy, fp }) => fy !== 2024 || fp !== 'FY')
    const mixed = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition, generatedAt: RETRIEVED_AT })
    expect(mixed.status).toBe('AVAILABLE')
    expect(mixed.metrics.freeCashFlow.periods.annual.end).toBe('2024-09-28')
    expect(mixed.metrics.dilutedEps.periods.annual.end).toBe('2023-09-30')
    expect(buildValuationAnalysis({ packet: mixed, assumptions: getValuationAssumptions('AAPL') })).toMatchObject({
      status: 'INSUFFICIENT_EVIDENCE', issues: ['aligned_latest_annual_fcf_eps_and_current_shares_required'],
    })
  })
})
