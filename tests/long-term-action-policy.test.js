import { describe, expect, it } from 'vitest'
import { evaluateLongTermActionPolicy, LONG_TERM_ACTION_POLICY } from '../lib/intelligence/longTermActionPolicy.js'

const input = (overrides = {}) => ({ eligibility: { recommendation: 'WAIT', symbol: 'AAPL', evidenceQuality: { completeness: '6/6' } },
  valuation: { intrinsicValueRange: { base: 200 } }, priceEvidence: { price: 140 },
  accountContext: { cashUsd: 200, holdings: [] }, policy: LONG_TERM_ACTION_POLICY, ...overrides })

describe('deterministic long-term action policy', () => {
  it('qualifies a bounded fractional BUY plan only with margin, cash and an empty valued portfolio', () => {
    const result = evaluateLongTermActionPolicy(input())
    expect(result).toMatchObject({ recommendation: 'BUY', eligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', marginOfSafetyPercent: 30,
      sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 50, proposedShareQuantity: 0.357143,
        allocationImpactPercent: 25, fractionalSharesAssumed: true, classification: 'OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN' },
      boundaries: { humanReviewRequired: true, recommendationAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER', reduceSellEnabled: false } })
  })

  it('returns WAIT below the disclosed margin threshold and never invents cash', () => {
    expect(evaluateLongTermActionPolicy(input({ priceEvidence: { price: 160 } }))).toMatchObject({ recommendation: 'WAIT', marginOfSafetyPercent: 20, sizing: { status: 'WITHHELD' } })
    expect(evaluateLongTermActionPolicy(input({ accountContext: { cashUsd: null, holdings: [] } }))).toMatchObject({ recommendation: 'WAIT', sizing: { proposedAmountUsd: null, proposedShareQuantity: null } })
  })

  it('withholds ADD/BUY sizing for existing or otherwise unpriced holdings', () => {
    const existing = evaluateLongTermActionPolicy(input({ accountContext: { cashUsd: 200, holdings: [{ symbol: 'AAPL', quantity: 0.5 }] } }))
    expect(existing).toMatchObject({ recommendation: 'HOLD', sizing: { status: 'WITHHELD', proposedAmountUsd: null } })
    const other = evaluateLongTermActionPolicy(input({ accountContext: { cashUsd: 200, holdings: [{ symbol: 'MSFT', quantity: 0.5 }] } }))
    expect(other).toMatchObject({ recommendation: 'WAIT', eligibility: 'PORTFOLIO_VALUATION_REQUIRED', sizing: { status: 'WITHHELD' } })
  })

  it('fails closed for incomplete evidence or altered policy integrity', () => {
    expect(evaluateLongTermActionPolicy(input({ eligibility: { recommendation: 'INSUFFICIENT_EVIDENCE', evidenceQuality: { completeness: '5/6' } } })).recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(evaluateLongTermActionPolicy(input({ policy: { ...LONG_TERM_ACTION_POLICY, maximumInitialTrancheUsd: 500 } }))).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', eligibility: 'POLICY_INVALID' })
  })
})
