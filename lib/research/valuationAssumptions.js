import { COSTCO_OPERATING_STATEMENTS, KLA_OPERATING_STATEMENTS } from './reviewedOperatingStatements.js'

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

function freezeProfile(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeProfile)
    Object.freeze(value)
  }
  return value
}

const AMAT_CYCLICAL_V1 = freezeProfile({
  "version": "amat-cyclical-common-equity-v1",
  "symbol": "AMAT",
  "cik": "0000006951",
  "mic": "XNAS",
  "sic": "3674",
  "modelClass": "CYCLICAL_SEMICONDUCTOR_COMMON_EQUITY_CASH_FLOW",
  "method": "CYCLICAL_EQUITY_CASH_FLOW_DCF",
  "researchOnly": true,
  "cashExpenditureBasis": "PPE_CASH_PURCHASES",
  "status": "ANALYST_ASSUMPTIONS_NOT_MARKET_FACTS",
  "reviewRequired": true,
  "horizonYears": 5,
  "disclosureReview": {
    "annual": {
      "accessionNumber": "0001628280-26-078645",
      "reportDate": "2026-10-25",
      "filed": "2026-12-11",
      "sourceUrl": "https://www.sec.gov/Archives/edgar/data/6951/000162828026078645/amat-20261025.htm",
      "documentSha256": "9ea6e8d9e9b34806851cfe427431cbd47fd7323a25c76fa638514e0dea472de9",
      "retrievedAt": "2026-12-22T02:54:59.622Z"
    },
    "current": {
      "accessionNumber": "0001628280-26-078645",
      "reportDate": "2026-10-25",
      "filed": "2026-12-11",
      "sourceUrl": "https://www.sec.gov/Archives/edgar/data/6951/000162828026078645/amat-20261025.htm",
      "documentSha256": "9ea6e8d9e9b34806851cfe427431cbd47fd7323a25c76fa638514e0dea472de9",
      "retrievedAt": "2026-12-22T02:54:59.622Z"
    },
    "capitalClaims": "COMMON_EQUITY_RECONCILED",
    "financeLeases": "CURRENT_FINANCE_LEASE_CLAIMS_REVIEWED_HISTORICAL_PRINCIPAL_RECONCILED",
    "commitments": "OPERATING_AND_REINVESTMENT_COMMITMENTS_REVIEWED",
    "debt": "STEADY_DEBT_AND_INTEREST_CONTEXT_REVIEWED",
    "cashAdjustmentPolicy": "REVIEWED_CASH_FLOW_ADJUSTMENTS",
    "cashAdjustments": [
      {
        "start": "2025-10-27",
        "end": "2026-10-25",
        "accessionNumber": "0001628280-26-078645",
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/6951/000162828026078645/amat-20261025.htm",
        "value": 0,
        "reason": "Annual cash-flow statement shows no finance-lease principal payment for FY2026."
      },
      {
        "start": "2024-10-28",
        "end": "2025-10-26",
        "accessionNumber": "0001628280-26-078645",
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/6951/000162828026078645/amat-20261025.htm",
        "value": 0,
        "reason": "Annual cash-flow statement shows no finance-lease principal payment for FY2025."
      },
      {
        "start": "2023-10-30",
        "end": "2024-10-27",
        "accessionNumber": "0001628280-26-078645",
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/6951/000162828026078645/amat-20261025.htm",
        "value": 102000000,
        "reason": "FY2024 financing cash outflow for finance-lease principal is deducted once to reconcile historical cash available to equity."
      }
    ],
    "findings": [
      {
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/6951/000162828026078645/amat-20261025.htm",
        "section": "Debt and leases",
        "summary": "Reported short-term and long-term borrowings total $7.732 billion. Operating lease liabilities are $775 million. Historical finance-lease principal is reconciled separately."
      },
      {
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/6951/000162828026078645/amat-20261025.htm",
        "section": "Commitments and contingencies",
        "summary": "Purchase obligations are $18.7 billion, including $8.6 billion within twelve months. Supplier and investment commitments remain operating and reinvestment exposure; they are not treated as additional conventional borrowing."
      },
      {
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/6951/000162828026078645/amat-20261025.htm",
        "section": "Risk Factors and Management Discussion",
        "summary": "Semiconductor equipment demand is cyclical and exposed to customer capital expenditure, geographic restrictions and technology transitions. The model does not presume peak margin persistence."
      }
    ]
  },
  "limitations": [
    "A common-equity cash-flow approximation, with interest and operating lease cash payments already in operating cash flow. Debt and cash are context; no excess-cash addition, debt subtraction, incremental borrowing, or free buybacks are assumed. Debt refinancing and liquidity remain risks.",
    "Three aligned annual periods and, when available, comparative interim periods anchor the cash-flow assumptions. The starting operating cash margin is capped at its historical median; reinvestment and compensation margins are floored at their historical medians.",
    "Cash capital spending and economic share compensation are deducted once. Shares remain constant at the larger of the current cover and diluted reported share counts; no separate future dilution charge is applied.",
    "Revenue growth, target operating cash conversion, reinvestment, compensation, equity discount and terminal growth are analyst scenarios. Capital intensity can persist longer than modeled. No forecast benefit from unverified incentives, buybacks, or asset sales is included.",
    "New or amended source filings require another capital-structure and cash-flow review. These estimates are portfolio-independent and do not qualify an investment recommendation."
  ],
  "scenarios": {
    "bear": {
      "explicitGrowthRate": 0,
      "operatingCashMargin": 0.23,
      "capitalExpenditureMargin": 0.09,
      "compensationMargin": 0.025,
      "discountRate": 0.12,
      "terminalGrowthRate": 0.01
    },
    "base": {
      "explicitGrowthRate": 0.04,
      "operatingCashMargin": 0.27,
      "capitalExpenditureMargin": 0.08,
      "compensationMargin": 0.025,
      "discountRate": 0.1,
      "terminalGrowthRate": 0.02
    },
    "bull": {
      "explicitGrowthRate": 0.07,
      "operatingCashMargin": 0.3,
      "capitalExpenditureMargin": 0.06,
      "compensationMargin": 0.024,
      "discountRate": 0.09,
      "terminalGrowthRate": 0.025
    }
  }
})

