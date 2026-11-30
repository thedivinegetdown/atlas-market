export const INVESTMENT_DECISION_DOMAINS = Object.freeze({
  LONG_TERM: 'LONG_TERM_INVESTMENT',
  SWING: 'SWING_TRADE',
})

export const LONG_TERM_HOLDING_ALERT_PREFIXES = Object.freeze({
  fundamental: 'long-term-fundamental-',
  allocation: 'long-term-allocation-',
})

const WORKFLOWS = Object.freeze({
  [INVESTMENT_DECISION_DOMAINS.LONG_TERM]: Object.freeze({
    decisionDomain: INVESTMENT_DECISION_DOMAINS.LONG_TERM,
    label: 'Long-term investing',
    accountId: 'fidelity-roth-ira',
    accountReference: 'Fidelity Roth IRA',
    objective: 'Long-term wealth building over 5–10+ years',
    planningAssumptions: Object.freeze({ initialCapitalApproxUsd: 200, contributionFrequency: 'WEEKLY', contributionRangeUsd: Object.freeze({ minimum: 20, maximum: 30 }), horizon: '5–10+ years' }),
    priorities: Object.freeze(['diversified ETF exposure', 'high-quality compounders', 'financial strength', 'reasonable valuation', 'portfolio diversification']),
    execution: Object.freeze({ broker: 'Fidelity', mode: 'MANUAL_OWNER_EXECUTION', liveBrokerExecution: 'NEVER' }),
  }),
  [INVESTMENT_DECISION_DOMAINS.SWING]: Object.freeze({
    decisionDomain: INVESTMENT_DECISION_DOMAINS.SWING,
    label: 'Swing trading',
    accountId: 'fidelity-individual',
    accountReference: 'Fidelity Individual',
    objective: 'Secondary, risk-bounded swing-trade research',
    planningAssumptions: Object.freeze({ initialCapitalApproxUsd: 100, contributionFrequency: 'MONTHLY', contributionRangeUsd: Object.freeze({ minimum: 30, maximum: 30 }), horizon: 'Setup-defined holding period' }),
    priorities: Object.freeze(['verified technical setups', 'liquidity', 'volume confirmation', 'catalyst awareness', 'risk/reward discipline']),
    execution: Object.freeze({ broker: 'Fidelity', mode: 'MANUAL_OWNER_EXECUTION', liveBrokerExecution: 'NEVER' }),
  }),
})

export function getInvestmentWorkflow(decisionDomain) {
  return WORKFLOWS[String(decisionDomain ?? '').trim().toUpperCase()] ?? null
}

export function listInvestmentWorkflows() {
  return Object.freeze(Object.values(WORKFLOWS))
}

export function buildInvestmentAccountContext({ decisionDomain, ownerPortfolio = null } = {}) {
  const workflow = getInvestmentWorkflow(decisionDomain)
  if (!workflow) return Object.freeze({ status: 'INVALID_DOMAIN', decisionDomain: null, actualPortfolio: null })
  const ownerSupplied = ownerPortfolio && typeof ownerPortfolio === 'object'
  return Object.freeze({ status: ownerSupplied ? 'OWNER_REPORTED_UNVERIFIED' : 'OWNER_INPUT_REQUIRED', decisionDomain: workflow.decisionDomain,
    accountId: workflow.accountId, accountReference: workflow.accountReference,
    planningAssumptions: workflow.planningAssumptions, planningAssumptionClassification: 'NOT_A_VERIFIED_ACCOUNT_BALANCE',
    actualPortfolio: ownerSupplied ? Object.freeze({ ...ownerPortfolio, evidenceClassification: 'OWNER_REPORTED_UNVERIFIED' }) : null,
    boundaries: Object.freeze({ brokerageConnected: false, liveBrokerExecution: 'NEVER', manualOwnerExecutionOnly: true,
      paperBalancesAreActualBalances: false, recommendationAuthority: false }) })
}
