import { buildFundamentalEvidencePacket } from '../../lib/research/fundamentalEvidencePacket.js'
import { getFundamentalResearchIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'

export const SEA_EVALUATED_AT = '2026-11-29T17:00:00.000Z'
const cik = '0001703399'
const annual = { form: '20-F', accn: '0001140361-26-015366', filed: '2026-04-17', fy: 2025, fp: 'FY',
  start: '2025-01-01', end: '2025-12-31', primaryDocument: 'ef20067274_20f.htm' }
const prior = { ...annual, start: '2024-01-01', end: '2024-12-31' }
const interim = { form: '6-K', accn: '0001703399-26-000001', filed: '2026-03-03', fy: 2025, fp: 'FY',
  start: '2025-01-01', end: '2025-12-31', primaryDocument: 'se-interim-fixture.htm' }

export function seaAcquisitionFixture() {
  const filings = [annual, interim]
  const annualValues = (currentValue, priorValue, unit = 'USD') => ({ units: { [unit]: [
    { ...annual, val: currentValue }, { ...prior, val: priorValue }, { ...interim, val: 1 },
  ] } })
  // The annual filing identity and report dates use the SEC records. The interim
  // metadata and numerical observations are synthetic.
  return {
    submissions: { ok: true, retrievedAt: SEA_EVALUATED_AT, sourceUrl: `https://data.sec.gov/submissions/CIK${cik}.json`, data: {
      cik, name: 'Sea Ltd', tickers: ['SE'], filings: { recent: {
        form: filings.map(({ form }) => form), accessionNumber: filings.map(({ accn }) => accn),
        filingDate: filings.map(({ filed }) => filed), reportDate: filings.map(({ end }) => end),
        primaryDocument: filings.map(({ primaryDocument }) => primaryDocument),
      } },
    } },
    companyFacts: { ok: true, retrievedAt: SEA_EVALUATED_AT, sourceUrl: `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, data: {
      cik: Number(cik), entityName: 'Sea Limited', facts: {
        'us-gaap': {
          RevenueFromContractWithCustomerExcludingAssessedTax: annualValues(22_500_000_000, 17_000_000_000),
          OperatingIncomeLoss: annualValues(1_900_000_000, 500_000_000),
          NetIncomeLoss: annualValues(1_500_000_000, 430_000_000),
          EarningsPerShareDiluted: annualValues(2.31, 0.66, 'USD/shares'),
          WeightedAverageNumberOfDilutedSharesOutstanding: annualValues(640_000_000, 630_000_000, 'shares'),
          NetCashProvidedByUsedInOperatingActivities: annualValues(3_000_000_000, 2_000_000_000),
          PaymentsToAcquirePropertyPlantAndEquipment: annualValues(600_000_000, 500_000_000),
          CashAndCashEquivalentsAtCarryingValue: { units: { USD: [{ ...annual, start: undefined, val: 4_000_000_000 }] } },
        },
        dei: { EntityCommonStockSharesOutstanding: { units: { shares: [{ ...annual, start: undefined, val: 550_000_000 }] } } },
      },
    } },
  }
}

export function seaAnnualPacket(acquisition = seaAcquisitionFixture(), generatedAt = SEA_EVALUATED_AT) {
  return buildFundamentalEvidencePacket({ symbol: 'SE', identity: getFundamentalResearchIdentity('SE'), acquisition, generatedAt })
}
