import { describe, expect, it, vi } from 'vitest'
import { BROAD_MARKET_SYMBOLS, getBroadMarketIdentity, broadMarketSnapshotAt, broadMarketProfile } from '../lib/research/broadMarketUniverse.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { createBroadMarketScreen } from '../lib/discovery/investmentResearchScreen.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { buildLongTermDecisionIntelligence } from '../lib/intelligence/longTermDecisionIntelligence.js'
import amazonEvidence from './fixtures/secAmazonScreeningFixture.json' with { type: 'json' }
import { getFundamentalResearchIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { appleAcquisitionFixture, RETRIEVED_AT } from './fixtures/secAppleFundamentalFixtures.js'
import { microsoftAcquisitionFixture } from './fixtures/secMicrosoftEarningsFixture.js'

const NOW = '2026-12-20T12:00:00.000Z'
function acquisition(symbol, sic = '3571') {
  const identity = getBroadMarketIdentity(symbol)
  const shift = Date.parse(NOW) - Date.parse(RETRIEVED_AT)
  const source = JSON.parse(JSON.stringify(appleAcquisitionFixture()), (_key, value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value)) return value
    const shifted = new Date(Date.parse(value) + shift).toISOString()
    return value.length === 10 ? shifted.slice(0, 10) : shifted
  })
  Object.assign(source.submissions.data, { cik: identity.cik, name: identity.issuer, tickers: identity.tickers, exchanges: [identity.exchange], sic })
  Object.assign(source.companyFacts.data, { cik: Number(identity.cik), entityName: identity.issuer })
  // The alternate issuer fixture uses the same synthetic financial shapes.
  return JSON.parse(JSON.stringify(source).replaceAll('0000320193', identity.cik))
}

