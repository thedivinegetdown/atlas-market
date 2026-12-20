import { describe, expect, it, vi } from 'vitest'
import { BROAD_MARKET_SYMBOLS, getBroadMarketIdentity, broadMarketSnapshotAt, broadMarketProfile } from '../lib/research/broadMarketUniverse.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { createBroadMarketScreen } from '../lib/discovery/investmentResearchScreen.js'
import { getFundamentalResearchIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { appleAcquisitionFixture, RETRIEVED_AT } from './fixtures/secAppleFundamentalFixtures.js'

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
    expect(first.candidates[0]).toMatchObject({ stage: 'RESEARCH_QUALIFIED', score: 4, valuationStatus: 'MODEL_AVAILABLE_UNEVALUATED' })
    expect(first.candidates[1]).toMatchObject({ stage: 'RESEARCH_QUALIFIED', score: 4, valuationStatus: 'UNAVAILABLE', researchRoute: null })
    expect(first.providerBudget).toMatchObject({ maxSecRequests: 4, quoteRequests: 0 })
    expect(repeated.candidates).toEqual(first.candidates)
    expect(repeated.providerBudget).toMatchObject({ cacheHits: 2, maxSecRequests: 0 })
    expect(readIssuer).toHaveBeenCalledTimes(2)
    expect(first.boundaries).toMatchObject({ researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false })
    expect(first.candidates[0]).not.toHaveProperty('recommendation')
    expect(first.candidates[0]).not.toHaveProperty('sizing')
    expect((await service.read('GOOGL')).identity.valid).toBe(false)
    expect(readIssuer).toHaveBeenCalledTimes(2)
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
    expect(broadMarketProfile('6798')).toBe('SPECIALIZED_FINANCIAL')
    expect(broadMarketProfile('4911')).toBe('REGULATED_UTILITY')
    expect(broadMarketProfile(null)).toBe('UNCLASSIFIED')
    const stale = await createBroadMarketScreen({ fundamentalService: service, clock: () => '2027-02-01T12:00:00Z' })(0)
    expect(stale).toMatchObject({ status: 'REFRESH_REQUIRED', candidates: [], nextOffset: null })
    expect(readIssuer).toHaveBeenCalledTimes(2)
    const restricted = await screen(5)
    expect(restricted.candidates[0]).toMatchObject({ symbol: 'SPCX', score: null })
    expect(readIssuer.mock.calls.map(([identity]) => identity.symbol)).not.toContain('SPCX')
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
