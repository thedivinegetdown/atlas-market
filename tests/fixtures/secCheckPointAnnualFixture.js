import { buildFundamentalEvidencePacket } from '../../lib/research/fundamentalEvidencePacket.js'
import { getFundamentalResearchIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'

export const CHECK_POINT_EVALUATED_AT = '2026-11-30T17:00:00.000Z'
const cik = '0001015922'
const issuer = 'CHECK POINT SOFTWARE TECHNOLOGIES LTD'
const annual = { form: '20-F', accn: '0001178913-26-001932', filed: '2026-03-31', fy: 2025, fp: 'FY',
  start: '2025-01-01', end: '2025-12-31', primaryDocument: 'zk2634942.htm' }
const prior = { ...annual, start: '2024-01-01', end: '2024-12-31' }
const interim = { form: '6-K', accn: '0001178913-26-004953', filed: '2026-11-02', end: '2026-11-02', primaryDocument: 'zk2636310.htm' }

export function checkPointAcquisitionFixture() {
  const filings = [annual, interim]
  const annualValues = (latest, previous, unit = 'USD') => ({ units: { [unit]: [{ ...annual, val: latest }, { ...prior, val: previous }] } })
  // Figures come from the comparative income and cash flow statements in the FY2025 20-F.
  return {
    submissions: { ok: true, retrievedAt: CHECK_POINT_EVALUATED_AT, sourceUrl: `https://data.sec.gov/submissions/CIK${cik}.json`, data: {
      cik, name: issuer, tickers: ['CHKP'], filings: { recent: {
        form: filings.map((filing) => filing.form), accessionNumber: filings.map((filing) => filing.accn),
        filingDate: filings.map((filing) => filing.filed), reportDate: filings.map((filing) => filing.end),
        primaryDocument: filings.map((filing) => filing.primaryDocument),
      } },
    } },
    companyFacts: { ok: true, retrievedAt: CHECK_POINT_EVALUATED_AT, sourceUrl: `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, data: {
      cik: Number(cik), entityName: 'Check Point Software Technologies Ltd.', facts: { 'us-gaap': {
        RevenueFromContractWithCustomerExcludingAssessedTax: annualValues(2_725_400_000, 2_565_000_000),
        OperatingIncomeLoss: annualValues(831_100_000, 876_000_000),
        NetIncomeLoss: annualValues(1_056_900_000, 845_700_000),
        EarningsPerShareDiluted: annualValues(9.62, 7.46, 'USD/shares'),
        WeightedAverageNumberOfDilutedSharesOutstanding: annualValues(109_913_789, 113_406_896, 'shares'),
        NetCashProvidedByUsedInOperatingActivities: annualValues(1_199_400_000, 1_052_400_000),
        PaymentsToAcquirePropertyPlantAndEquipment: annualValues(26_600_000, 24_200_000),
      } },
    } },
  }
}

export function checkPointAnnualPacket(acquisition = checkPointAcquisitionFixture(), generatedAt = CHECK_POINT_EVALUATED_AT) {
  return buildFundamentalEvidencePacket({ symbol: 'CHKP', identity: getFundamentalResearchIdentity('CHKP'), acquisition, generatedAt })
}