const TXN_CYCLICAL_V1 = freezeProfile({
  "version": "txn-cyclical-common-equity-v1",
  "symbol": "TXN",
  "cik": "0000097476",
  "mic": "XNAS",
  "sic": "3674",
  "modelClass": "CYCLICAL_SEMICONDUCTOR_COMMON_EQUITY_CASH_FLOW",
  "method": "CYCLICAL_EQUITY_CASH_FLOW_DCF",
  "researchOnly": true,
  "cashExpenditureBasis": "PPE_CASH_PURCHASES",
  "status": "ANALYST_ASSUMPTIONS_NOT_MARKET_FACTS",
  "reviewRequired": true,
  "horizonYears": 5,
  "disclosureReview": {
    "annual": {
      "accessionNumber": "0000097476-26-000059",
      "reportDate": "2025-12-31",
      "filed": "2026-02-06",
      "sourceUrl": "https://www.sec.gov/Archives/edgar/data/97476/000009747626000059/txn-20251231.htm",
      "documentSha256": "f582a5bf2cc0e7a4b3b4bfbc0ee17c20fee6f22189cb85876d8bb98b150bde66",
      "retrievedAt": "2026-12-22T02:47:52.812Z"
    },
    "current": {
      "accessionNumber": "0000097476-26-000169",
      "reportDate": "2026-09-30",
      "filed": "2026-10-23",
      "sourceUrl": "https://www.sec.gov/Archives/edgar/data/97476/000009747626000169/txn-20260930.htm",
      "documentSha256": "4464a00a0ae222c26a5176feb3652028af67eb7b5cd931387011f65824831464",
      "retrievedAt": "2026-12-22T02:48:23.460Z"
    },
    "capitalClaims": "COMMON_EQUITY_RECONCILED",
    "financeLeases": "CURRENT_FINANCE_LEASE_CLAIMS_REVIEWED_HISTORICAL_PRINCIPAL_RECONCILED",
    "commitments": "OPERATING_AND_REINVESTMENT_COMMITMENTS_REVIEWED",
    "debt": "STEADY_DEBT_AND_INTEREST_CONTEXT_REVIEWED",
    "cashAdjustmentPolicy": "REVIEWED_CASH_FLOW_ADJUSTMENTS",
    "cashAdjustments": [
      {
        "start": "2025-01-01",
        "end": "2025-12-31",
        "accessionNumber": "0000097476-26-000059",
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/97476/000009747626000059/txn-20251231.htm",
        "value": 335000000,
        "reason": "Reported CHIPS investment tax credit cash benefit removed from operating cash flow."
      },
      {
        "start": "2024-01-01",
        "end": "2024-12-31",
        "accessionNumber": "0000097476-26-000059",
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/97476/000009747626000059/txn-20251231.htm",
        "value": 588000000,
        "reason": "Reported CHIPS investment tax credit cash benefit removed from operating cash flow."
      },
      {
        "start": "2023-01-01",
        "end": "2023-12-31",
        "accessionNumber": "0000097476-26-000059",
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/97476/000009747626000059/txn-20251231.htm",
        "value": 0,
        "reason": "Annual supplemental cash-flow disclosure reports no investment tax credit cash benefit in 2023."
      },
      {
        "start": "2026-01-01",
        "end": "2026-09-30",
        "accessionNumber": "0000097476-26-000169",
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/97476/000009747626000169/txn-20260930.htm",
        "value": 380000000,
        "reason": "Reported current nine-month investment tax credit cash benefit removed."
      },
      {
        "start": "2025-01-01",
        "end": "2025-09-30",
        "accessionNumber": "0000097476-26-000169",
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/97476/000009747626000169/txn-20260930.htm",
        "value": 246000000,
        "reason": "Reported comparative nine-month investment tax credit cash benefit removed."
      }
    ],
    "findings": [
      {
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/97476/000009747626000169/txn-20260930.htm",
        "section": "Management Discussion and Analysis",
        "summary": "The fabrication investment program has recently reduced cash capital spending, but long-term reinvestment depends on manufacturing demand and capacity utilization. Tax credit cash receipts are removed from normalized cash conversion."
      },
      {
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/97476/000009747626000059/txn-20251231.htm",
        "section": "Leases and commitments",
        "summary": "2025 operating lease liability totaled $731 million, with $920 million of undiscounted payments. Purchase commitments were $1.442 billion. Current-period separately quantified lease obligations are unavailable; the operating cash flow model retains operating lease payments."
      },
      {
        "sourceUrl": "https://www.sec.gov/Archives/edgar/data/97476/000009747626000169/txn-20260930.htm",
        "section": "Debt and balance sheet",
        "summary": "Debt totals $13.555 billion, including $650 million of current maturities and reported zero commercial paper. Cash and short-term investments totaled $8.142 billion. Refinancing and manufacturing utilization remain downside risks."
      }
    ]
  },
  "limitations": [
    "A common-equity cash-flow approximation, with interest and operating lease cash payments already in operating cash flow. Debt and cash are context; no excess-cash addition, debt subtraction, incremental borrowing, or free buybacks are assumed. Debt refinancing and liquidity remain risks.",
    "Three aligned annual periods and, when available, comparative interim periods anchor the cash-flow assumptions. The starting operating cash margin is capped at its historical median; reinvestment and compensation margins are floored at their historical medians.",
    "Cash capital spending and economic share compensation are deducted once. Shares remain constant at the larger of the current cover and diluted reported share counts; no separate future dilution charge is applied.",
    "Revenue growth, target operating cash conversion, reinvestment, compensation, equity discount and terminal growth are analyst scenarios. Capital intensity can persist longer than modeled. No forecast benefit from unverified incentives, buybacks, or asset sales is included.",
    "New or amended source filings require another capital-structure and cash-flow review. These estimates are portfolio-independent and do not qualify an investment recommendation."
  ],
  "scenarios": {
    "bear": {
      "explicitGrowthRate": 0,
      "operatingCashMargin": 0.34,
      "capitalExpenditureMargin": 0.28,
      "compensationMargin": 0.028,
      "discountRate": 0.12,
      "terminalGrowthRate": 0.01
    },
    "base": {
      "explicitGrowthRate": 0.04,
      "operatingCashMargin": 0.4,
      "capitalExpenditureMargin": 0.18,
      "compensationMargin": 0.025,
      "discountRate": 0.1,
      "terminalGrowthRate": 0.02
    },
    "bull": {
      "explicitGrowthRate": 0.07,
      "operatingCashMargin": 0.44,
      "capitalExpenditureMargin": 0.14,
      "compensationMargin": 0.025,
      "discountRate": 0.09,
      "terminalGrowthRate": 0.025
    }
  }
})