describe('broad market research screening', () => {
  it('binds a dated 100-company source to unique SEC issuers and preserves registered authority', () => {
    const identities = BROAD_MARKET_SYMBOLS.map(getBroadMarketIdentity)
    expect(identities).toHaveLength(100)
    expect(new Set(identities.map(({ cik }) => cik)).size).toBe(100)
    expect(identities.every(({ cik, mic, sourceRank }, index) => /^\d{10}$/.test(cik) && ['XNYS', 'XNAS'].includes(mic) && sourceRank === index + 1)).toBe(true)
    expect(getBroadMarketIdentity('BRK.B').tickers).toEqual(['BRK-B'])
    expect(getBroadMarketIdentity('SPCX').screeningBlocked).toBe(true)
    expect(getFundamentalResearchIdentity('GOOGL')).toBeNull()
    expect(getBroadMarketIdentity('INVALID')).toBeNull()
    expect(broadMarketSnapshotAt(NOW).status).toBe('DATED')
    expect(broadMarketSnapshotAt('2027-02-01T12:00:00Z').status).toBe('REFRESH_REQUIRED')
  })

  it('uses the SEC packet builder, screens two companies and shares cached results without quotes', async () => {
    const readIssuer = vi.fn(async (identity) => acquisition(identity.symbol))
    const service = createFundamentalEvidenceService({ secClient: { readIssuer }, clock: () => NOW })
    const screen = createBroadMarketScreen({ fundamentalService: service, clock: () => NOW })
    const [first, repeated] = await Promise.all([screen(0), screen(0)])
    expect(first.candidates.map(({ symbol }) => symbol)).toEqual(['AAPL', 'GOOGL'])
    expect(first.candidates[0]).toMatchObject({ stage: 'RESEARCH_QUALIFIED', score: 4, valuationStatus: 'VALUATION_QUALIFIED' })
    expect(first.candidates[1]).toMatchObject({ stage: 'RESEARCH_QUALIFIED', score: 4, valuationStatus: 'INSUFFICIENT_EVIDENCE', valuationSummary: null, researchRoute: '/research/GOOGL?view=financial-screen' })
    expect(first.providerBudget).toMatchObject({ maxSecRequests: 4, quoteRequests: 0 })
    expect(repeated.candidates).toEqual(first.candidates)
    expect(repeated.providerBudget).toMatchObject({ cacheHits: 2, maxSecRequests: 0 })
    expect(readIssuer).toHaveBeenCalledTimes(2)
    expect(first.boundaries).toMatchObject({ researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false })
    expect(first.candidates[0].valuationSummary).toMatchObject({ range: { unit: 'USD/share', low: expect.any(Number), base: expect.any(Number), high: expect.any(Number) }, sourceUrl: first.candidates[0].sourceUrl, periodEnd: first.candidates[0].asOf })
    expect(first.candidates[1].valuationSummary).toBeNull()
    expect(first.candidates[0]).not.toHaveProperty('recommendation')
    expect(first.candidates[0]).not.toHaveProperty('sizing')
    expect((await service.read('GOOGL')).identity.valid).toBe(false)
    expect(readIssuer).toHaveBeenCalledTimes(2)
  })

  it('cannot label a missing or malformed modeled value as valuation-qualified', async () => {
    const service=createFundamentalEvidenceService({secClient:{readIssuer:async identity=>acquisition(identity.symbol)},clock:()=>NOW})
    const wrapper={readScreeningPacket:async symbol=>{const evidence=await service.readScreeningPacket(symbol);return {...evidence,valuation:{...evidence.valuation,intrinsicValueRange:null}}}}
    const result=await createBroadMarketScreen({fundamentalService:wrapper,clock:()=>NOW})(0,1)
    expect(result.candidates[0]).toMatchObject({symbol:'AAPL',stage:'RESEARCH_QUALIFIED',valuationStatus:'INSUFFICIENT_EVIDENCE',valuationSummary:null,valuationIssues:['valid_cited_valuation_range_required']})
  })

  it('abstains on specialized, missing or misbound evidence and stops for a stale universe', async () => {
    const readIssuer = vi.fn(async (identity) => {
      const data = acquisition(identity.symbol, '6021')
      if (identity.symbol === 'GOOGL') data.submissions.data.exchanges = ['NYSE']
      return data
    })
    const service = createFundamentalEvidenceService({ secClient: { readIssuer }, clock: () => NOW })
    const screen = createBroadMarketScreen({ fundamentalService: service, clock: () => NOW })
    const first = await screen(0)
    expect(first.candidates.map(({ score }) => score)).toEqual([null, null])
    expect(first.candidates[1].reasons).toContain('sec_listing_identity_mismatch')
    expect(broadMarketProfile('6798')).toBe('REAL_ESTATE')
    expect(broadMarketProfile('6021')).toBe('SPECIALIZED_FINANCIAL')
    expect(broadMarketProfile('6331')).toBe('SPECIALIZED_FINANCIAL')
    expect(broadMarketProfile('1311')).toBe('CAPITAL_INTENSIVE')
    expect(broadMarketProfile('4911')).toBe('REGULATED_UTILITY')
    expect(broadMarketProfile(null)).toBe('UNCLASSIFIED')
    const stale = await createBroadMarketScreen({ fundamentalService: service, clock: () => '2027-02-01T12:00:00Z' })(0)
    expect(stale).toMatchObject({ status: 'REFRESH_REQUIRED', candidates: [], nextOffset: null })
    expect(readIssuer).toHaveBeenCalledTimes(2)
    const restricted = await screen(5)
    expect(restricted.candidates[0]).toMatchObject({ symbol: 'SPCX', score: null })
    expect(readIssuer.mock.calls.map(([identity]) => identity.symbol)).not.toContain('SPCX')
  })

  it('reconciles the captured Amazon filings using the distinct productive-assets cash expenditure basis', async () => {
    const identity = getBroadMarketIdentity('AMZN')
    const generatedAt = amazonEvidence.companyFacts.retrievedAt
    const prior = buildFundamentalEvidencePacket({ symbol: 'AMZN', identity, acquisition: amazonEvidence, generatedAt })
    expect(prior.metrics.capitalExpenditure.periods.annual.end).toBe('2016-12-31')
    expect(prior.metrics.freeCashFlow.periods.annual).toBeNull()
    const service = createFundamentalEvidenceService({ secClient: { readIssuer: async () => amazonEvidence }, clock: () => generatedAt })
    const { packet } = await service.readScreeningPacket('AMZN')
    expect(packet.screeningOnly).toBe(true)
    expect(packet.metrics.capitalExpenditure.comparisonBasis).toBe('PRODUCTIVE_ASSET_CASH_PURCHASES')
    expect(packet.metrics.capitalExpenditure.periods.annual).toMatchObject({ concept: 'PaymentsToAcquireProductiveAssets', value: 131819000000 })
    expect(packet.metrics.freeCashFlow.periods.annual).toMatchObject({ value: 7695000000, start: '2025-01-01', end: '2025-12-31' })
    expect(packet.metrics.freeCashFlow.periods.quarterly).toMatchObject({ value: -34837000000, start: '2026-07-01', end: '2026-09-30' })
    expect(packet.metrics.freeCashFlow.periods.yearToDate).toMatchObject({ value: -61829000000, start: '2026-01-01', end: '2026-09-30' })
    const screen = createBroadMarketScreen({ fundamentalService: service, clock: () => generatedAt })
    const result = (await screen(BROAD_MARKET_SYMBOLS.indexOf('AMZN'))).candidates[0]
    expect(result).toMatchObject({ stage: 'SCREENED', score: null, comparisonIndustry: '59', valuationStatus: 'SPECIALIZED_METHODOLOGY_REQUIRED', valuationSummary: null })
    expect(result.reasons).toContain('reported_long_term_debt_components_conflict')
    expect(result.borrowingEvidence).toMatchObject({ reportedLongTermDebt: { value: 180887000000 }, currentLongTermDebt: { value: 6827000000 },
      noncurrentLongTermDebt: { value: 173125000000 }, shortTermBorrowings: { value: 380000000 }, financeLeaseLiability: { value: 14495000000 }, totalBorrowing: null })
    expect(result.reasons.join(' ')).toContain('fiscal year-to-date operating cash flow less cash expenditure is negative')
  })

  it('retains exact SEC-proven corporate name aliases without broadening the recommendation registry', async () => {
    for (const [symbol, name] of [['LLY', 'ELI LILLY AND COMPANY'], ['ORCL', 'Oracle Corporation']]) {
      const source = acquisition(symbol)
      source.companyFacts.data.entityName = name
      const service = createFundamentalEvidenceService({ secClient: { readIssuer: async () => source }, clock: () => NOW })
      expect((await service.readScreeningPacket(symbol)).packet.identity.valid).toBe(true)
      expect(getFundamentalResearchIdentity(symbol)).toBeNull()
      source.companyFacts.data.entityName = 'Unrelated company'
      expect((await service.readScreeningPacket(symbol)).packet.identity.valid).toBe(false)
    }
  })

  it('reuses valid SEC observations after ranking expiry and withdraws the score without acquiring them again', async () => {
    let now = NOW
    const readIssuer = vi.fn(async (identity) => acquisition(identity.symbol))
    const service = createFundamentalEvidenceService({ secClient: { readIssuer }, clock: () => now })
    const screen = createBroadMarketScreen({ fundamentalService: { readScreeningPacket: async (symbol) => {
      const evidence = await service.readScreeningPacket(symbol)
      return { ...evidence, packet: { ...evidence.packet, freshness: { ...evidence.packet.freshness, freshThrough: '2026-12-20T12:01:00Z' } } }
    } }, clock: () => now })
    expect((await screen(0)).candidates[0].score).toBe(4)
    now = '2026-12-20T12:02:00Z'
    const cached = await screen(0)
    expect(cached.providerBudget).toMatchObject({ cacheHits: 2, issuerAcquisitions: 0 })
    expect(cached.candidates[0]).toMatchObject({ stage: 'SCREENED', score: null, criteria: null })
    expect(readIssuer).toHaveBeenCalledTimes(2)
  })

  it('does not count the reported long-term total or the separately disclosed leases twice', () => {
    const source = structuredClone(amazonEvidence)
    const gaap = source.companyFacts.data.facts['us-gaap']
    gaap.LongTermDebt.units.USD[0].val = 179952000000
    const packet = buildFundamentalEvidencePacket({ symbol: 'AMZN', identity: getBroadMarketIdentity('AMZN'), acquisition: source,
      generatedAt: source.companyFacts.retrievedAt, screeningOnly: true })
    expect(packet.metrics.debt.periods.instant.value).toBe(180332000000)
    expect(packet.metrics.debt.disclosures.financeLeaseLiability.value).toBe(14495000000)
    expect(packet.issues).not.toContain('reported_long_term_debt_components_conflict')
  })

  it('never substitutes an older standalone quarter for a current cumulative observation, or assumes missing borrowing is zero', async () => {
    const source = structuredClone(amazonEvidence)
    const gaap = source.companyFacts.data.facts['us-gaap']
    for (const concept of ['PaymentsToAcquireProductiveAssets', 'NetCashProvidedByUsedInOperatingActivities']) {
      gaap[concept].units.USD = gaap[concept].units.USD.filter((o) => o.start !== '2026-07-01' || o.end !== '2026-09-30')
      gaap[concept].units.USD.push({ start: '2026-04-01', end: '2026-06-30', filed: '2026-07-31', form: '10-Q', accn: '0001018724-26-000026', fp: 'Q2', fy: 2026, val: 100 })
    }
    delete gaap.ShortTermBorrowings
    const packet = buildFundamentalEvidencePacket({ symbol: 'AMZN', identity: getBroadMarketIdentity('AMZN'), acquisition: source,
      generatedAt: source.companyFacts.retrievedAt, screeningOnly: true })
    expect(packet.metrics.operatingCashFlow.periods.quarterly).toBeNull()
    expect(packet.metrics.freeCashFlow.periods.quarterly).toBeNull()
    expect(packet.metrics.freeCashFlow.periods.yearToDate.value).toBe(-61829000000)
    expect(packet.metrics.debt.periods.instant).toBeNull()
    expect(packet.ratios.debtToEquity).toBeNull()
  })

  it('does not fall back to productive assets to conceal a conflicting or different-unit current PP&E fact', () => {
    for (const wrongUnit of [false, true]) {
      const source = structuredClone(amazonEvidence)
      const gaap = source.companyFacts.data.facts['us-gaap']
      const current = gaap.PaymentsToAcquireProductiveAssets.units.USD.find((o) => o.start === '2025-01-01' && o.end === '2025-12-31')
      if (wrongUnit) gaap.PaymentsToAcquirePropertyPlantAndEquipment.units.EUR = [{ ...current }]
      else gaap.PaymentsToAcquirePropertyPlantAndEquipment.units.USD.push({ ...current }, { ...current, val: current.val + 1 })
      const packet = buildFundamentalEvidencePacket({ symbol: 'AMZN', identity: getBroadMarketIdentity('AMZN'), acquisition: source,
        generatedAt: source.companyFacts.retrievedAt, screeningOnly: true })
      expect(packet.metrics.capitalExpenditure.periods.annual).toBeNull()
      expect(packet.metrics.freeCashFlow.periods.annual).toBeNull()
    }
  })

  it('withholds negative cash-outflow and borrowing amounts instead of treating them as favorable evidence', () => {
    const source = structuredClone(amazonEvidence)
    const gaap = source.companyFacts.data.facts['us-gaap']
    gaap.PaymentsToAcquireProductiveAssets.units.USD.find((o) => o.start === '2025-01-01' && o.end === '2025-12-31').val = -1
    gaap.ShortTermBorrowings.units.USD.find((o) => o.end === '2026-09-30').val = -1
    const packet = buildFundamentalEvidencePacket({ symbol: 'AMZN', identity: getBroadMarketIdentity('AMZN'), acquisition: source,
      generatedAt: source.companyFacts.retrievedAt, screeningOnly: true })
    expect(packet.metrics.freeCashFlow.periods.annual).toBeNull()
    expect(packet.issues).toContain('negative_cash_expenditure:annual')
    expect(packet.metrics.debt.periods.instant).toBeNull()
  })

  it('uses first-quarter facts for fiscal YTD and does not carry the previous fiscal year into the current period', () => {
    const source = structuredClone(amazonEvidence)
    const gaap = source.companyFacts.data.facts['us-gaap']
    const recent = source.submissions.data.filings.recent
    const index = recent.form.findIndex((form) => form === '10-Q')
    const accession = recent.accessionNumber[index]
    recent.reportDate[index] = '2026-03-31'
    recent.filingDate[index] = '2026-04-30'
    for (const concept of ['PaymentsToAcquireProductiveAssets', 'NetCashProvidedByUsedInOperatingActivities']) {
      const facts = gaap[concept].units.USD
      const ytd = facts.find((o) => o.accn === accession && o.start === '2026-01-01')
      facts.push({ ...ytd, end: '2026-03-31', filed: '2026-04-30', fp: 'Q1' })
    }
    const packet = buildFundamentalEvidencePacket({ symbol: 'AMZN', identity: getBroadMarketIdentity('AMZN'), acquisition: source,
      generatedAt: source.companyFacts.retrievedAt, screeningOnly: true })
    expect(packet.metrics.operatingCashFlow.periods.yearToDate).toEqual(packet.metrics.operatingCashFlow.periods.quarterly)
    expect(packet.metrics.freeCashFlow.periods.yearToDate.end).toBe('2026-03-31')
  })

  it('anchors the first quarter to a non-calendar fiscal year and rejects incomparable annual growth periods', () => {
    const source = microsoftAcquisitionFixture({ complete: true })
    const recent = source.submissions.data.filings.recent
    const first = { form: '10-Q', accessionNumber: '0001193125-26-436133', filingDate: '2026-10-28', reportDate: '2026-09-30', primaryDocument: 'msft-20260930.htm' }
    for (const [key, value] of Object.entries(first)) recent[key].push(value)
    const gaap = source.companyFacts.data.facts['us-gaap']
    for (const [concept, value] of [['NetCashProvidedByUsedInOperatingActivities', 58000000000], ['PaymentsToAcquirePropertyPlantAndEquipment', 39367000000]]) {
      gaap[concept].units.USD.push({ accn: first.accessionNumber, form: first.form, filed: first.filingDate, start: '2026-07-01', end: first.reportDate, fy: 2027, fp: 'Q1', val: value })
    }
    const revenues = gaap.RevenueFromContractWithCustomerExcludingAssessedTax.units.USD
    revenues.find((o) => o.start === '2025-07-01' && o.end === '2026-06-30').start = '2025-08-01'
    const priorRevenue = revenues.find((o) => o.start === '2024-07-01' && o.end === '2025-06-30')
    priorRevenue.start = '2024-07-20'
    priorRevenue.end = '2025-07-31'
    const packet = buildFundamentalEvidencePacket({ symbol: 'MSFT', identity: getBroadMarketIdentity('MSFT'), acquisition: source,
      generatedAt: NOW, screeningOnly: true })
    expect(packet.metrics.freeCashFlow.periods.yearToDate).toEqual(packet.metrics.freeCashFlow.periods.quarterly)
    expect(packet.metrics.freeCashFlow.periods.yearToDate).toMatchObject({ start: '2026-07-01', end: '2026-09-30', value: 18633000000 })
    expect(packet.growth.revenue).toBeNull()
    expect(packet.issues).toContain('annual_growth_comparison_basis_mismatch:revenue')
    const ambiguous = structuredClone(source)
    const observations = ambiguous.companyFacts.data.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD
    observations.push({ ...observations.find((o) => o.start === '2025-08-01'), start: '2025-07-01' })
    const rejected = buildFundamentalEvidencePacket({ symbol: 'MSFT', identity: getBroadMarketIdentity('MSFT'), acquisition: ambiguous, generatedAt: NOW, screeningOnly: true })
    expect(rejected.metrics.revenue.periods.annual).toBeNull()
    expect(rejected.issues).toContain('ambiguous_period_start:revenue:annual')
  })

  it('requires the latest amendment and rejects screening packets for valuation and recommendation use', () => {
    const source = acquisition('AAPL')
    const recent = source.submissions.data.filings.recent
    const index = recent.form.findIndex((form) => form === '10-K')
    const old = recent.accessionNumber[index]
    const amendment = '0000320193-26-000099'
    const filed = new Date(Date.parse(recent.filingDate[index]) + 86_400_000).toISOString().slice(0, 10)
    for (const [key, value] of Object.entries({ form: '10-K/A', accessionNumber: amendment, filingDate: filed, reportDate: recent.reportDate[index], primaryDocument: 'amendment.htm' })) recent[key].push(value)
    const facts = source.companyFacts.data.facts['us-gaap'].OperatingIncomeLoss.units.USD
    const original = facts.find((observation) => observation.accn === old)
    facts.push({ ...original, accn: amendment, form: '10-K/A', filed, val: original.val + 1 })
    const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: getBroadMarketIdentity('AAPL'), acquisition: source, generatedAt: NOW, screeningOnly: true })
    expect(packet.metrics.operatingIncome.periods.annual).toMatchObject({ amended: true, restated: true, accessionNumber: amendment })
    expect(packet.metrics.revenue.periods.annual).toBeNull()
    expect(packet.metrics.freeCashFlow.periods.annual).toBeNull()
    const complete = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: getBroadMarketIdentity('AAPL'), acquisition: acquisition('AAPL'), generatedAt: NOW, screeningOnly: true })
    expect(buildValuationAnalysis({ packet: complete, assumptions: getValuationAssumptions('AAPL') }).issues).toContain('screening_evidence_not_valuation_eligible')
    const decision = buildLongTermDecisionIntelligence({ fundamentalEvidence: complete, generatedAt: NOW })
    expect(decision).toMatchObject({ recommendation: 'INSUFFICIENT_EVIDENCE', sizing: { proposedAmountUsd: null, proposedShareQuantity: null } })
    expect(decision.checks.find(({ key }) => key === 'fundamentalEvidence').available).toBe(false)
  })

  it('pauses provider acquisitions across requests and resumes after the specified deadline', async () => {
    let now = NOW
    const readScreeningPacket = vi.fn().mockResolvedValueOnce({ issues: ['sec_rate_limited'], packet: { retryAfterSeconds: 120 } })
      .mockResolvedValue({ issues: ['sec_evidence_unavailable'], profile: 'UNCLASSIFIED' })
    const screen = createBroadMarketScreen({ fundamentalService: { readScreeningPacket }, clock: () => now })
    expect(await screen(0)).toMatchObject({ status: 'PROVIDER_PAUSED', nextOffset: 0, retryAfterSeconds: 120 })
    expect(await screen(2)).toMatchObject({ status: 'PROVIDER_PAUSED', nextOffset: 2 })
    expect(readScreeningPacket).toHaveBeenCalledTimes(1)
    now = '2026-12-20T12:02:01Z'
    expect(await screen(0)).toMatchObject({ status: 'COMPLETE', nextOffset: 2 })
    expect(readScreeningPacket).toHaveBeenCalledTimes(3)
  })
})
