import { describe, expect, it, vi } from 'vitest'
import { RESEARCH_SCREEN_SYMBOLS, screenInvestmentResearch } from '../lib/discovery/investmentResearchScreen.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { createSecEdgarClient } from '../lib/research/secEdgarClient.js'
import { getInvestmentResearchSuitability, hasQualifiedCompanyValuation } from '../lib/research/investmentResearchSuitability.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { microsoftAcquisitionFixture } from './fixtures/secMicrosoftEarningsFixture.js'
import { getFundamentalResearchIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { buildLongTermDecisionIntelligence } from '../lib/intelligence/longTermDecisionIntelligence.js'

const apple = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY,
  acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })

describe('profile-driven investment research screening', () => {
  it('separates lenders, insurers, foreign issuers, speculative companies, funds and verified models', () => {
    const profile = (symbol) => getInvestmentResearchSuitability(symbol)
    expect(profile('AAPL')).toMatchObject({ profile: 'OPERATING_COMPANY', companyDecisionModel: true })
    expect(profile('MSFT')).toMatchObject({ profile: 'CAPITAL_INTENSIVE', companyDecisionModel: true })
    expect(profile('NVDA')).toMatchObject({ profile: 'HISTORICAL_EARNINGS', companyDecisionModel: false })
    expect(profile('SE')).toMatchObject({ profile: 'FOREIGN_OPERATING_COMPANY', financialResearch: true, companyDecisionModel: false })
    expect(profile('NU')).toMatchObject({ profile: 'LENDER', financialResearch: false, companyDecisionModel: false })
    expect(profile('IGIC')).toMatchObject({ profile: 'INSURER', financialResearch: false, companyDecisionModel: false })
    expect(profile('JOBY')).toMatchObject({ profile: 'SPECULATIVE_GROWTH', companyDecisionModel: false })
    expect(profile('MSTR')).toMatchObject({ profile: 'DIGITAL_ASSET_LINKED', companyDecisionModel: false })
    expect(profile('SPCX')).toMatchObject({ profile: 'UNCLASSIFIED', financialResearch: false })
    expect(profile('VTI')).toMatchObject({ profile: 'FUND', companyDecisionModel: false, fundAllocationModel: true })
    expect(profile('QQQ')).toMatchObject({ profile: 'FUND', companyDecisionModel: false, fundAllocationModel: false })
    const valuation = { symbol: 'AAPL', status: 'AVAILABLE', assumptionProfileVersion: profile('AAPL').valuationProfileVersion }
    expect(hasQualifiedCompanyValuation(profile('AAPL'), valuation)).toBe(true)
    expect(hasQualifiedCompanyValuation(profile('AAPL'), { ...valuation, symbol: 'MSFT' })).toBe(false)
    expect(hasQualifiedCompanyValuation(profile('AAPL'), { ...valuation, assumptionProfileVersion: 'stale-model' })).toBe(false)
    expect(hasQualifiedCompanyValuation(profile('AAPL'), { ...valuation, boundaries: { decisionEligible: false } })).toBe(false)
    expect(hasQualifiedCompanyValuation(profile('NVDA'), { ...valuation, symbol: 'NVDA',
      assumptionProfileVersion: profile('NVDA').valuationProfileVersion })).toBe(false)
  })

  it('uses the real SEC-shaped packet to screen annual evidence in sequential, bounded pages', async () => {
    const read = vi.fn(async (symbol) => symbol === 'AAPL' ? apple : {})
    const result = await screenInvestmentResearch({ offset: 0, fundamentalService: { read }, now: RETRIEVED_AT })
    expect(read.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'MSFT'])
    expect(result).toMatchObject({ maxCandidatesPerRequest: 2, nextOffset: 2,
      boundaries: { researchOnly: true, ranked: false, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } })
    expect(result.candidates[0]).toMatchObject({ stage: 'RESEARCH_QUALIFIED', quality: 'MEETS_INITIAL_CRITERIA',
      sourceUrl: apple.filings.latest10K.sourceUrl, asOf: apple.filings.latest10K.reportDate,
      metrics: { revenueGrowth: { value: apple.growth.revenue.value, unit: 'percent' } } })
    expect(result.candidates[1]).toMatchObject({ stage: 'SCREENED', quality: 'NOT_ASSESSED', metrics: null })
  })

  it('withholds judgments when identity, freshness or period alignment fails', async () => {
    const first = async (packet) => (await screenInvestmentResearch({ offset: 0, fundamentalService: { read: async () => packet },
      now: RETRIEVED_AT })).candidates[0]
    expect(await first({ ...apple, issuer: { cik: '0000789019' } })).toMatchObject({ stage: 'SCREENED', metrics: null, retrievedAt: null })
    expect(await first({ ...apple, freshness: { status: 'STALE' } })).toMatchObject({ stage: 'SCREENED', metrics: null, freshness: 'STALE' })
    expect(await first({ ...apple, ratios: { ...apple.ratios, operatingMargin: { ...apple.ratios.operatingMargin, end: '2020-01-01' } } }))
      .toMatchObject({ quality: 'INSUFFICIENT_EVIDENCE' })
    expect(await first({ ...apple, ratios: { ...apple.ratios, debtToEquity: null } })).toMatchObject({ quality: 'INSUFFICIENT_EVIDENCE' })
    expect(await first({ ...apple, ratios: { ...apple.ratios, operatingMargin: { ...apple.ratios.operatingMargin, value: -2 } } }))
      .toMatchObject({ quality: 'MISSES_INITIAL_CRITERIA' })
  })

  it('qualifies Microsoft annual research without treating missing current short-term borrowing as zero', async () => {
    const acquisition = microsoftAcquisitionFixture({ complete: true })
    const facts = acquisition.companyFacts.data.facts['us-gaap']
    const annual = { form: '10-K', filed: '2026-07-29', accn: '0001193125-26-323660', end: '2026-06-30', fy: 2026, fp: 'FY' }
    const quarter = { form: '10-Q', filed: '2026-10-28', accn: '0001193125-26-436133', end: '2026-09-30', fy: 2027, fp: 'Q1' }
    const filings = acquisition.submissions.data.filings.recent
    filings.form.push(quarter.form)
    filings.accessionNumber.push(quarter.accn)
    filings.filingDate.push(quarter.filed)
    filings.reportDate.push(quarter.end)
    filings.primaryDocument.push('msft-20260930.htm')
    // The borrowing components reproduce the current filed periods. Other financials use the existing SEC-shaped fixture.
    facts.LongTermDebtCurrent.units.USD = [{ ...annual, val: 9_227_000_000 }, { ...quarter, val: 4_391_000_000 }]
    facts.LongTermDebtNoncurrent.units.USD = [{ ...annual, val: 31_067_000_000 }, { ...quarter, val: 31_090_000_000 }]
    facts.LongTermDebt = { units: { USD: [{ ...annual, val: 40_294_000_000 }, { ...quarter, val: 35_481_000_000 }] } }
    facts.CommercialPaper.units.USD = [{ form: '10-K', filed: '2025-07-30', accn: '0000950170-25-100235', end: '2025-06-30', fy: 2025, fp: 'FY', val: 0 }]
    const now = '2026-12-04T20:15:01Z'
    const packet = buildFundamentalEvidencePacket({ symbol: 'MSFT', identity: getFundamentalResearchIdentity('MSFT'), acquisition, generatedAt: now })
    expect(packet).toMatchObject({ status: 'DEGRADED', freshness: { status: 'FRESH' },
      completeness: { missing: ['debt.instant'] }, issues: ['debt_components_incomplete_or_misaligned'] })
    expect(packet.metrics.debt.periods.instant).toBeNull()
    const screen = await screenInvestmentResearch({ offset: 1, fundamentalService: { read: async (symbol) => symbol === 'MSFT' ? packet : {} }, now })
    expect(screen.candidates[0]).toMatchObject({ symbol: 'MSFT', stage: 'RESEARCH_QUALIFIED', quality: 'INSUFFICIENT_EVIDENCE',
      metrics: { operatingMargin: { end: '2026-06-30' }, freeCashFlowMargin: { end: '2026-06-30' }, debtToEquity: null },
      reasons: ['Total debt-to-equity is unavailable without complete, aligned debt and equity evidence.'] })
    expect(screen.candidates[0]).toMatchObject({ expiresAt: null, evidenceReusableUntil: null, valuationStatus: 'UNAVAILABLE' })
    expect(screen.boundaries).toMatchObject({ researchOnly: true, ranked: false, recommendationAuthority: false })
    expect(buildLongTermDecisionIntelligence({ fundamentalEvidence: packet, generatedAt: now })).toMatchObject({
      recommendation: 'INSUFFICIENT_EVIDENCE', missingEvidence: expect.arrayContaining([expect.objectContaining({ key: 'fundamentalEvidence' })]) })
  })

  it('rejects old annual operating observations even when the overall packet claims to be complete', async () => {
    const original = apple.metrics.operatingIncome
    const packet = { ...apple, metrics: { ...apple.metrics, operatingIncome: { ...original, periods: { ...original.periods,
      annual: { ...original.periods.annual, accessionNumber: '0000320193-24-000999' } } } } }
    const result = await screenInvestmentResearch({ offset: 0, fundamentalService: { read: async () => packet }, now: RETRIEVED_AT })
    expect(result.candidates[0]).toMatchObject({ stage: 'SCREENED', quality: 'NOT_ASSESSED', metrics: null })
  })

  it('retains the interrupted issuer and preserves the SEC retry interval through normalization', async () => {
    const fetchImpl = vi.fn(async () => ({ status: 429, headers: { get: (name) => name === 'retry-after' ? '120' : null } }))
    const secClient = createSecEdgarClient({ userAgent: 'Atlas test fixture research@example.test', fetchImpl, pacingMs: 0,
      now: () => Date.parse(RETRIEVED_AT) })
    const fundamentalService = createFundamentalEvidenceService({ secClient, clock: () => RETRIEVED_AT })
    const blocked = await screenInvestmentResearch({ offset: 0, fundamentalService, now: RETRIEVED_AT })
    expect(blocked).toMatchObject({ status: 'PROVIDER_PAUSED', nextOffset: 0, pausedSymbol: 'AAPL', retryAfterSeconds: 120, candidates: [] })
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(await fundamentalService.read('MSFT')).toMatchObject({ status: 'UNAVAILABLE', retryAfterSeconds: 120 })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('keeps completed results before a timeout and stops on the interrupted issuer', async () => {
    const read = vi.fn(async (symbol) => symbol === 'AAPL' ? apple : { issues: ['sec_timeout'] })
    const blocked = await screenInvestmentResearch({ offset: 0, fundamentalService: { read }, now: RETRIEVED_AT })
    expect(read.mock.calls).toEqual([['AAPL'], ['MSFT']])
    expect(blocked).toMatchObject({ status: 'PROVIDER_PAUSED', nextOffset: 1, pausedSymbol: 'MSFT', retryAfterSeconds: 60,
      candidates: [expect.objectContaining({ symbol: 'AAPL', stage: 'RESEARCH_QUALIFIED' })] })
  })

  it('uses dated ETF evidence without making SEC issuer requests', async () => {
    const read = vi.fn()
    const funds = await screenInvestmentResearch({ offset: RESEARCH_SCREEN_SYMBOLS.indexOf('VTI'), fundamentalService: { read },
      now: '2026-11-30T12:00:00Z' })
    expect(funds.candidates.map(({ symbol }) => symbol)).toEqual(['VTI', 'QQQ'])
    expect(funds.candidates[1]).toMatchObject({ stage: 'RESEARCH_QUALIFIED', metrics: null, fund: { index: 'Nasdaq-100 Index', expensePercent: 0.18 } })
    expect(funds.nextOffset).toBeNull()
    expect(read).not.toHaveBeenCalled()
    expect(RESEARCH_SCREEN_SYMBOLS).toEqual(expect.arrayContaining(['CHKP', 'SE', 'RKLB']))
    expect(RESEARCH_SCREEN_SYMBOLS).not.toContain('SPCX')
  })
})
