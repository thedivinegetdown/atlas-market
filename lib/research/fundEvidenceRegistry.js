const REVIEWED_ON = '2026-11-29'
const ETF_REFERENCE_VERSION = 'issuer-fund-evidence-v1'
const VTI_PROFILE = 'https://investor.vanguard.com/investment-products/etfs/profile/vti'
const QQQ_PROFILE = 'https://www.invesco.com/us/en/financial-products/etfs/invesco-qqq-trust-series-1.html'

export const VTI_IDENTITY = Object.freeze({
  symbol: 'VTI', issuer: 'Vanguard Morningstar Total Stock Market ETF', secCik: '0000036405', cusip: '922908769',
  mic: 'ARCX', currency: 'USD', fundSource: VTI_PROFILE,
  filingSource: 'https://www.sec.gov/Archives/edgar/data/36405/000110465926102230/R2.htm',
})

export function supportsLongTermFundAllocation(symbol) {
  return symbol === VTI_IDENTITY.symbol
}

const QQQ_IDENTITY = Object.freeze({
  symbol: 'QQQ', issuer: 'Invesco QQQ Trust, Series 1', secCik: '0001067839', cusip: '46090E103', mic: 'XNAS', currency: 'USD',
  fundSource: QQQ_PROFILE, filingSource: 'https://www.sec.gov/Archives/edgar/data/1067839/000110465926052905/0001104659-26-052905-index.htm',
})

function snapshot(asOfDate, sourceUrl, rows, reportedTopTenPercent = null) {
  const holdings = rows.map(([symbol, name, weightPercent]) => Object.freeze({ symbol, name, weightPercent }))
  return Object.freeze({ asOfDate, sourceUrl, coverage: 'DISCLOSED_TOP_HOLDINGS', reportedTopTenPercent, holdings: Object.freeze(holdings) })
}

const VTI_HOLDINGS_REVIEWED_AT = '2026-12-04T21:50:31.000Z'
const VTI_FILED_NET_ASSETS_THOUSANDS_USD = 2_322_815_790
const VTI_FILED_HOLDINGS = snapshot('2026-09-30', 'https://www.sec.gov/Archives/edgar/data/36405/000003640526000663/vg_morntotalstockmkt.htm', [
  ['NVDA', 'NVIDIA', 165_973_749], ['AAPL', 'Apple', 154_273_542], ['MSFT', 'Microsoft', 120_892_273], ['AMZN', 'Amazon', 76_775_041],
].map(([symbol, name, marketValueThousandsUsd]) => [symbol, name,
  Number((100 * marketValueThousandsUsd / VTI_FILED_NET_ASSETS_THOUSANDS_USD).toFixed(2))]))

const FUND_PROFILES = Object.freeze({
  VTI: Object.freeze({ identity: VTI_IDENTITY, exchange: 'NYSE Arca', secSeries: 'S000002848', secClass: 'C000007808',
    expensePercent: 0.03, feeSourceUrl: 'https://investor.vanguard.com/investment-products/list/etfs?filters=open&riskfilter=4',
    indexName: 'Morningstar US Total Market Index', characteristics: 'Broad exposure across the investable US equity market, including companies across market-cap tiers.',
    indexSourceUrl: 'https://www.sec.gov/Archives/edgar/data/36405/000003640526000386/f45788d1.htm',
    holdings: snapshot('2026-08-31', 'https://advisors.vanguard.com/investments/products/vti/vanguard-total-stock-market-etf', [
      ['NVDA', 'NVIDIA', 6.87], ['AAPL', 'Apple', 6.30], ['MSFT', 'Microsoft', 5.10], ['AMZN', 'Amazon', 3.40],
    ]),
  }),
  QQQ: Object.freeze({ identity: QQQ_IDENTITY, exchange: 'Nasdaq Global Market', secSeries: 'S000101292', secClass: 'C000271435',
    expensePercent: 0.18, feeSourceUrl: QQQ_PROFILE, indexName: 'Nasdaq-100 Index',
    characteristics: 'Tracks large Nasdaq-listed nonfinancial companies. The index is rebalanced quarterly and reconstituted annually.',
    indexSourceUrl: 'https://indexes.nasdaq.com/index/overview/NDX',
    holdings: snapshot('2026-11-03', 'https://www.invesco.com/qqq-etf/en/about.html', [
      ['AAPL', 'Apple', 8.13], ['NVDA', 'NVIDIA', 8.02], ['MSFT', 'Microsoft', 6.20], ['AMZN', 'Amazon', 4.36],
      ['MU', 'Micron Technology', 4.28], ['TSLA', 'Tesla', 3.49], ['AMD', 'Advanced Micro Devices', 3.47],
      ['META', 'Meta Platforms', 2.97], ['WMT', 'Walmart', 2.82], ['GOOGL', 'Alphabet Class A', 2.70],
    ], 46.45),
  }),
})

