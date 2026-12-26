import { describe, expect, it } from 'vitest'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'
import { buildStructuredInvestmentThesis } from '../lib/research/investmentThesisEngine.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { buildLongTermDecisionIntelligence } from '../lib/intelligence/longTermDecisionIntelligence.js'
import { buildLongTermRecommendationEvidence } from '../lib/intelligence/longTermRecommendationEvidence.js'
import { LONG_TERM_ACTION_POLICY } from '../lib/intelligence/longTermActionPolicy.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'
import { INVESTMENT_THESIS_EXIT_RULE } from '../lib/research/investmentThesisExitRule.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture, appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'

function evidence() {
  const fundamentalEvidence = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
  const filingDocumentEvidence = buildFilingDocumentEvidence({ identity: { ...APPLE_IDENTITY, symbol: 'AAPL' },
    filing: { accessionNumber: '0000320193-24-000123', form: '10-K', filed: '2024-11-01', reportDate: '2024-09-28', primaryDocument: 'aapl-20240928.htm' },
    documentResult: { ok: true, text: appleAnnualFilingHtmlFixture(), sourceUrl: 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm', retrievedAt: RETRIEVED_AT } })
  const priceEvidence = { symbol: 'AAPL', price: 180, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
    provenance: { dataStatus: 'LIVE', provider: 'identified-test-provider', asOf: RETRIEVED_AT, fallbackUsed: false } }
  const valuation = buildValuationAnalysis({ packet: fundamentalEvidence, assumptions: getValuationAssumptions('AAPL'), priceEvidence })
  const thesis = buildStructuredInvestmentThesis({ packet: fundamentalEvidence, valuation, filingEvidence: filingDocumentEvidence })
  const accountContext = normalizeOwnerPortfolioInput({ decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2025-05-10', cashUsd: 200,
    totalContributionsUsd: 200, holdings: [], fractionalPlanningSymbols: ['AAPL'] }, { now: RETRIEVED_AT }).data
  return { fundamentalEvidence, filingDocumentEvidence, valuation, thesis, thesisReview: { reviewFingerprint: thesis.reviewFingerprint, reviewedAt: RETRIEVED_AT }, priceEvidence, accountContext }
}

describe('long-term Decision Intelligence foundation', () => {
  it.each([
    ['BUY', 20, [], 'entry', 1, true],
    ['ADD', 25, [{ symbol: 'AAPL', quantity: 0.02 }, { symbol: 'VTI', quantity: 0.25 }], 'entry', 1, true],
    ['HOLD', 30, [{ symbol: 'AAPL', quantity: 0.02 }], 'above-entry', 1, true],
    ['WAIT', 20, [], 'entry', 0, true],
    ['WAIT', 20, [], 'entry', 1, false],
    ['REDUCE', 30, [{ symbol: 'AAPL', quantity: 4 }], 'overpriced', 1, true],
    ['INSUFFICIENT_EVIDENCE', 25, [], 'expired', 1, true],
  ])('keeps %s deterministic for synthetic $200 Roth IRA with weekly $%s', (recommendation, weekly, holdings, pricing, cashMultiplier, fractional)=>{
    const inputs=evidence()
    const {base,high}=inputs.valuation.intrinsicValueRange
    const accountContext=normalizeOwnerPortfolioInput({ decisionDomain:'LONG_TERM_INVESTMENT',asOfDate:RETRIEVED_AT.slice(0,10),
      cashUsd:(200+weekly)*cashMultiplier,totalContributionsUsd:200+weekly,holdings,fractionalPlanningSymbols:fractional?['AAPL']:[] }, {now:RETRIEVED_AT}).data
    const price=pricing==='overpriced'?high*1.4:base*(pricing==='above-entry'?0.95:0.7)
    const priceEvidence={...inputs.priceEvidence,price,provenance:{...inputs.priceEvidence.provenance,
      asOf:pricing==='expired'?new Date(Date.parse(RETRIEVED_AT)-91_000).toISOString():RETRIEVED_AT}}
    const result=buildLongTermDecisionIntelligence({...inputs,accountContext,priceEvidence,generatedAt:RETRIEVED_AT,actionPolicy:LONG_TERM_ACTION_POLICY,
      portfolioMark:{symbol:'VTI',mic:'ARCX',currency:'USD',source:'identified-test-provider',asOf:RETRIEVED_AT,value:250,dataStatus:'LIVE'},
      aiAdvisory:{recommendation:'SELL',proposedAmountUsd:50000}})
    expect(result).toMatchObject({recommendation,boundaries:{aiOverrideAllowed:false,liveBrokerExecution:'NEVER'}})
    if (['BUY','ADD'].includes(recommendation)) {
      expect(result.sizing.proposedAmountUsd).toBeGreaterThan(0)
      expect(result.sizing.proposedAmountUsd).toBeLessThanOrEqual(accountContext.cashUsd)
      expect(result.sizing.proposedShareQuantity).toBeLessThan(1)
    } else if (recommendation==='REDUCE') expect(result.sizing.proposedShareQuantity).toBeGreaterThan(0)
    else expect(result.sizing).toMatchObject({ proposedAmountUsd:null, proposedShareQuantity:null })
  })

  it('blocks a screening-only packet even when the other reviewed investment inputs qualify', () => {
    const inputs = evidence()
    const approved = buildLongTermDecisionIntelligence({ ...inputs, actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt: RETRIEVED_AT })
    expect(approved.missingEvidence).toHaveLength(0)
    const result = buildLongTermDecisionIntelligence({ ...inputs, fundamentalEvidence: { ...inputs.fundamentalEvidence, screeningOnly: true },
      actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt: RETRIEVED_AT })
    expect(result.missingEvidence.map(({ key }) => key)).toEqual(['fundamentalEvidence'])
    expect(result).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', recommendationEligibility: 'BLOCKED',
      sizing: { proposedAmountUsd: null, proposedShareQuantity: null } })
  })
  it('abstains with explicit missing evidence instead of manufacturing a recommendation', () => {
    const result = buildLongTermDecisionIntelligence({ generatedAt: RETRIEVED_AT })
    expect(result).toMatchObject({ version: 'long-term-decision-intelligence-v1', decisionDomain: 'LONG_TERM_INVESTMENT',
      recommendation: 'INSUFFICIENT_EVIDENCE', recommendationEligibility: 'BLOCKED', sizing: { status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null },
      boundaries: { aiOverrideAllowed: false, recommendationAuthority: false, liveBrokerExecution: 'NEVER', fundamentalEvidenceIsGovernedTradingEvidence: false } })
    expect(result.missingEvidence.map((item) => item.key)).toEqual(['fundamentalEvidence', 'filingDocumentEvidence', 'valuation', 'reviewedThesis', 'currentPrice', 'ownerAccountContext'])
  })

  it('returns policy-gated WAIT even with complete consistent evidence', () => {
    const inputs = evidence()
    const before = JSON.stringify(inputs)
    const result = buildLongTermDecisionIntelligence({ ...inputs, generatedAt: RETRIEVED_AT })
    expect(result).toMatchObject({ symbol: 'AAPL', recommendation: 'WAIT', recommendationEligibility: 'POLICY_NOT_AUTHORIZED',
      evidenceQuality: { completeness: '6/6', consistency: 'CONSISTENT' }, price: { value: 180, source: 'identified-test-provider', dataStatus: 'LIVE' },
      sizing: { status: 'WITHHELD', reason: 'long-term action policy is not yet authorized' }, nextAction: 'AUTHORIZE_DETERMINISTIC_LONG_TERM_ACTION_POLICY' })
    expect(result.valuation.modelFact).toBe(false)
    expect(Object.isFrozen(result)).toBe(true)
    expect(JSON.stringify(inputs)).toBe(before)
  })

  it('rejects stale/unidentified prices, mismatched thesis reviews and paper account context', () => {
    const inputs = evidence()
    inputs.priceEvidence.provenance.dataStatus = 'STALE'
    inputs.thesisReview.reviewFingerprint = 'different-review'
    inputs.accountContext = { ...inputs.accountContext, accountId: 'paper-portfolio' }
    const result = buildLongTermDecisionIntelligence({ ...inputs, generatedAt: RETRIEVED_AT })
    expect(result.recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(result.missingEvidence.map((item) => item.key)).toEqual(['reviewedThesis', 'currentPrice', 'ownerAccountContext'])
    expect(result.price).toBeNull()
  })

  it.each([-91_000, 1000])('blocks a LIVE-labeled quote with an ineligible source timestamp (%s ms)', (offset) => {
    const inputs = evidence()
    inputs.priceEvidence.provenance.asOf = new Date(Date.parse(RETRIEVED_AT) + offset).toISOString()
    const result = buildLongTermDecisionIntelligence({ ...inputs, actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt: RETRIEVED_AT })
    expect(result).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', price: null })
    expect(result.missingEvidence.map(({ key }) => key)).toEqual(['currentPrice'])
  })

  it('blocks a LIVE-labeled price when its source is unspecified', () => {
    const inputs = evidence()
    inputs.priceEvidence.provenance.provider = ' unknown '
    expect(buildLongTermDecisionIntelligence({ ...inputs, actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt: RETRIEVED_AT }))
      .toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', price: null })
  })

  it('compares a qualifying price above all scenarios without portfolio data or a reviewed thesis', () => {
    const inputs = evidence()
    const { low, base, high } = inputs.valuation.intrinsicValueRange
    inputs.priceEvidence.price = high * 1.2
    const result = buildLongTermDecisionIntelligence({ ...inputs, accountContext: null, thesisReview: null,
      actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt: RETRIEVED_AT })
    expect(result).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', recommendationEligibility: 'BLOCKED',
      sizing: { proposedAmountUsd: null, proposedShareQuantity: null }, valuationComparison: { researchOnly: true,
        classification: 'ABOVE_ALL_MODELED_SCENARIOS', policyMarginOfSafetyPercent: 25 } })
    for (const [scenario, value] of [['bear', low], ['base', base], ['bull', high]]) {
      expect(result.valuationComparison[scenario].marginOfSafetyPercent).toBeCloseTo((value - inputs.priceEvidence.price) / value * 100, 5)
    }
    expect(result.valuationComparison.policyEntryReferenceUsd).toBeCloseTo(Math.floor(base * 75) / 100, 2)
    expect(result.researchContext.facts.length).toBeGreaterThan(0)
    expect(result.businessResearch).toEqual(inputs.thesis.researchAssessment)
    const expired = buildLongTermDecisionIntelligence({ ...inputs, accountContext: null,
      generatedAt: new Date(Date.parse(RETRIEVED_AT) + 90_001).toISOString() })
    expect(expired.valuationComparison).toBeNull()
    expect(buildLongTermDecisionIntelligence({ ...inputs, valuation: { ...inputs.valuation, boundaries: { decisionEligible: false } },
      generatedAt: RETRIEVED_AT }).valuationComparison).toBeNull()
  })

  it('applies the versioned action policy without granting execution authority', () => {
    const inputs = evidence()
    inputs.priceEvidence.price = inputs.valuation.intrinsicValueRange.base * 0.7
    inputs.valuation = buildValuationAnalysis({ packet: inputs.fundamentalEvidence, assumptions: getValuationAssumptions('AAPL'), priceEvidence: inputs.priceEvidence })
    inputs.thesis = buildStructuredInvestmentThesis({ packet: inputs.fundamentalEvidence, valuation: inputs.valuation, filingEvidence: inputs.filingDocumentEvidence })
    inputs.thesisReview = { reviewFingerprint: inputs.thesis.reviewFingerprint, reviewedAt: RETRIEVED_AT }
    const result = buildLongTermDecisionIntelligence({ ...inputs, actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt: RETRIEVED_AT })
    expect(result).toMatchObject({ recommendation: 'BUY', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW',
      sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: expect.any(Number) }, nextAction: 'HUMAN_REVIEW_REQUIRED',
      boundaries: { recommendationAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' } })
  })

  it('shows the impact of a qualified proposal on direct plus disclosed VTI exposure without changing the proposed terms', () => {
    const inputs = evidence()
    const price = inputs.valuation.intrinsicValueRange.base * 0.7
    const evaluate = (now) => buildLongTermDecisionIntelligence({ ...inputs, generatedAt: now, actionPolicy: LONG_TERM_ACTION_POLICY,
      fundamentalEvidence: { ...inputs.fundamentalEvidence, freshness: { ...inputs.fundamentalEvidence.freshness, freshThrough: now } },
      accountContext: { ...inputs.accountContext, asOfDate: now.slice(0, 10), holdings: [{ symbol: 'VTI', quantity: 0.5 }] },
      priceEvidence: { ...inputs.priceEvidence, price, provenance: { ...inputs.priceEvidence.provenance, asOf: now } },
      portfolioMark: { symbol: 'VTI', mic: 'ARCX', currency: 'USD', source: 'identified-test-provider', asOf: now, value: 200, dataStatus: 'LIVE' },
    })
    const now = '2026-12-04T22:00:00Z'
    const result = evaluate(now)
    expect(result.recommendation).toBe('BUY')
    const { vtiIssuerExposure } = result
    expect(vtiIssuerExposure).toMatchObject({ asOfDate: '2026-09-30', expiresAt: '2027-01-28T23:59:59.999Z', holdingWeightPercent: 6.64,
      sourceUrl: expect.stringContaining('000003640526000663') })
    expect(vtiIssuerExposure.throughVtiPercent).toBeCloseTo(6.64 / 300 * 100)
    expect(vtiIssuerExposure.beforePercent).toBe(vtiIssuerExposure.throughVtiPercent)
    expect(vtiIssuerExposure.afterPercent).toBeCloseTo((6.64 + result.sizing.proposedShareQuantity * price) / 300 * 100)
    const saved = buildLongTermRecommendationEvidence({ composed: { ...inputs, generatedAt: now, intelligence: result } })
    expect(saved.decision.vtiIssuerExposure).toEqual(vtiIssuerExposure)
    const expired = evaluate('2027-01-29T00:00:00Z')
    expect(expired).toMatchObject({ recommendation: 'BUY', sizing: result.sizing, vtiIssuerExposure: null })
  })

  it.each([
    { asOf: '2025-05-10T11:58:29Z' }, { asOf: '2025-05-10T12:00:01Z' },
    { currency: 'CAD' }, { mic: 'XNAS' }, { dataStatus: 'MOCK' },
  ])('withholds exact sizing for an ineligible VTI mark (%j)', (invalid) => {
    const inputs = evidence()
    inputs.priceEvidence.price = inputs.valuation.intrinsicValueRange.base * 0.7
    inputs.accountContext = { ...inputs.accountContext, holdings: [{ symbol: 'VTI', quantity: 1 }] }
    const portfolioMark = { symbol: 'VTI', mic: 'ARCX', currency: 'USD', source: 'identified-test-provider',
      asOf: RETRIEVED_AT, value: 200, dataStatus: 'LIVE', ...invalid }
    expect(buildLongTermDecisionIntelligence({ ...inputs, generatedAt: RETRIEVED_AT, actionPolicy: LONG_TERM_ACTION_POLICY, portfolioMark }))
      .toMatchObject({ recommendation: 'WAIT', portfolioPricing: null, sizing: { proposedAmountUsd: null, proposedShareQuantity: null } })
  })

  it('plans a manual SELL from reviewed thesis criteria and real normalized loss observations', () => {
    const inputs = evidence()
    const acquisition = appleAcquisitionFixture()
    const facts = acquisition.companyFacts.data.facts['us-gaap']
    for (const concept of ['OperatingIncomeLoss', 'NetCashProvidedByUsedInOperatingActivities']) {
      for (const observation of facts[concept].units.USD) {
        if (observation.fp === 'FY' && [2024, 2023].includes(observation.fy)) observation.val = -10_000
      }
    }
    inputs.fundamentalEvidence = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition, generatedAt: RETRIEVED_AT })
    inputs.valuation = buildValuationAnalysis({ packet: inputs.fundamentalEvidence, assumptions: getValuationAssumptions('AAPL'), priceEvidence: inputs.priceEvidence })
    inputs.accountContext = { ...inputs.accountContext, holdings: [{ symbol: 'AAPL', quantity: 0.125 }] }
    const priorReviewedThesis = { id: 'review-older', payload: { reviewedAt: '2022-11-01T12:00:00Z',
      thesis: { status: 'DRAFT_EVIDENCE_ONLY', symbol: 'AAPL', issuer: inputs.fundamentalEvidence.issuer, reviewFingerprint: 'reviewed-positive-baseline',
        exitRule: INVESTMENT_THESIS_EXIT_RULE, facts: [{ key: 'freeCashFlow', value: 111300, unit: 'USD', evidence: { filed: '2022-10-28' } }] } } }
    const request = { ...inputs, priorReviewedThesis, actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt: RETRIEVED_AT }
    expect(inputs.valuation.status).toBe('INSUFFICIENT_EVIDENCE')
    expect(buildLongTermDecisionIntelligence(request)).toMatchObject({
      recommendation: 'SELL', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', missingEvidence: [],
      thesisExit: { reviewedVersionId: 'review-older', evidence: expect.arrayContaining([
        expect.objectContaining({ measure: 'Operating income', unit: 'USD', value: -10_000, end: '2024-09-28' }),
        expect.objectContaining({ measure: 'Free cash flow', unit: 'USD', value: -21_000, end: '2023-09-30' }),
      ]) },
      sizing: { side: 'SELL', proposedAmountUsd: 22.5, proposedShareQuantity: 0.125 },
      boundaries: { automaticExecution: false, liveBrokerExecution: 'NEVER' },
    })
    expect(buildLongTermDecisionIntelligence({ ...request, priorReviewedThesis: null }).recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(buildLongTermDecisionIntelligence({ ...request, accountContext: { ...inputs.accountContext, fractionalPlanningSymbols: [] } }))
      .toMatchObject({ recommendation: 'SELL', sizing: { status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null } })
    expect(buildLongTermDecisionIntelligence({ ...request, accountContext: { ...inputs.accountContext, holdings: [{ symbol: 'AAPL', quantity: 0.1259 }] } }))
      .toMatchObject({ recommendation: 'SELL', sizing: { status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null } })
    expect(buildLongTermDecisionIntelligence({ ...request, accountContext: { ...inputs.accountContext, holdings: [{ symbol: 'AAPL', quantity: 0.001 }] } }))
      .toMatchObject({ recommendation: 'SELL', sizing: { status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null } })
    expect(buildLongTermDecisionIntelligence({ ...request, actionPolicy: { ...LONG_TERM_ACTION_POLICY, maximumInitialTrancheUsd: 500 } }).recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(buildLongTermDecisionIntelligence({ ...request, accountContext: { ...inputs.accountContext, asOfDate: '2025-05-01' } }).recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(buildLongTermDecisionIntelligence({ ...request, accountContext: { ...inputs.accountContext, holdings: [] } }).recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(buildLongTermDecisionIntelligence({ ...request, filingDocumentEvidence: { ...inputs.filingDocumentEvidence,
      filing: { ...inputs.filingDocumentEvidence.filing, accessionNumber: 'conflict' } } }).recommendation).toBe('INSUFFICIENT_EVIDENCE')

    const latestCashFlow = facts.NetCashProvidedByUsedInOperatingActivities.units.USD.find((item) => item.fp === 'FY' && item.fy === 2024)
    latestCashFlow.val = null
    const missingCashFlow = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition, generatedAt: RETRIEVED_AT })
    expect(missingCashFlow.metrics.freeCashFlow.history.annual.some(({ end }) => end === '2024-09-28')).toBe(false)
    expect(buildLongTermDecisionIntelligence({ ...request, fundamentalEvidence: missingCashFlow }).recommendation).toBe('INSUFFICIENT_EVIDENCE')
  })
})
