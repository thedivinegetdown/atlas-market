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

const MSFT_CAPITAL_INTENSITY_V1 = Object.freeze({
  version: 'msft-earnings-and-lease-capital-assumptions-v1',
  symbol: 'MSFT',
  cik: '0000789019',
  modelClass: 'ESTABLISHED_OPERATING_COMPANY',
  method: 'HISTORICAL_EARNINGS_MULTIPLE',
  status: 'ANALYST_ASSUMPTIONS_NOT_MARKET_FACTS',
  reviewRequired: true,
  contextSourceUrl: 'https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm',
  limitations: Object.freeze([
    'The reference is the lower of two aligned annual GAAP diluted EPS observations. It is a conservative historical input, with no forecast or adjustment for nonoperating gains or losses.',
    'The finance-lease investment proxy subtracts new leased assets from cash after cash capital expenditure. New lease assets are noncash, and this proxy measures investment intensity rather than cash available to distribute.',
    'Cash after principal payments is disclosed separately. Finance-lease interest already affects operating cash flow. The model does not subtract principal and newly leased assets together.',
    'Each combined scenario uses the lower of the historical earnings and capital-intensity estimates. It uses the diluted share count in each reported year and assumes no forecast of future dilution, cash flows or investment income.',
    'Bear, base and bull multiples are illustrative assumptions. They are independent of historical trading multiples and are not price targets.',
  ]),
  scenarios: Object.freeze({
    bear: scenario({ earningsMultiple: 16, leaseAdjustedCashFlowMultiple: 14 }),
    base: scenario({ earningsMultiple: 21, leaseAdjustedCashFlowMultiple: 18 }),
    bull: scenario({ earningsMultiple: 27, leaseAdjustedCashFlowMultiple: 22 }),
  }),
})

const PROFILES = Object.freeze({ AAPL: AAPL_V1, MSFT: MSFT_CAPITAL_INTENSITY_V1 })

export function getValuationAssumptions(symbol) {
  return PROFILES[String(symbol ?? '').trim().toUpperCase()] ?? null
}

