import snapshot from './broadMarketUniverseSnapshot.json' with { type: 'json' }
import { getFundamentalIssuerRecord, getFundamentalResearchIdentity, FUNDAMENTAL_SUPPORT_STATES } from './fundamentalIssuerRegistry.js'
import { getOperatingValuationAssumptions } from './valuationAssumptions.js'

export const BROAD_MARKET_SYMBOLS = Object.freeze(snapshot.rows.map(({ symbol }) => symbol))
export const BROAD_MARKET_SNAPSHOT = Object.freeze({
  asOf: snapshot.asOf, sourceUrl: snapshot.sourceUrl, identitySourceUrl: snapshot.identitySourceUrl,
  identityRetrievedAt: snapshot.identityRetrievedAt,
  coverage: '100 largest in the source’s eligible US-listed universe (3,140 companies); exclusions and single-exchange closing prices limit completeness. Includes foreign-domiciled US listings.',
  maxAgeDays: 30,
})

export function broadMarketSnapshotAt(now) {
  const ageDays = Math.floor((Date.parse(now) - Date.parse(BROAD_MARKET_SNAPSHOT.asOf)) / 86_400_000)
  return { ...BROAD_MARKET_SNAPSHOT, status: ageDays >= 0 && ageDays <= BROAD_MARKET_SNAPSHOT.maxAgeDays ? 'DATED' : 'REFRESH_REQUIRED' }
}

export function getBroadMarketIdentity(symbol) {
  const row = snapshot.rows.find((entry) => entry.symbol === symbol)
  if (!row) return null
  const registered = getFundamentalIssuerRecord(symbol)
  const identity = {
    ...registered, symbol, issuer: row.issuer, cik: row.cik, regulator: 'SEC',
    verifiedFilingNames: [...(registered?.verifiedFilingNames ?? []), ...(row.verifiedFilingNames ?? [])],
    tickers: [row.secTicker], exchange: row.exchange, mic: row.exchange === 'Nasdaq' ? 'XNAS' : 'XNYS',
    filingProfile: 'US_DOMESTIC', filingForms: { annual: ['10-K', '10-K/A'], interim: ['10-Q', '10-Q/A'] },
    supportState: registered?.supportState ?? FUNDAMENTAL_SUPPORT_STATES.RESEARCH_ONLY,
    identityEvidence: { authority: 'SEC', sourceUrl: snapshot.identitySourceUrl, verifiedAt: snapshot.identityRetrievedAt },
    sourceRank: row.rank,
    screeningBlocked: symbol === 'SPCX' || Boolean(registered && (registered.cik !== row.cik || registered.exchange !== row.exchange
      || registered.supportState !== FUNDAMENTAL_SUPPORT_STATES.SUPPORTED)),
  }
  return identity
}

// Only conventional operating-company comparisons are supported in V1. SIC is
// obtained from the identity-bound SEC submissions response, never caller input.
export function broadMarketProfile(sic) {
  if (!/^\d{4}$/.test(String(sic ?? ''))) return 'UNCLASSIFIED'
  const code = Number(sic)
  if (code === 6798 || (code >= 6500 && code < 6600)) return 'REAL_ESTATE'
  if (code >= 6000 && code < 6800) return 'SPECIALIZED_FINANCIAL'
  if (code >= 4900 && code < 5000) return 'REGULATED_UTILITY'
  if ((code >= 1000 && code < 1500) || (code >= 4000 && code < 4900)) return 'CAPITAL_INTENSIVE'
  if (code >= 100 && code < 9000) return 'OPERATING_COMPANY'
  return 'UNCLASSIFIED'
}

// Broader AI review is limited to issuer-bound operating research profiles.
// The evidence service verifies the actual SEC industry and listing before use.
export function getInvestmentAdvisoryIdentity(symbol) {
  const registered = getFundamentalResearchIdentity(symbol)
  if (registered) return registered
  const identity = getBroadMarketIdentity(symbol)
  return identity && !identity.screeningBlocked && getOperatingValuationAssumptions(symbol) ? identity : null
}
