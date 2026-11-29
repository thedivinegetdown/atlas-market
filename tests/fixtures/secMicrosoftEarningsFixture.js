import { getSupportedFundamentalIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'
import { buildFundamentalEvidencePacket } from '../../lib/research/fundamentalEvidencePacket.js'

export const MICROSOFT_RETRIEVED_AT = '2026-08-15T12:00:00Z'
const accession = '0001193125-26-323660'
const source = 'https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm'

// Reported diluted GAAP EPS from the two comparative columns. All unrelated
// financial facts are intentionally absent to exercise the research boundary.
export function microsoftEarningsPacket({ cik = 789019, ticker = 'MSFT', entityName = 'Microsoft Corporation' } = {}) {
  const annual = { form: '10-K', accn: accession, filed: '2026-07-29', fy: 2026, fp: 'FY' }
  const acquisition = {
    submissions: { ok: true, retrievedAt: MICROSOFT_RETRIEVED_AT, sourceUrl: 'https://data.sec.gov/submissions/CIK0000789019.json',
      data: { cik: '0000789019', name: 'MICROSOFT CORP', tickers: [ticker], filings: { recent: {
        form: ['10-K'], accessionNumber: [accession], filingDate: [annual.filed], reportDate: ['2026-06-30'], primaryDocument: [source.split('/').at(-1)],
      } } } },
    companyFacts: { ok: true, retrievedAt: MICROSOFT_RETRIEVED_AT, sourceUrl: 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000789019.json',
      data: { cik, entityName, facts: { 'us-gaap': { EarningsPerShareDiluted: { units: { 'USD/shares': [
        { ...annual, start: '2025-07-01', end: '2026-06-30', val: 17.95 },
        { ...annual, start: '2024-07-01', end: '2025-06-30', val: 13.64 },
      ] } } } } } },
  }
  return buildFundamentalEvidencePacket({ symbol: 'MSFT', identity: getSupportedFundamentalIdentity('MSFT'), acquisition, generatedAt: MICROSOFT_RETRIEVED_AT })
}
