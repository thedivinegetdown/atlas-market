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

const NVDA_HISTORICAL_EARNINGS_V2 = Object.freeze({
  version: 'nvda-historical-earnings-assumptions-v2',
  symbol: 'NVDA',
  cik: '0001045810',
  modelClass: 'SEMICONDUCTOR_OPERATING_COMPANY',
  method: 'HISTORICAL_EARNINGS_MULTIPLE',
  researchOnly: true,
  maximumAnnualFilingAgeDays: 400,
  status: 'ANALYST_ASSUMPTIONS_NOT_MARKET_FACTS',
  reviewRequired: true,
  contextSourceUrl: 'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm',
  limitations: Object.freeze([
    'The lower of two annual GAAP diluted EPS figures reported together in the latest annual filing anchors the scenarios.',
    'The cited filing describes customer concentration and export restrictions. The scenarios do not estimate future demand, customer spending or policy changes.',
    'Reported EPS retains nonoperating gains and losses. The model does not forecast cash flow, dilution or reinvestment and withholds a comparison with the market price.',
    'Operating cash conversion compares operating cash flow with net income for the same filed year. It excludes capital spending and is disclosed separately from the EPS-based valuation.',
    'The 15×, 20× and 25× multiples are illustrative assumptions. They do not come from historical trading multiples or price targets.',
  ]),
  scenarios: Object.freeze({
    bear: scenario({ earningsMultiple: 15 }),
    base: scenario({ earningsMultiple: 20 }),
    bull: scenario({ earningsMultiple: 25 }),
  }),
})

const ALPHABET_OPERATING_V1 = Object.freeze({
  version: 'googl-operating-cash-margin-assumptions-v2', symbol: 'GOOGL', cik: '0001652044', mic: 'XNAS', sic: '7370',
  modelClass: 'OPERATING_BUSINESS_EQUITY_CASH_FLOW_PROXY', method: 'OPERATING_CASH_MARGIN_DCF', researchOnly: true,
  cashExpenditureBasis: 'PPE_CASH_PURCHASES',
  status: 'ANALYST_ASSUMPTIONS_NOT_MARKET_FACTS', reviewRequired: true, horizonYears: 5,
  contextSourceUrl: 'https://www.sec.gov/Archives/edgar/data/1652044/000165204426000018/goog-20251231.htm',
  quoteIdentity: Object.freeze({ exchange: 'NASDAQ', compatibleMics: Object.freeze(['XNAS', 'XNGS']) }),
  limitations: Object.freeze([
    'The equity cash-flow proxy deducts cash capital expenditure and reported stock-based compensation from operating cash flow. Stock-based compensation is treated as an economic cost; future diluted shares are held constant rather than assuming free buybacks or charging that cost twice.',
    'The starting cash-flow margin is the lower of trailing and latest fiscal year-to-date margins. Future revenue growth and normalized margins are scenario assumptions, including the possibility of several years of negative cash flow.',
    'The latest disclosed debt, cash, marketable securities and lease liabilities are balance-sheet context. Financing effects are embedded in operating cash flow; this is an equity cash-flow approximation, not an enterprise-value bridge or a forecast of net borrowing.',
    'The latest filed discrete-quarter weighted-average diluted share count is a per-share proxy, not an exact point-in-time count. Historical reported diluted share changes are disclosed separately.',
    'The target margins reflect illustrative stress and recovery around historical cash conversion; they are not management guidance. No forecast of investment gains, acquisition proceeds, or share repurchases is assumed.',
    'The margin path assumes combined cash reinvestment, operating cash conversion and stock-based compensation normalize over five years; it does not project a separate perpetual capital expenditure amount or individual lease commitments. A common-share estimate is withheld when preferred equity or outside ownership claims cannot be reconciled.',
  ]),
  scenarios: Object.freeze({
    bear: scenario({ explicitGrowthRate: 0.04, targetCashFlowMargin: 0.04, discountRate: 0.12, terminalGrowthRate: 0.01 }),
    base: scenario({ explicitGrowthRate: 0.08, targetCashFlowMargin: 0.10, discountRate: 0.10, terminalGrowthRate: 0.02 }),
    bull: scenario({ explicitGrowthRate: 0.12, targetCashFlowMargin: 0.14, discountRate: 0.09, terminalGrowthRate: 0.025 }),
  }),
})

const PROFILES = Object.freeze({ AAPL: AAPL_V1, MSFT: MSFT_CAPITAL_INTENSITY_V1, NVDA: NVDA_HISTORICAL_EARNINGS_V2 })
const OPERATING_RESEARCH_PROFILES = Object.freeze({ GOOGL: ALPHABET_OPERATING_V1 })

export function getValuationAssumptions(symbol) {
  return PROFILES[String(symbol ?? '').trim().toUpperCase()] ?? null
}

export function getOperatingValuationAssumptions(symbol) {
  return OPERATING_RESEARCH_PROFILES[String(symbol ?? '').trim().toUpperCase()] ?? null
}

