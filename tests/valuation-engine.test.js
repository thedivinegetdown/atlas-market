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
    const priceEvidence = { symbol:'AAPL', price:200, instrumentIdentity:{mic:'XNAS',currency:'USD'},provenance:{provider:'fixture-authoritative',dataStatus:'LIVE',asOf:RETRIEVED_AT,fallbackUsed:false} }
    const result = buildValuationAnalysis({ packet: packet(), assumptions: getValuationAssumptions('AAPL'),priceEvidence })
    expect(result.scenarios.base.priceAssessment).toMatchObject({ available: true, price: 200, source: 'fixture-authoritative', observedAt: RETRIEVED_AT })
    expect(result.scenarios.base.priceAssessment.impliedUpsidePercent).toBeCloseTo(((result.scenarios.base.intrinsicValuePerShare / 200) - 1) * 100, 5)
    const { diagnostics }=result
    expect(diagnostics.reportedFcfYieldPercent).toBeCloseTo(result.basis.freeCashFlowPerShare/200*100,5)
    const implied=diagnostics.reverseDcf.impliedAnnualFcfGrowthPercent/100
    let cash=result.basis.freeCashFlowPerShare, pv=0
    for(let i=1;i<=5;i++){cash*=1+implied;pv+=cash/1.09**i}
    pv+=cash*1.025/(0.09-0.025)/1.09**5
    expect(pv).toBeCloseTo(200,4)
    expect(diagnostics.stress.valuePerShare).toBeLessThan(result.scenarios.base.methods.equityFreeCashFlowDcf.valuePerShare)
    for(const invalid of [{...priceEvidence,symbol:'MSFT'},{...priceEvidence,instrumentIdentity:{mic:'XNAS',currency:'EUR'}},
      {...priceEvidence,provenance:{...priceEvidence.provenance,fallbackUsed:true}},{...priceEvidence,provenance:{...priceEvidence.provenance,asOf:'2025-05-10T11:58:29Z'}},
      {...priceEvidence,provenance:{...priceEvidence.provenance,asOf:'2025-05-10T12:00:01Z'}}]){
      const withheld=buildValuationAnalysis({packet:packet(),assumptions:getValuationAssumptions('AAPL'),priceEvidence:invalid})
      expect(withheld.scenarios.base.priceAssessment.available).toBe(false)
      expect(withheld.diagnostics.reverseDcf.status).toBe('CURRENT_QUOTE_REQUIRED')
    }
    const expired=buildValuationAnalysis({packet:packet(),assumptions:getValuationAssumptions('AAPL'),priceEvidence,now:'2025-05-10T12:01:31Z'})
    expect(expired.scenarios.base.priceAssessment.available).toBe(false)
  })

  it('rejects unrealistic horizons, extreme growth, near-singular terminal values and contradictory filing citations', () => {
    for(const mutate of [a=>{a.horizonYears=100},a=>{a.scenarios.base.explicitGrowthRate=10},a=>{a.scenarios.base.discountRate='0.09'},a=>{a.scenarios.base.discountRate=.03001;a.scenarios.base.terminalGrowthRate=.03},a=>{a.scenarios.bear.earningsMultiple=99;a.scenarios.bear.freeCashFlowMultiple=99}]){
      const assumptions=structuredClone(getValuationAssumptions('AAPL'));mutate(assumptions)
      expect(buildValuationAnalysis({packet:packet(),assumptions}).status).toBe('INSUFFICIENT_EVIDENCE')
    }
    const conflicting=structuredClone(packet());conflicting.metrics.dilutedEps.periods.annual.sourceUrl='https://www.sec.gov/Archives/edgar/data/320193/other.htm'
    expect(buildValuationAnalysis({packet:conflicting,assumptions:getValuationAssumptions('AAPL')}).status).toBe('INSUFFICIENT_EVIDENCE')
    const cashConflict=structuredClone(packet());cashConflict.metrics.freeCashFlow.periods.annual.value+=1
    expect(buildValuationAnalysis({packet:cashConflict,assumptions:getValuationAssumptions('AAPL')}).issues).toContain('valuation_fcf_inputs_inconsistent')
    const value=buildValuationAnalysis({packet:packet(),assumptions:getValuationAssumptions('AAPL')})
    const dcf=value.scenarios.base.methods.equityFreeCashFlowDcf
    expect(dcf.terminalContributionPercent).toBeCloseTo(dcf.presentValueTerminal/dcf.valuePerShare*100,4)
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
