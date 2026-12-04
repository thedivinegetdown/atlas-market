import { describe, expect, it, vi } from 'vitest'
import { RESEARCH_SCREEN_SYMBOLS, screenInvestmentResearch } from '../lib/discovery/investmentResearchScreen.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { createSecEdgarClient } from '../lib/research/secEdgarClient.js'
import { getInvestmentResearchSuitability, hasQualifiedCompanyValuation } from '../lib/research/investmentResearchSuitability.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'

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
