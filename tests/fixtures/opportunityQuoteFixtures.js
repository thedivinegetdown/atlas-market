import { broadMarketSnapshotAt, getBroadMarketIdentity } from '../../lib/research/broadMarketUniverse.js'
import { getOperatingValuationAssumptions, getValuationAssumptions } from '../../lib/research/valuationAssumptions.js'

export const QUOTE_TIME = '2026-12-28T15:05:15.000Z'
export const OPPORTUNITY_SYMBOLS = ['AAPL', 'AMAT', 'TXN', 'KLAC', 'COST']
export const FIXTURE_PRICES = [230, 72, 44, 82, 550]

export function retainedScreenFixture() {
  const candidates = OPPORTUNITY_SYMBOLS.map((symbol, index) => {
    const issuer = getBroadMarketIdentity(symbol)
    const reviewed = getOperatingValuationAssumptions(symbol)
    const model = reviewed ?? getValuationAssumptions(symbol)
    const [low, base, high] = [[90, 125, 170], [63, 98.18, 144], [35, 56, 89], [29.66, 52.74, 75.81], [235.26, 369.04, 530.50]][index]
    const sourceUrl = reviewed?.contextSourceUrl ?? 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000100/aapl.htm'
    const expiresAt = '2026-12-28T17:00:00.000Z'
    return { ...issuer, stage: 'RESEARCH_QUALIFIED', freshness: 'FRESH', retrievedAt: '2026-12-28T11:04:00.000Z', expiresAt,
      asOf: '2026-09-30', sourceUrl, reasons: [], suitability: { profile: 'OPERATING_COMPANY', label: 'Operating company' },
      valuationStatus: 'VALUATION_QUALIFIED', valuationSummary: { range: { low, base, high, unit: 'USD/share' }, sourceUrl, periodEnd: '2026-09-30',
        researchOnly: Boolean(reviewed), method: model.method, assumptionProfileVersion: model.version, evidenceExpiresAt: expiresAt } }
  })
  return { top100: { universe: 'top100', generatedAt: '2026-12-28T11:04:15.000Z', snapshot: broadMarketSnapshotAt(QUOTE_TIME), candidates,
    boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } } }
}

export function providerQuoteFixture(at = QUOTE_TIME) {
  return Object.fromEntries(OPPORTUNITY_SYMBOLS.map((symbol, index) => [`${symbol}:NASDAQ`, {
    symbol, exchange: 'NASDAQ', mic_code: index % 2 === 0 ? 'XNAS' : 'XNGS', currency: 'USD', close: String(FIXTURE_PRICES[index]),
    is_market_open: true, last_quote_at: Math.floor(Date.parse(at) / 1000) - 15,
    timestamp: Math.floor(Date.parse(at) / 1000) - 3600,
  }]))
}
