import { getSupportedFundamentalIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'
import { buildFundamentalEvidencePacket } from '../../lib/research/fundamentalEvidencePacket.js'

export const MICROSOFT_RETRIEVED_AT = '2026-08-15T12:00:00Z'
const accession = '0001193125-26-323660'
const source = 'https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm'

export function microsoftAcquisitionFixture({ cik = 789019, ticker = 'MSFT', entityName = 'Microsoft Corporation',
  includeLeaseFacts = false, complete = false } = {}) {
  const annual = { form: '10-K', accn: accession, filed: '2026-07-29', fy: 2026, fp: 'FY' }
  const current = { ...annual, start: '2025-07-01', end: '2026-06-30' }
  const prior = { ...annual, start: '2024-07-01', end: '2025-06-30' }
  const quarter = { form: '10-Q', accn: '0001193125-26-191507', filed: '2026-04-29', fy: 2026, fp: 'Q3', start: '2026-01-01', end: '2026-03-31' }
  const cumulative = { ...quarter, start: '2025-07-01' }
  const instant = { ...annual, end: current.end }
  const fact = (unit, entries) => ({ units: { [unit]: entries } })
  const duration = (unit, currentValue, priorValue, interimValue = 10_000_000) => fact(unit, [
    { ...current, val: currentValue }, { ...prior, val: priorValue },
    ...(complete ? [{ ...quarter, val: interimValue }, { ...cumulative, val: interimValue * 3 }] : []),
  ])
  const gaap = { EarningsPerShareDiluted: duration('USD/shares', 17.95, 13.64, 4.2) }
  if (includeLeaseFacts || complete) {
    // Cash and lease inputs use the FY2026 10-K and its comparative column.
    // Share counts and any additional coverage observations are test-only.
    Object.assign(gaap, {
      NetCashProvidedByUsedInOperatingActivities: duration('USD', 182_935_000_000, 136_162_000_000),
      PaymentsToAcquirePropertyPlantAndEquipment: duration('USD', 115_948_000_000, 64_551_000_000, 4_000_000),
      WeightedAverageNumberOfDilutedSharesOutstanding: duration('shares', 7_500_000_000, 7_600_000_000, 7_500_000_000 / 3),
      FinanceLeasePrincipalPayments: fact('USD', [{ ...current, val: 3_101_000_000 }, { ...prior, val: 2_283_000_000 }]),
      RightOfUseAssetObtainedInExchangeForFinanceLeaseLiability: fact('USD', [{ ...current, val: 24_608_000_000 }, { ...prior, val: 20_511_000_000 }]),
    })
  }
  if (complete) {
    Object.assign(gaap, {
      RevenueFromContractWithCustomerExcludingAssessedTax: duration('USD', 310_000_000_000, 280_000_000_000),
      OperatingIncomeLoss: duration('USD', 130_000_000_000, 117_000_000_000),
      NetIncomeLoss: duration('USD', 133_749_000_000, 101_832_000_000),
      PaymentsForRepurchaseOfCommonStock: duration('USD', 22_271_000_000, 18_420_000_000),
      ...Object.fromEntries(Object.entries({ CashAndCashEquivalentsAtCarryingValue: 20_935_000_000, Assets: 680_000_000_000,
        Liabilities: 320_000_000_000, StockholdersEquity: 360_000_000_000, LongTermDebtCurrent: 3_000_000_000,
        LongTermDebtNoncurrent: 40_000_000_000, CommercialPaper: 1_000_000_000 }).map(([concept, val]) => [concept, fact('USD', [{ ...instant, val }])])),
    })
  }
  const filings = [{ ...annual, end: current.end, primaryDocument: source.split('/').at(-1) },
    ...(complete ? [{ ...quarter, primaryDocument: 'msft-20260331.htm' }] : [])]
  return {
    submissions: { ok: true, retrievedAt: MICROSOFT_RETRIEVED_AT, sourceUrl: 'https://data.sec.gov/submissions/CIK0000789019.json',
      data: { cik: '0000789019', name: 'MICROSOFT CORP', tickers: [ticker], filings: { recent: {
        form: filings.map((filing) => filing.form), accessionNumber: filings.map((filing) => filing.accn), filingDate: filings.map((filing) => filing.filed),
        reportDate: filings.map((filing) => filing.end), primaryDocument: filings.map((filing) => filing.primaryDocument),
      } } } },
    companyFacts: { ok: true, retrievedAt: MICROSOFT_RETRIEVED_AT, sourceUrl: 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000789019.json',
      data: { cik, entityName, facts: { 'us-gaap': gaap, ...(complete ? { dei: {
        EntityCommonStockSharesOutstanding: fact('shares', [{ ...instant, val: 7_400_000_000 }]),
      } } : {}) } } },
  }
}

export function microsoftEarningsPacket(options) {
  const acquisition = microsoftAcquisitionFixture(options)
  return buildFundamentalEvidencePacket({ symbol: 'MSFT', identity: getSupportedFundamentalIdentity('MSFT'), acquisition, generatedAt: MICROSOFT_RETRIEVED_AT })
}