const KLAC_NORMALIZED_V1 = freezeProfile({
  version: 'klac-normalized-common-earnings-v1', symbol: 'KLAC', cik: '0000319201', mic: 'XNAS', sic: '3827',
  method: 'REVIEWED_NORMALIZED_COMMON_EARNINGS', modelClass: 'SEMICONDUCTOR_PROCESS_CONTROL_NORMALIZED_EARNINGS',
  status: 'ANALYST_ASSUMPTIONS_NOT_MARKET_FACTS', researchOnly: true, reviewRequired: true,
  contextSourceUrl: KLA_OPERATING_STATEMENTS.annual.sourceUrl,
  marketPriceBasisFrom: '2026-06-12T13:30:00Z',
  disclosureReview: {
    ...KLA_OPERATING_STATEMENTS,
    capitalClaims: 'COMMON_ONLY_EQUITY_ROLL_FORWARD_REVIEWED',
    financeLeases: 'IMMATERIAL_PER_FILINGS_ACCRUAL_COST_INCLUDED',
    commitments: 'OPERATING_AND_REINVESTMENT_COMMITMENTS_REVIEWED',
    debt: 'STEADY_DEBT_AND_INTEREST_CONTEXT_REVIEWED',
    findings: [
      { section: 'Debt and leases', sourceUrl: KLA_OPERATING_STATEMENTS.current.sourceUrl,
        summary: 'Senior-note carrying value is $5.723289 billion. The term structure, undrawn revolver and settled swap effects are evaluated separately. Operating lease liabilities are $269.355 million. Finance leases are disclosed as immaterial.' },
      { section: 'Purchase commitments', sourceUrl: KLA_OPERATING_STATEMENTS.current.sourceUrl,
        summary: 'Approximately $8.87 billion of purchase commitments expose cash conversion to inventory, utilization and customer capital expenditure cycles.' },
      { section: 'Statements of operations and equity', sourceUrl: KLA_OPERATING_STATEMENTS.annual.sourceUrl,
        summary: 'The model derives consolidated operating income from pretax profit and the two reported nonoperating lines, retains interest expense, and uses the split-adjusted diluted share basis.' },
    ],
  },
  limitations: [
    'Equity multiples apply after interest and reported effective tax. Separately disclosed other nonoperating income is excluded. The model does not subtract net debt or add cash again.',
    'Three reported annual periods and the trailing period anchor the earnings base. Operating cash flow less cash capex and economic stock compensation caps the earnings anchor. The cash cross-check is not cash available to distribute.',
    'The multiples and earnings shocks represent different capital-spending cycles, retention of process-control demand and downside exposure to the substantial purchase obligations. They are analyst assumptions rather than observed trading multiples.',
    'Operating lease costs, and accrual costs of disclosed immaterial finance leases, remain in earnings. The model is not a forecast of lease principal or an assumption of zero finance lease balances.',
  ],
  scenarios: {
    bear: { earningsFactor: 0.75, earningsMultiple: 15 },
    base: { earningsFactor: 1, earningsMultiple: 20 },
    bull: { earningsFactor: 1.15, earningsMultiple: 25 },
  },
})