export const FUND_RESEARCH_SYMBOLS = Object.freeze(Object.keys(FUND_PROFILES))

export function getFundResearchIdentity(symbol) {
  const normalized = String(symbol ?? '').trim().toUpperCase()
  return Object.hasOwn(FUND_PROFILES, normalized) ? FUND_PROFILES[normalized].identity : null
}

function holdingsAt(fund, now) {
  return fund.identity.symbol === 'VTI' && Date.parse(now) >= Date.parse(VTI_HOLDINGS_REVIEWED_AT)
    ? VTI_FILED_HOLDINGS : fund.holdings
}

function snapshotAge(asOfDate, now, agingAfterDays, staleAfterDays) {
  const asOf = Date.parse(asOfDate)
  const ageDays = (Date.parse(now.slice(0, 10)) - asOf) / 86_400_000
  if (!Number.isFinite(ageDays) || ageDays < 0) return Object.freeze({ status: 'UNAVAILABLE', ageDays: null })
  return Object.freeze({ status: ageDays > staleAfterDays ? 'STALE' : ageDays > agingAfterDays ? 'AGING' : 'RECENT', ageDays,
    recentThrough: new Date(asOf + (agingAfterDays + 1) * 86_400_000 - 1).toISOString(),
    usableThrough: new Date(asOf + (staleAfterDays + 1) * 86_400_000 - 1).toISOString() })
}

export function getFundResearchEvidence(symbol, now = new Date().toISOString()) {
  const normalized = String(symbol ?? '').trim().toUpperCase()
  const fund = Object.hasOwn(FUND_PROFILES, normalized) ? FUND_PROFILES[normalized] : null
  if (!fund) return null
  const other = FUND_PROFILES[fund.identity.symbol === 'VTI' ? 'QQQ' : 'VTI']
  const holdings = holdingsAt(fund, now)
  const otherHoldings = holdingsAt(other, now)
  const otherHoldingsBySymbol = new Map(otherHoldings.holdings.map((holding) => [holding.symbol, holding]))
  const sharedHoldings = holdings.holdings.filter(({ symbol }) => otherHoldingsBySymbol.has(symbol)).map(({ symbol, weightPercent }) =>
    Object.freeze({ symbol, weightPercent, otherWeightPercent: otherHoldingsBySymbol.get(symbol).weightPercent }))
  const shownWeight = holdings.holdings.reduce((sum, holding) => sum + holding.weightPercent, 0)
  return Object.freeze({ version: ETF_REFERENCE_VERSION, evidenceClass: 'FUND_RESEARCH_EVIDENCE', reviewedOn: REVIEWED_ON, ...fund, holdings,
    feeFreshness: snapshotAge(REVIEWED_ON, now, 120, 180), holdingsFreshness: snapshotAge(holdings.asOfDate, now, 45, 120),
    shownWeightPercent: Math.round(shownWeight * 100) / 100,
    overlap: Object.freeze({ otherSymbol: other.identity.symbol, otherAsOfDate: otherHoldings.asOfDate, otherSourceUrl: otherHoldings.sourceUrl,
      sharedDisclosedSymbols: Object.freeze(sharedHoldings.map(({ symbol }) => symbol)),
      sharedHoldings: Object.freeze(sharedHoldings),
      fullOverlapPercent: null, status: 'PARTIAL_DATED_SNAPSHOTS' }),
    boundaries: Object.freeze({ referenceSnapshot: true, companyValuationAllowed: false, recommendationAuthority: false,
      governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }),
  })
}
