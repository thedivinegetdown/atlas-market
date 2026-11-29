import { describe, expect, it } from 'vitest'
import { INVESTMENT_DECISION_DOMAINS, buildInvestmentAccountContext, getInvestmentWorkflow, listInvestmentWorkflows } from '../lib/investment/investmentWorkflow.js'

describe('separate investment workflows', () => {
  it('keeps long-term and swing account references, planning assumptions and priorities separate', () => {
    const longTerm = getInvestmentWorkflow(INVESTMENT_DECISION_DOMAINS.LONG_TERM)
    const swing = getInvestmentWorkflow(INVESTMENT_DECISION_DOMAINS.SWING)
    expect(listInvestmentWorkflows()).toHaveLength(2)
    expect(longTerm).toMatchObject({ accountId: 'fidelity-roth-ira', accountReference: 'Fidelity Roth IRA', planningAssumptions: { initialCapitalApproxUsd: 200, contributionFrequency: 'WEEKLY', contributionRangeUsd: { minimum: 20, maximum: 30 } } })
    expect(swing).toMatchObject({ accountId: 'fidelity-individual', accountReference: 'Fidelity Individual', planningAssumptions: { initialCapitalApproxUsd: 100, contributionFrequency: 'MONTHLY', contributionRangeUsd: { minimum: 30, maximum: 30 } } })
    expect(longTerm.priorities).toContain('diversified ETF exposure')
    expect(swing.priorities).toContain('verified technical setups')
    expect(longTerm.execution.liveBrokerExecution).toBe('NEVER')
    expect(swing.execution.liveBrokerExecution).toBe('NEVER')
  })

  it('never promotes planning assumptions or paper balances into actual account data', () => {
    const missing = buildInvestmentAccountContext({ decisionDomain: INVESTMENT_DECISION_DOMAINS.LONG_TERM })
    expect(missing).toMatchObject({ status: 'OWNER_INPUT_REQUIRED', actualPortfolio: null, planningAssumptionClassification: 'NOT_A_VERIFIED_ACCOUNT_BALANCE',
      boundaries: { brokerageConnected: false, liveBrokerExecution: 'NEVER', paperBalancesAreActualBalances: false, recommendationAuthority: false } })
    const ownerReported = buildInvestmentAccountContext({ decisionDomain: INVESTMENT_DECISION_DOMAINS.SWING, ownerPortfolio: { cashUsd: 125 } })
    expect(ownerReported).toMatchObject({ status: 'OWNER_REPORTED_UNVERIFIED', accountId: 'fidelity-individual', actualPortfolio: { cashUsd: 125, evidenceClassification: 'OWNER_REPORTED_UNVERIFIED' } })
    expect(buildInvestmentAccountContext({ decisionDomain: 'PAPER_PORTFOLIO' }).status).toBe('INVALID_DOMAIN')
  })
})
