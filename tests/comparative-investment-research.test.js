import { describe, expect, it, vi } from 'vitest'
import { createBroadMarketScreen, RESEARCH_SCREEN_SYMBOLS, screenInvestmentResearch } from '../lib/discovery/investmentResearchScreen.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { BROAD_MARKET_SYMBOLS, broadMarketSnapshotAt } from '../lib/research/broadMarketUniverse.js'
import { buildInvestmentOpportunityBriefing } from '../lib/discovery/investmentOpportunityBriefing.js'
import { readComparativeFinancialEvidence } from '../lib/discovery/longTermCompanyComparison.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { getFundamentalResearchIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { microsoftAcquisitionFixture, MICROSOFT_RETRIEVED_AT } from './fixtures/secMicrosoftEarningsFixture.js'
import { readComparativeFilingDisclosures } from '../lib/research/investmentThesisEngine.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'

import { COMPARISON_FIXTURE_NOW as NOW, acquisitionFixture, annualValues, gaap, sourceWithCompensation } from './fixtures/comparativeResearchFixtures.js'

const TIME = Date.parse(NOW)
const BOUNDARIES = { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }

async function screenFixtures(fixtures) {
  const readIssuer = vi.fn(async identity => fixtures[identity.symbol])
  const fundamentalService = createFundamentalEvidenceService({ secClient: { readIssuer }, clock: () => NOW })
  const screen = createBroadMarketScreen({ fundamentalService, clock: () => NOW })
  const pages = []
  for (const symbol of Object.keys(fixtures)) pages.push(await screen(BROAD_MARKET_SYMBOLS.indexOf(symbol), 1))
  return { readIssuer, screen, candidates: pages.flatMap(page => page.candidates) }
}
function briefing(candidates, extra = {}) {
  const result = buildInvestmentOpportunityBriefing({ now: TIME, results: { top100: { universe: 'top100', snapshot: broadMarketSnapshotAt(NOW),
    candidates, generatedAt: NOW, boundaries: BOUNDARIES } }, ...extra })
  return result
}
const item = (result, symbol) => result.comparison.candidates.find(entry => entry.candidate.symbol === symbol)