const COST_NORMALIZED_V1 = freezeProfile({
  version: 'cost-lease-aware-common-earnings-v1', symbol: 'COST', cik: '0000909832', mic: 'XNAS', sic: '5331',
  method: 'REVIEWED_NORMALIZED_COMMON_EARNINGS', modelClass: 'MEMBERSHIP_RETAIL_LEASE_AWARE_EARNINGS',
  status: 'ANALYST_ASSUMPTIONS_NOT_MARKET_FACTS', researchOnly: true, reviewRequired: true,
  contextSourceUrl: COSTCO_OPERATING_STATEMENTS.annual.sourceUrl,
  marketPriceBasisFrom: '2026-12-05T00:00:00Z',
  disclosureReview: {
    ...COSTCO_OPERATING_STATEMENTS,
    capitalClaims: 'COMMON_ONLY_EQUITY_ROLL_FORWARD_REVIEWED',
    financeLeases: 'PRINCIPAL_AND_LEASE_ASSETS_RECONCILED',
    commitments: 'OPERATING_AND_REINVESTMENT_COMMITMENTS_REVIEWED',
    debt: 'STEADY_DEBT_AND_INTEREST_CONTEXT_REVIEWED',
    settledDistribution: { payable: 13314e6, perShare: 30, recordDate: '2026-11-24', paid: '2026-12-04', nonrecurringTaxBenefit: 153e6 },
    interimRefund: { operatingBenefit: 289e6, cashReceipt: 305e6 },
    findings: [
      { section: 'Financing and balance sheet', sourceUrl: COSTCO_OPERATING_STATEMENTS.current.sourceUrl,
        summary: 'Borrowings consist of $2.249 billion in current maturities and $3.912 billion in long-term debt, apart from leases. No short-term bank credit borrowings were reported at the quarter end.' },
      { section: 'Leases', sourceUrl: COSTCO_OPERATING_STATEMENTS.annual.sourceUrl,
        summary: 'At the annual date, $1.413 billion in finance lease liabilities and the operating lease schedule are disclosed separately. Historical finance lease principal and new lease assets affect the cash cross-check, while interest and amortization remain in earnings.' },
      { section: 'Membership and commodities', sourceUrl: COSTCO_OPERATING_STATEMENTS.annual.sourceUrl,
        summary: 'The total-revenue basis includes membership fees. Renewal rates, store investment, merchandise margins and working-capital timing are material to earnings and cash durability.' },
      { section: 'Special distribution and tariff refunds', sourceUrl: COSTCO_OPERATING_STATEMENTS.current.sourceUrl,
        summary: 'The $30 special dividend was paid on December 4. The estimate excludes the paid distribution and its $153 million discrete tax benefit. The model removes the $289 million merchandise benefit and deducts the $305 million tariff refund from the trailing cash cross-check.' },
    ],
  },
  limitations: [
    'The equity earnings model keeps interest and tax, removes reported interest income and other net income, and does not assume additional cash or debt adjustments.',
    'The scenarios value continuing common equity after the documented special dividend; the distribution is excluded from the going-concern model. No quarter-end cash balance is carried forward across the payment or treated as excess cash.',
    'Three annual periods and comparative interim evidence constrain the anchor. The cash ceiling deducts cash capex, stock compensation and the larger of finance lease principal or new finance lease assets, avoiding two charges for the same financing cycle.',
    'The multiples allow for recurring membership economics, while the downside stresses renewal rates, merchandise margins and store investment. They are analyst assumptions independent of the market price.',
    'Latest lease balances may differ from the annual disclosures. The model uses separately reported interim financing cash flows and new lease assets and does not infer a current balance from those flows.',
  ],
  scenarios: {
    bear: { earningsFactor: 0.85, earningsMultiple: 18 },
    base: { earningsFactor: 1, earningsMultiple: 24 },
    bull: { earningsFactor: 1.15, earningsMultiple: 30 },
  },
})

const PROFILES = Object.freeze({ AAPL: AAPL_V1, MSFT: MSFT_CAPITAL_INTENSITY_V1, NVDA: NVDA_HISTORICAL_EARNINGS_V2 })
const OPERATING_RESEARCH_PROFILES = Object.freeze({ GOOGL: ALPHABET_OPERATING_V1, AMAT: AMAT_CYCLICAL_V1, TXN: TXN_CYCLICAL_V1,
  KLAC: KLAC_NORMALIZED_V1, COST: COST_NORMALIZED_V1 })

export function getValuationAssumptions(symbol) {
  return PROFILES[String(symbol ?? '').trim().toUpperCase()] ?? null
}

export function getOperatingValuationAssumptions(symbol) {
  return OPERATING_RESEARCH_PROFILES[String(symbol ?? '').trim().toUpperCase()] ?? null
}

