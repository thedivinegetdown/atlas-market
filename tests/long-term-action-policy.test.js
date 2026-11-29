import { describe, expect, it } from 'vitest'
import { evaluateLongTermActionPolicy, LONG_TERM_ACTION_POLICY } from '../lib/intelligence/longTermActionPolicy.js'

const input = (overrides = {}) => ({ eligibility: { recommendation: 'WAIT', symbol: 'AAPL', evidenceQuality: { completeness: '6/6' } },
  valuation: { intrinsicValueRange: { base: 200 } }, priceEvidence: { price: 140 },
  accountContext: { cashUsd: 200, holdings: [] }, policy: LONG_TERM_ACTION_POLICY, ...overrides })

describe('deterministic long-term action policy', () => {
  it('qualifies a bounded fractional BUY plan only with margin, cash and an empty valued portfolio', () => {
    const result = evaluateLongTermActionPolicy(input())
    expect(result).toMatchObject({ recommendation: 'BUY', eligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', marginOfSafetyPercent: 30,
      sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 50, proposedShareQuantity: 0.333333, limitPriceUsd: 150,
        allocationImpactPercent: 25, fractionalSharesAssumed: true, classification: 'OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN' },
      boundaries: { humanReviewRequired: true, recommendationAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' } })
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

  it('adds within the disclosed concentration and cash ceilings at the maximum entry price', () => {
    const result = evaluateLongTermActionPolicy(input({ accountContext: { cashUsd: 200, holdings: [{ symbol: 'AAPL', quantity: 0.1 }] } }))
    expect(result).toMatchObject({ recommendation: 'ADD', sizing: { side: 'BUY', limitPriceUsd: 150, proposedAmountUsd: 38.75 } })
    const allocationAtLimit = (0.1 + result.sizing.proposedShareQuantity) * result.sizing.limitPriceUsd / 215
    expect(allocationAtLimit).toBeLessThanOrEqual(0.25)
  })

  it('sizes a partial reduction only when overvaluation and concentration both qualify', () => {
    const params = { valuation: { intrinsicValueRange: { base: 200, high: 240 } }, priceEvidence: { price: 300 },
      accountContext: { cashUsd: 100, holdings: [{ symbol: 'AAPL', quantity: 1 }] } }
    expect(evaluateLongTermActionPolicy(input(params))).toMatchObject({ recommendation: 'REDUCE', sizing: { side: 'SELL', limitPriceUsd: 288,
      proposedAmountUsd: 75, proposedShareQuantity: 0.25, beforeIssuerAllocationPercent: 75, afterIssuerAllocationPercent: 56.25 } })
    expect(evaluateLongTermActionPolicy(input({ ...params, priceEvidence: { price: 287.99 } })).recommendation).toBe('HOLD')
    expect(evaluateLongTermActionPolicy(input({ ...params, accountContext: { ...params.accountContext, cashUsd: 1200 } })).recommendation).toBe('HOLD')
  })

  it('withholds an action for unusable quantity or a price above the actual entry ceiling', () => {
    expect(evaluateLongTermActionPolicy(input({ accountContext: { cashUsd: 0.01, holdings: [] } }))).toMatchObject({ recommendation: 'WAIT', sizing: { status: 'WITHHELD' } })
    expect(evaluateLongTermActionPolicy(input({ priceEvidence: { price: 150.001 } })).recommendation).toBe('WAIT')
  })

  it('fails closed for incomplete evidence or altered policy integrity', () => {
    expect(evaluateLongTermActionPolicy(input({ eligibility: { recommendation: 'INSUFFICIENT_EVIDENCE', evidenceQuality: { completeness: '5/6' } } })).recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(evaluateLongTermActionPolicy(input({ policy: { ...LONG_TERM_ACTION_POLICY, maximumInitialTrancheUsd: 500 } }))).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', eligibility: 'POLICY_INVALID' })
  })
})
