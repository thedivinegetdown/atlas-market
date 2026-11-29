const scenario = (definition) => Object.freeze(definition)

const AAPL_V1 = Object.freeze({
  version: 'aapl-valuation-assumptions-v1',
  symbol: 'AAPL',
  modelClass: 'ESTABLISHED_OPERATING_COMPANY',
  createdAt: '2026-11-29T00:00:00.000Z',
  reviewRequired: true,
  status: 'ANALYST_ASSUMPTIONS_NOT_MARKET_FACTS',
  horizonYears: 5,
  scenarios: Object.freeze({
    bear: scenario({ explicitGrowthRate: 0.03, terminalGrowthRate: 0.015, discountRate: 0.11, annualDilutionRate: 0.01, earningsMultiple: 18, freeCashFlowMultiple: 16 }),
    base: scenario({ explicitGrowthRate: 0.06, terminalGrowthRate: 0.025, discountRate: 0.09, annualDilutionRate: 0, earningsMultiple: 24, freeCashFlowMultiple: 22 }),
    bull: scenario({ explicitGrowthRate: 0.09, terminalGrowthRate: 0.03, discountRate: 0.08, annualDilutionRate: -0.01, earningsMultiple: 30, freeCashFlowMultiple: 28 }),
  }),
})

const PROFILES = Object.freeze({ AAPL: AAPL_V1 })

export function getValuationAssumptions(symbol) {
  return PROFILES[String(symbol ?? '').trim().toUpperCase()] ?? null
}