describe('comparative investment intelligence', () => {
  it('normalizes accession-linked annual years, cash conversion, reinvestment and share compensation without increasing acquisitions', async () => {
    const apple = sourceWithCompensation('AAPL')
    const google = acquisitionFixture('GOOGL', '7370')
    const msft = acquisitionFixture('MSFT', '7372')
    const nvda = acquisitionFixture('NVDA', '3674')
    delete gaap(msft).CommercialPaper
    delete gaap(nvda).CommercialPaper
    const { candidates, screen, readIssuer } = await screenFixtures({ AAPL: apple, GOOGL: google, MSFT: msft, NVDA: nvda })
    const result = briefing(candidates)
    const a = item(result, 'AAPL')
    expect(a.financial.fiscalYears).toHaveLength(3)
    const latest = a.financial.fiscalYears[0]
    expect(latest.facts.revenue.value).toBe(391000)
    expect(latest.facts.stockBasedCompensation.value).toBe(10000)
    expect(latest.ratios.operatingCashConversion.value).toBeCloseTo(118000 / 93000)
    expect(latest.ratios.cashExpenditureIntensity.value).toBeCloseTo(10000 / 391000 * 100)
    expect(latest.ratios.stockCompensationIntensity.value).toBeCloseTo(10000 / 391000 * 100)
    expect(latest.growth.weightedAverageDilutedShares.value).toBeCloseTo((15300 / 15800 - 1) * 100)
    expect(latest.facts.revenue).toMatchObject({ accessionNumber: latest.accessionNumber, filed: latest.filed, sourceUrl: latest.sourceUrl })
    expect(a.financial.roic).toBeNull()
    expect(a.score).toBe(4)
    expect(a.valuation.range.base).toBeGreaterThan(0)
    expect(a.margin).toBeNull()
    expect(a.classifications).not.toContain('HIGH_QUALITY_COMPOUNDER')
    expect(item(result, 'GOOGL').valuation).toBeNull()
    expect(item(result, 'GOOGL').financial.fiscalYears[0].facts.stockBasedCompensation).toBeNull()
    for (const symbol of ['MSFT', 'NVDA']) {
      const compared = item(result, symbol)
      expect(compared.financial.balance.debt).toBeNull()
      expect(compared.score).toBeNull()
      expect(compared.classifications).toContain('INSUFFICIENT_EVIDENCE')
      expect(compared.valuation).toBeNull()
    }
    expect(result.comparison.rankedGroups).toEqual([])
    expect(result.recommendations).toEqual([])
    const cached = await screen(0, 1)
    expect(cached.providerBudget).toMatchObject({ cacheHits: 1, maxSecRequests: 0, quoteRequests: 0 })
    expect(readIssuer).toHaveBeenCalledTimes(4)
    // Representative three-year candidate evidence remains compact enough for
    // a 110-security browser cycle, including conservative UTF-16 accounting.
    expect(JSON.stringify(Array.from({ length: 110 }, () => candidates[0])).length * 2).toBeLessThan(4_200_000)
  })

  it('uses only the original criteria for exact industry peers, shares ties and excludes differing capital bases', async () => {
    const apple = acquisitionFixture('AAPL')
    const dell = acquisitionFixture('DELL')
    const peer = await screenFixtures({ AAPL: apple, DELL: dell, GOOGL: acquisitionFixture('GOOGL', '7370') })
    const tied = briefing(peer.candidates).comparison.rankedGroups
    expect(tied).toMatchObject([{ key: '3571:PPE_CASH_PURCHASES', peers: [{ symbol: 'AAPL', priority: 1, score: 4 }, { symbol: 'DELL', priority: 1, score: 4 }] }])
    annualValues(dell, 'OperatingIncomeLoss', [-1000, 114000, 119000])
    const weak = await screenFixtures({ AAPL: apple, DELL: dell })
    const ranked = briefing(weak.candidates)
    expect(ranked.comparison.rankedGroups[0].peers).toMatchObject([{ symbol: 'AAPL', priority: 1, score: 4 }, { symbol: 'DELL', priority: 2, score: 3 }])
    expect(item(ranked, 'DELL').classifications).toContain('EMERGING_GROWTH_OPPORTUNITY')
    expect(item(ranked, 'DELL').classifications).toContain('FINANCIAL_DETERIORATION')
    expect(ranked.shortlist.groups.find(group => group.key === 'DETERIORATING').items[0].candidate.symbol).toBe('DELL')
    const a = weak.candidates[0]
    const d = weak.candidates[1]
    expect(briefing([a, { ...d, comparisonSic: '3572' }]).comparison.rankedGroups).toEqual([])
    expect(briefing([a, { ...d, cashExpenditureBasis: 'PRODUCTIVE_ASSET_CASH_PURCHASES' }]).comparison.rankedGroups).toEqual([])
    expect(briefing([a, { ...d, metrics: { ...d.metrics, operatingMargin: { ...d.metrics.operatingMargin, value: 100 } } }]).comparison.rankedGroups).toEqual([])
    const differentDate = { ...d, metrics: { ...d.metrics, debtToEquity: { ...d.metrics.debtToEquity, end: '2025-12-31' } } }
    expect(briefing([a, differentDate]).comparison.rankedGroups).toEqual([])
  })

  it('qualifies a conservative financial compounder pattern only with three aligned years and observed dilution evidence', async () => {
    const data = acquisitionFixture('DELL')
    annualValues(data, 'RevenueFromContractWithCustomerExcludingAssessedTax', [200000, 150000, 100000])
    annualValues(data, 'NetIncomeLoss', [40000, 30000, 20000])
    annualValues(data, 'EarningsPerShareDiluted', [4, 3, 2], 'USD/shares')
    annualValues(data, 'OperatingIncomeLoss', [50000, 35000, 23000])
    annualValues(data, 'WeightedAverageNumberOfDilutedSharesOutstanding', [10000, 10500, 11000], 'shares')
    annualValues(data, 'NetCashProvidedByUsedInOperatingActivities', [80000, 60000, 40000])
    annualValues(data, 'PaymentsToAcquirePropertyPlantAndEquipment', [10000, 9000, 8000])
    const positive = await screenFixtures({ DELL: data })
    expect(item(briefing(positive.candidates), 'DELL').classifications).toContain('HIGH_QUALITY_COMPOUNDER')
    delete gaap(data).WeightedAverageNumberOfDilutedSharesOutstanding
    const missing = await screenFixtures({ DELL: data })
    expect(item(briefing(missing.candidates), 'DELL').classifications).not.toContain('HIGH_QUALITY_COMPOUNDER')
  })

  it('withholds contradictory annual values and incompatible disclosure periods or units', async () => {
    const data = sourceWithCompensation('AAPL')
    const points = gaap(data).ShareBasedCompensation.units.USD
    points.push({ ...points[0], val: 999999 })
    const fixtures = await screenFixtures({ AAPL: data })
    const a = item(briefing(fixtures.candidates), 'AAPL')
    expect(a.financial.fiscalYears[0].facts.stockBasedCompensation).toBeNull()
    expect(a.financial.fiscalYears[0].ratios.stockCompensationIntensity).toBeNull()
    expect(a.score).toBe(4)
    const original = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: getFundamentalResearchIdentity('AAPL'), acquisition: acquisitionFixture('AAPL'), generatedAt: NOW, screeningOnly: true })
    const conflict = structuredClone(original)
    conflict.metrics.netIncome.history.annual.push({ ...conflict.metrics.netIncome.periods.annual, value: 1 })
    expect(readComparativeFinancialEvidence(conflict, getFundamentalResearchIdentity('AAPL'), NOW).fiscalYears[0].facts.netIncome).toBeNull()
    conflict.metrics.revenue.periods.annual.sourceUrl = 'https://www.sec.gov/Archives/edgar/data/9999/000032019324000123/annual.htm'
    expect(readComparativeFinancialEvidence(conflict, getFundamentalResearchIdentity('AAPL'), NOW)).toBeNull()
  })

  it('retains the latest amended filing, revised fact and original comparative periods', async () => {
    const data = sourceWithCompensation('AAPL')
    const filing = data.submissions.data.filings.recent
    const annualIndex = filing.form.indexOf('10-K')
    const original = filing.accessionNumber[annualIndex]
    const accession = '0000320193-26-000999'
    const filed = new Date(Date.parse(filing.filingDate[annualIndex]) + 86_400_000).toISOString().slice(0, 10)
    filing.form.push('10-K/A')
    filing.accessionNumber.push(accession)
    filing.filingDate.push(filed)
    filing.reportDate.push(filing.reportDate[annualIndex])
    filing.primaryDocument.push('aapl-amended.htm')
    for (const [concept, fact] of Object.entries(gaap(data))) {
      for (const entries of Object.values(fact.units)) {
        for (const point of entries.filter(entry => entry.accn === original)) entries.push({ ...point, accn: accession, form: '10-K/A', filed,
          val: concept === 'RevenueFromContractWithCustomerExcludingAssessedTax' ? point.val + 1000 : point.val })
      }
    }
    const { candidates } = await screenFixtures({ AAPL: data })
    const latest = item(briefing(candidates), 'AAPL').financial.fiscalYears[0]
    expect(latest).toMatchObject({ accessionNumber: accession, filed, form: '10-K/A', facts: { revenue: { value: 392000, amended: true, restated: true } } })
    expect(Date.parse(latest.growth.revenue.prior.end)).toBeLessThan(Date.parse(latest.end))
  })

  it('uses the existing Microsoft lease evidence without double counting or filling absent commitments', () => {
    const acquisition = microsoftAcquisitionFixture({ includeLeaseFacts: true, complete: true })
    const issuer = getFundamentalResearchIdentity('MSFT')
    const packet = buildFundamentalEvidencePacket({ symbol: 'MSFT', identity: issuer, acquisition, generatedAt: MICROSOFT_RETRIEVED_AT, screeningOnly: true })
    const evidence = readComparativeFinancialEvidence(packet, issuer, MICROSOFT_RETRIEVED_AT)
    const latest = evidence.fiscalYears[0]
    expect(latest.facts.operatingCashFlow.value).toBe(182935000000)
    expect(latest.facts.capitalExpenditure.value).toBe(115948000000)
    expect(latest.facts.freeCashFlow.value).toBe(66987000000)
    expect(latest.facts.newFinanceLeaseAssets.value).toBe(24608000000)
    expect(latest.facts.financeLeasePrincipal.value).toBe(3101000000)
    expect(evidence.roic).toBeNull()
    expect(evidence.balance.operatingLeaseLiability).toBeNull()
  })

  it('withholds stale price conclusions, keeps qualified valuation and prevents unsupported Alphabet valuation', async () => {
    const { candidates } = await screenFixtures({ AAPL: acquisitionFixture('AAPL'), GOOGL: acquisitionFixture('GOOGL', '7370') })
    const value = candidates[0].valuationSummary.range.base
    const quote = { symbol: 'AAPL', price: value * 0.7, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
      provenance: { provider: 'fixture', observedAt: NOW, dataStatus: 'LIVE', fallbackUsed: false } }
    const fresh = briefing(candidates, { quotes: [quote] })
    expect(item(fresh, 'AAPL').classifications).toContain('POTENTIAL_UNDERVALUATION')
    expect(item(fresh, 'AAPL').margin.value).toBeCloseTo(30)
    expect(fresh.recommendations).toEqual([])
    const concern = briefing(candidates, { quotes: [{ ...quote, price: value * 1.1 }] })
    expect(item(concern, 'AAPL').classifications).toContain('VALUATION_CONCERN')
    const stale = briefing(candidates, { now: TIME + 91_000, quotes: [quote] })
    expect(item(stale, 'AAPL')).toMatchObject({ margin: null, valuation: candidates[0].valuationSummary })
    expect(item(stale, 'AAPL').classifications).not.toContain('POTENTIAL_UNDERVALUATION')
    const wrongMic = briefing(candidates, { quotes: [{ ...quote, instrumentIdentity: { mic: 'XNYS', currency: 'USD' } }] })
    expect(item(wrongMic, 'AAPL').margin).toBeNull()
    const fabricatedGoogle = { ...candidates[1], valuationStatus: 'VALUATION_QUALIFIED', valuationSummary: {
      ...candidates[0].valuationSummary, sourceUrl: candidates[1].sourceUrl, periodEnd: candidates[1].asOf, assumptionProfileVersion: getValuationAssumptions('AAPL').version } }
    expect(item(briefing([candidates[0], fabricatedGoogle]), 'GOOGL').valuation).toBeNull()
    const expired = briefing(candidates, { now: Date.parse(candidates[0].expiresAt) + 1 })
    expect(item(expired, 'AAPL')).toMatchObject({ financial: null, valuation: null, margin: null, score: null })
  })

  it('uses a dated price only when its original capture qualified against the same then-available model', async () => {
    const { candidates } = await screenFixtures({ AAPL: acquisitionFixture('AAPL') })
    const quote = { symbol: 'AAPL', price: candidates[0].valuationSummary.range.base * .76,
      instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
      provenance: { provider: 'fixture', observedAt: NOW, sourceObservedAt: NOW, receivedAt: NOW,
        sourceTimestampStatus: 'VALID', dataStatus: 'LIVE', fallbackUsed: false, mock: false, delayed: false } }
    const now = TIME + 91_000
    const result = briefing(candidates, { now, quotes: [quote] })
    expect(result.shortlist.dated).toMatchObject([{ candidate: { symbol: 'AAPL' }, entry: { position: 'ENTRY_TO_BASE' } }])
    expect(result.shortlist.currentEntryCount).toBe(0)
    expect(result.recommendations).toEqual([])
    expect(briefing(candidates, { now: Date.parse(candidates[0].expiresAt) + 1, quotes: [quote] }).shortlist.dated).toHaveLength(1)
    for (const provenance of [{ dataStatus: 'STALE' }, { fallbackUsed: true }, { sourceTimestampStatus: 'MALFORMED' },
      { receivedAt: new Date(TIME - 1).toISOString() }, { delayed: true }, { observedAt: new Date(TIME - 86_400_000).toISOString() }]) {
      expect(briefing(candidates, { now, quotes: [{ ...quote, provenance: { ...quote.provenance, ...provenance } }] }).shortlist.dated).toEqual([])
    }
    expect(briefing(candidates, { now, quotes: [quote, { ...quote, price: 100 }] }).shortlist.dated).toEqual([])
    expect(briefing(candidates, { now: TIME + 8 * 86_400_000, quotes: [quote] }).shortlist.dated).toEqual([])
  })

  it('uses appropriate issuer profiles and retains fund evidence without corporate ranking', async () => {
    const { candidates } = await screenFixtures({ JPM: acquisitionFixture('JPM', '6021'), PLD: acquisitionFixture('PLD', '6798'), AAPL: acquisitionFixture('AAPL') })
    const page = await screenInvestmentResearch({ offset: RESEARCH_SCREEN_SYMBOLS.indexOf('VTI'), limit: 1, now: NOW, fundamentalService: {} })
    const result = briefing(candidates, { results: { top100: { universe: 'top100', snapshot: broadMarketSnapshotAt(NOW), candidates, generatedAt: NOW, boundaries: BOUNDARIES }, registered: page } })
    for (const symbol of ['JPM', 'PLD', 'VTI']) {
      expect(item(result, symbol).classifications).toContain('SPECIALIZED_ANALYSIS_REQUIRED')
      expect(item(result, symbol).score).toBeNull()
    }
    expect(result.comparison.rankedGroups).toEqual([])
    expect(page.providerBudget.maxSecRequests).toBe(0)
    expect(result.shortlist.groups.find(group => group.key === 'FUND').items[0].candidate.symbol).toBe('VTI')
  })

  it('accepts only matching validated filing excerpts for comparative business research', async () => {
    const identity = getFundamentalResearchIdentity('AAPL')
    const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity, acquisition: acquisitionFixture('AAPL'), generatedAt: NOW, screeningOnly: true })
    const filing = packet.filings.latest10K
    const html = appleAnnualFilingHtmlFixture()
    const document = buildFilingDocumentEvidence({ identity, filing, documentResult: { ok: true, sourceUrl: filing.sourceUrl, retrievedAt: NOW, text: html } })
    const disclosure = readComparativeFilingDisclosures(packet, document, TIME)
    expect(disclosure.sections.map(section => section.key)).toEqual(['business', 'riskFactors', 'managementDiscussion'])
    expect(disclosure.sections.every(section => section.sourceUrl === filing.sourceUrl && section.accessionNumber === filing.accessionNumber)).toBe(true)
    expect(readComparativeFilingDisclosures(packet, { ...document, issuer: { ...document.issuer, cik: 'other' } }, TIME)).toBeNull()
    const { candidates } = await screenFixtures({ AAPL: acquisitionFixture('AAPL') })
    expect(item(briefing(candidates, { disclosures: { AAPL: disclosure } }), 'AAPL').disclosures).toHaveLength(3)
    expect(item(briefing(candidates, { disclosures: { AAPL: { ...disclosure, periodEnd: '2000-01-01' } } }), 'AAPL').disclosures).toEqual([])
  })
})
