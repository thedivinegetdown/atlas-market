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

const MSFT_EARNINGS_V1 = Object.freeze({
  version: 'msft-earnings-research-assumptions-v1',
  symbol: 'MSFT',
  cik: '0000789019',
  modelClass: 'ESTABLISHED_OPERATING_COMPANY',
  method: 'HISTORICAL_EARNINGS_MULTIPLE',
  status: 'ANALYST_ASSUMPTIONS_NOT_MARKET_FACTS',
  decisionEligible: false,
  reviewRequired: true,
  contextSourceUrl: 'https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm',
  limitations: Object.freeze([
    'The reference is the lower of two aligned annual GAAP diluted EPS observations. It is a conservative historical input, with no forecast or adjustment for nonoperating gains or losses.',
    'Finance leases and datacenter capital spending affect cash-flow comparability. This profile uses historical earnings multiples and requires review of lease-adjusted cash flow before decision use.',
    'Bear, base and bull multiples are illustrative assumptions. They are independent of historical trading multiples and are not price targets.',
  ]),
  scenarios: Object.freeze({
    bear: scenario({ earningsMultiple: 16 }),
    base: scenario({ earningsMultiple: 21 }),
    bull: scenario({ earningsMultiple: 27 }),
  }),
})

const PROFILES = Object.freeze({ AAPL: AAPL_V1, MSFT: MSFT_EARNINGS_V1 })

export function getValuationAssumptions(symbol) {
  return PROFILES[String(symbol ?? '').trim().toUpperCase()] ?? null
}

