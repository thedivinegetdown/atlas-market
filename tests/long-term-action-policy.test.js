import { describe, expect, it } from 'vitest'
import { evaluateLongTermActionPolicy, LONG_TERM_ACTION_POLICY } from '../lib/intelligence/longTermActionPolicy.js'

const input = (overrides = {}) => ({ eligibility: { recommendation: 'WAIT', symbol: 'AAPL', evidenceQuality: { completeness: '6/6' } },
  valuation: { intrinsicValueRange: { base: 200 } }, priceEvidence: { price: 140 },
  accountContext: { cashUsd: 200, holdings: [], fractionalPlanningSymbols: ['AAPL'] }, policy: LONG_TERM_ACTION_POLICY, ...overrides })

describe('deterministic long-term action policy', () => {
  it('qualifies a bounded fractional BUY plan only with margin, cash and an empty valued portfolio', () => {
    const result = evaluateLongTermActionPolicy(input())
    expect(result).toMatchObject({ recommendation: 'BUY', eligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', marginOfSafetyPercent: 30,
      sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 49.95, proposedShareQuantity: 0.333, limitPriceUsd: 150,
        allocationImpactPercent: 24.98, fractionalSharesAssumed: true, classification: 'OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN' },
      boundaries: { humanReviewRequired: true, recommendationAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' } })
  })

  it('returns WAIT below the disclosed margin threshold and never invents cash', () => {
    expect(evaluateLongTermActionPolicy(input({ priceEvidence: { price: 160 } }))).toMatchObject({ recommendation: 'WAIT', marginOfSafetyPercent: 20, sizing: { status: 'WITHHELD' } })
    expect(evaluateLongTermActionPolicy(input({ accountContext: { cashUsd: null, holdings: [] } }))).toMatchObject({ recommendation: 'WAIT', sizing: { proposedAmountUsd: null, proposedShareQuantity: null } })
  })

  it('keeps synthetic weekly contributions separate from available capital and preserves the allocation ceiling', () => {
    const before={cashUsd:200,totalContributionsUsd:200,holdings:[],fractionalPlanningSymbols:['AAPL']}
    for (const contribution of [20,25,30]) {
      // An increased historical contribution total cannot increase spendable cash.
      const unconfirmed=evaluateLongTermActionPolicy(input({accountContext:{...before,cashUsd:0,totalContributionsUsd:200+contribution}}))
      expect(unconfirmed).toMatchObject({recommendation:'WAIT',sizing:{proposedAmountUsd:null,proposedShareQuantity:null}})
      const funded=evaluateLongTermActionPolicy(input({accountContext:{...before,cashUsd:200+contribution,totalContributionsUsd:200+contribution}}))
      expect(funded.recommendation).toBe('BUY')
      expect(funded.sizing.proposedAmountUsd).toBeLessThanOrEqual(50)
      expect(funded.sizing.proposedAmountUsd/(200+contribution)).toBeLessThanOrEqual(.25)
    }
  })

  it('withholds ADD/BUY sizing for existing or otherwise unpriced holdings', () => {
    const existing = evaluateLongTermActionPolicy(input({ accountContext: { cashUsd: 200, holdings: [{ symbol: 'AAPL', quantity: 0.5 }] } }))
    expect(existing).toMatchObject({ recommendation: 'HOLD', sizing: { status: 'WITHHELD', proposedAmountUsd: null } })
    const other = evaluateLongTermActionPolicy(input({ accountContext: { cashUsd: 200, holdings: [{ symbol: 'MSFT', quantity: 0.5 }] } }))
    expect(other).toMatchObject({ recommendation: 'WAIT', eligibility: 'PORTFOLIO_VALUATION_REQUIRED', sizing: { status: 'WITHHELD' } })
  })

  it('adds within the disclosed concentration and cash ceilings at the maximum entry price', () => {
    const result = evaluateLongTermActionPolicy(input({ accountContext: { cashUsd: 200, fractionalPlanningSymbols: ['AAPL'], holdings: [{ symbol: 'AAPL', quantity: 0.1 }] } }))
    expect(result).toMatchObject({ recommendation: 'ADD', sizing: { side: 'BUY', limitPriceUsd: 150, proposedAmountUsd: 38.7 } })
    const allocationAtLimit = (0.1 + result.sizing.proposedShareQuantity) * result.sizing.limitPriceUsd / 215
    expect(allocationAtLimit).toBeLessThanOrEqual(0.25)
  })

  it('sizes ADD against the marked VTI holding and the target allocation at the proposed limit', () => {
    const accountContext = { cashUsd: 200, fractionalPlanningSymbols: ['AAPL'], holdings: [{ symbol: 'AAPL', quantity: 0.2 }, { symbol: 'VTI', quantity: 0.5 }] }
    const priced = { symbol: 'VTI', quantity: 0.5, marketValueUsd: 100 }
    const result = evaluateLongTermActionPolicy(input({ accountContext, additionalHolding: priced }))
    expect(result).toMatchObject({ recommendation: 'ADD', sizing: { limitPriceUsd: 150, proposedAmountUsd: 49.95,
      beforeIssuerAllocationPercent: 8.54, afterIssuerAllocationPercent: 22.75 } })
    expect((0.2 + result.sizing.proposedShareQuantity) * result.sizing.limitPriceUsd / 330).toBeLessThanOrEqual(0.25)
    expect(evaluateLongTermActionPolicy(input({ accountContext, additionalHolding: { ...priced, quantity: 0.4 } })).recommendation).toBe('HOLD')
  })

  it('includes the marked holding when checking whether REDUCE is justified by concentration', () => {
    const accountContext = { cashUsd: 100, fractionalPlanningSymbols: ['AAPL'], holdings: [{ symbol: 'AAPL', quantity: 0.5 }, { symbol: 'VTI', quantity: 2 }] }
    const params = { accountContext, valuation: { intrinsicValueRange: { base: 200, high: 240 } }, priceEvidence: { price: 300 } }
    expect(evaluateLongTermActionPolicy(input({ ...params, additionalHolding: { symbol: 'VTI', quantity: 2, marketValueUsd: 400 } })))
      .toMatchObject({ recommendation: 'HOLD', sizing: { status: 'WITHHELD' } })
    expect(evaluateLongTermActionPolicy(input({ ...params, additionalHolding: { symbol: 'VTI', quantity: 2, marketValueUsd: 100 } })))
      .toMatchObject({ recommendation: 'REDUCE', sizing: { beforeIssuerAllocationPercent: 42.86, proposedShareQuantity: 0.125 } })
  })

  it('sizes a partial reduction only when overvaluation and concentration both qualify', () => {
    const params = { valuation: { intrinsicValueRange: { base: 200, high: 240 } }, priceEvidence: { price: 300 },
      accountContext: { cashUsd: 100, fractionalPlanningSymbols: ['AAPL'], holdings: [{ symbol: 'AAPL', quantity: 1 }] } }
    expect(evaluateLongTermActionPolicy(input(params))).toMatchObject({ recommendation: 'REDUCE', sizing: { side: 'SELL', limitPriceUsd: 288,
      proposedAmountUsd: 75, proposedShareQuantity: 0.25, beforeIssuerAllocationPercent: 75, afterIssuerAllocationPercent: 56.25 } })
    expect(evaluateLongTermActionPolicy(input({ ...params, priceEvidence: { price: 287.99 } })).recommendation).toBe('HOLD')
    expect(evaluateLongTermActionPolicy(input({ ...params, accountContext: { ...params.accountContext, cashUsd: 1200 } })).recommendation).toBe('HOLD')
  })

  it('withholds an action for unusable quantity or a price above the actual entry ceiling', () => {
    expect(evaluateLongTermActionPolicy(input({ accountContext: { cashUsd: 0.01, holdings: [] } }))).toMatchObject({ recommendation: 'WAIT', sizing: { status: 'WITHHELD' } })
    expect(evaluateLongTermActionPolicy(input({ priceEvidence: { price: 150.001 } })).recommendation).toBe('WAIT')
  })

  it('keeps unconfirmed symbols whole-share only and applies the fractional minimum at the applicable reference price', () => {
    const unconfirmed = { cashUsd: 200, holdings: [], fractionalPlanningSymbols: ['MSFT'] }
    expect(evaluateLongTermActionPolicy(input({ accountContext: unconfirmed }))).toMatchObject({ recommendation: 'WAIT',
      sizing: { proposedShareQuantity: null, reason: expect.stringContaining('whole-share') } })
    const whole = evaluateLongTermActionPolicy(input({ accountContext: unconfirmed, priceEvidence: { price: 30 }, valuation: { intrinsicValueRange: { base: 60 } } }))
    expect(whole).toMatchObject({ recommendation: 'BUY', sizing: { proposedAmountUsd: 45, proposedShareQuantity: 1, fractionalSharesAssumed: false } })
    expect(evaluateLongTermActionPolicy(input({ accountContext: { ...unconfirmed, cashUsd: 4.5, fractionalPlanningSymbols: ['AAPL'] } })))
      .toMatchObject({ recommendation: 'WAIT', sizing: { proposedShareQuantity: null, reason: expect.stringContaining('$1 minimum') } })
  })

  it('fails closed for incomplete evidence or altered policy integrity', () => {
    expect(evaluateLongTermActionPolicy(input({ eligibility: { recommendation: 'INSUFFICIENT_EVIDENCE', evidenceQuality: { completeness: '5/6' } } })).recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(evaluateLongTermActionPolicy(input({ policy: { ...LONG_TERM_ACTION_POLICY, maximumInitialTrancheUsd: 500 } }))).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', eligibility: 'POLICY_INVALID' })
  })
})
