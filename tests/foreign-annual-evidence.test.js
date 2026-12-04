import { describe, expect, it, vi } from 'vitest'
import { createFundamentalEvidenceHandler } from '../netlify/functions/fundamental-evidence.js'
import { createInvestmentThesesHandler } from '../netlify/functions/investment-theses.js'
import { createLongTermDecisionIntelligenceHandler } from '../netlify/functions/long-term-decision-intelligence.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { getFundamentalResearchIdentity, getSupportedFundamentalIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { assertNotProvisionalEvidence } from '../lib/research/rejectProvisionalEvidence.js'
import { seaAcquisitionFixture, seaAnnualPacket, SEA_EVALUATED_AT } from './fixtures/secSeaAnnualFixture.js'
import { checkPointAcquisitionFixture, checkPointAnnualPacket, CHECK_POINT_EVALUATED_AT } from './fixtures/secCheckPointAnnualFixture.js'

describe('foreign-issuer annual SEC evidence', () => {
  it('normalizes only USD annual 20-F and instant facts, with a separate 6-K disclosure link', () => {
    const packet = seaAnnualPacket()
    expect(packet).toMatchObject({ status: 'DEGRADED', identity: { valid: true }, issuer: { cik: '0001703399', symbol: 'SE', mic: 'XNYS' },
      reportingBasis: { taxonomy: 'us-gaap', currency: 'USD', financialPeriods: 'ANNUAL_20F_AND_INSTANT', interimDisclosures: 'METADATA_ONLY' },
      freshness: { status: 'FRESH' }, filings: { latest20F: { form: '20-F', accessionNumber: '0001140361-26-015366' }, latest6K: { form: '6-K' } } })
    expect(packet.metrics.revenue.periods).toEqual({ annual: expect.objectContaining({ value: 22_500_000_000,
      start: '2025-01-01', end: '2025-12-31', form: '20-F', unit: 'USD', sourceUrl: expect.stringContaining('/1703399/') }) })
    expect(packet.metrics.freeCashFlow.periods).toEqual({ annual: expect.objectContaining({ value: 2_400_000_000, derivation: {
      formula: 'operatingCashFlow - capitalExpenditure', inputs: {
        operatingCashFlow: expect.objectContaining({ value: 3_000_000_000 }), capitalExpenditure: expect.objectContaining({ value: 600_000_000 }),
      },
    } }) })
    expect(packet.metrics.cashAndCashEquivalents.periods.instant).toMatchObject({ value: 4_000_000_000, start: null, end: '2025-12-31' })
    expect(packet.metrics.sharesOutstanding).toBeUndefined()
    expect(packet.ratios.operatingMargin).toMatchObject({ start: '2025-01-01', end: '2025-12-31',
      unit: 'percent', form: '20-F', accessionNumber: '0001140361-26-015366', sourceUrl: packet.filings.latest20F.sourceUrl })
    expect(packet.ratios.operatingMargin.value).toBeCloseTo(1_900_000_000 / 22_500_000_000 * 100)
    expect(packet.ratios.netMargin.value).toBeCloseTo(1_500_000_000 / 22_500_000_000 * 100)
    expect(packet.ratios.freeCashFlowMargin.value).toBeCloseTo(2_400_000_000 / 22_500_000_000 * 100)
    expect(packet.ratios.debtToEquity).toBeUndefined()
    expect(packet.growth.revenue).toMatchObject({ latestEnd: '2025-12-31', priorEnd: '2024-12-31' })
    expect(() => assertNotProvisionalEvidence({ fundamentalEvidence: packet })).toThrow(/Fundamental Research/)
  })

  it('does not substitute incompatible units, invalid dates, a later 6-K or stale annual facts', () => {
    const acquisition = seaAcquisitionFixture()
    const facts = acquisition.companyFacts.data.facts['us-gaap']
    const revenue = facts.RevenueFromContractWithCustomerExcludingAssessedTax.units
    revenue.SGD = revenue.USD
    delete revenue.USD
    facts.OperatingIncomeLoss.units.USD[0].start = '2025-02-30'
    acquisition.submissions.data.filings.recent.filingDate[1] = '2027-12-27'
    const packet = seaAnnualPacket(acquisition, '2027-12-29T17:00:00Z')
    expect(packet.metrics.revenue.periods.annual).toBeNull()
    expect(packet.metrics.operatingIncome.periods.annual.end).toBe('2024-12-31')
    expect(packet.ratios).toEqual({ operatingMargin: null, netMargin: null, freeCashFlowMargin: null })
    expect(packet.issues).toContain('unit_mismatch:RevenueFromContractWithCustomerExcludingAssessedTax')
    expect(packet.issues).toContain('annual_observation_not_from_latest_20f:operatingIncome')
    expect(packet.freshness.status).toBe('STALE')
    expect(packet.filings.latest6K.filed).toBe('2027-12-27')
    expect(packet.retrievedAt).toBe(SEA_EVALUATED_AT)
    acquisition.companyFacts.data.cik = 320193
    expect(seaAnnualPacket(acquisition)).toMatchObject({ status: 'UNAVAILABLE', identity: { valid: false }, metrics: {} })
  })

  it('keeps Check Point USD annual facts and its 6-K on separate evidence paths', () => {
    const packet = checkPointAnnualPacket()
    expect(packet).toMatchObject({ status: 'DEGRADED', identity: { valid: true }, issuer: { cik: '0001015922', symbol: 'CHKP', mic: 'XNAS' },
      reportingBasis: { currency: 'USD', taxonomy: 'us-gaap', listedSecurity: 'Nasdaq-listed ordinary shares', interimDisclosures: 'METADATA_ONLY' },
      filings: { latest20F: { accessionNumber: '0001178913-26-001932', form: '20-F' },
        latest6K: { accessionNumber: '0001178913-26-004953', filed: '2026-11-02', form: '6-K' } } })
    expect(packet.metrics.revenue.periods).toEqual({ annual: expect.objectContaining({ value: 2_725_400_000, unit: 'USD',
      sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1015922/000117891326001932/zk2634942.htm' }) })
    expect(packet.metrics.dilutedEps.periods.annual).toMatchObject({ value: 9.62, unit: 'USD/shares' })
    expect(packet.metrics.freeCashFlow.periods.annual.value).toBe(1_172_800_000)
    expect(packet.ratios.operatingMargin.value).toBeCloseTo(831_100_000 / 2_725_400_000 * 100)
    expect(packet.ratios.freeCashFlowMargin).toMatchObject({ form: '20-F', sourceUrl: packet.filings.latest20F.sourceUrl,
      derivation: { formula: 'freeCashFlow / revenue' } })
    expect(packet.ratios.freeCashFlowMargin.value).toBeCloseTo(1_172_800_000 / 2_725_400_000 * 100)
    expect(packet.metrics.sharesOutstanding).toBeUndefined()
    expect(checkPointAnnualPacket(checkPointAcquisitionFixture(), '2027-06-01T17:00:00.000Z').freshness.status).toBe('AGING')
  })

  it('withholds a margin when only its numerator belongs to a prior annual period', () => {
    const acquisition = seaAcquisitionFixture()
    const income = acquisition.companyFacts.data.facts['us-gaap'].OperatingIncomeLoss.units
    income.USD = income.USD.filter((row) => row.start === '2024-01-01' || row.form === '6-K')
    const packet = seaAnnualPacket(acquisition)
    expect(packet.metrics.operatingIncome.periods.annual.end).toBe('2024-12-31')
    expect(packet.metrics.revenue.periods.annual.end).toBe('2025-12-31')
    expect(packet.ratios.operatingMargin).toBeNull()
    expect(packet.ratios.netMargin.form).toBe('20-F')
  })

  it.each([
    ['SE', seaAcquisitionFixture, SEA_EVALUATED_AT],
    ['CHKP', checkPointAcquisitionFixture, CHECK_POINT_EVALUATED_AT],
  ])('protects %s research by tenant and keeps recommendations and thesis writes outside the profile', async (symbol, fixture, evaluatedAt) => {
    const secClient = { readIssuer: vi.fn(async () => fixture()), readFilingDocument: vi.fn() }
    const service = createFundamentalEvidenceService({ secClient, clock: () => evaluatedAt })
    const options = {
      organizationMembershipRepository: { getMembership: async (_organization, userId) => ({ organizationId: 'org-atlas-local', userId, role: 'owner', status: 'active' }) },
      repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() }, env: { NODE_ENV: 'test' },
    }
    const event = { httpMethod: 'GET', headers: { authorization: 'Bearer test-session' }, queryStringParameters: { symbol, organizationId: 'org-atlas-local' } }
    const read = createFundamentalEvidenceHandler({ ...options, serviceFactory: () => service })
    expect((await read({ ...event, headers: {} })).statusCode).toBe(401)
    expect((await read({ ...event, queryStringParameters: { ...event.queryStringParameters, organizationId: 'wrong-org' } })).statusCode).toBe(403)
    expect((await read({ ...event, httpMethod: 'POST' })).statusCode).toBe(405)
    expect(secClient.readIssuer).not.toHaveBeenCalled()
    const response = await read(event)
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body).data).toMatchObject({ readOnly: true, governedTradingAuthority: false, filingDocumentEvidence: null,
      fundamentalEvidence: { symbol, filings: { latest20F: { form: '20-F' } } } })
    expect(secClient.readIssuer).toHaveBeenCalledExactlyOnceWith(getFundamentalResearchIdentity(symbol))
    expect(secClient.readFilingDocument).not.toHaveBeenCalled()
    expect(getSupportedFundamentalIdentity(symbol)).toBeNull()
    const decision = createLongTermDecisionIntelligenceHandler({ ...options, fundamentalService: service, marketDataService: { getQuote: vi.fn() } })
    expect((await decision(event)).statusCode).toBe(400)
    const thesis = createInvestmentThesesHandler({ ...options, thesisRepository: { saveReviewedVersion: vi.fn() }, fundamentalServiceFactory: () => service })
    const rejected = await thesis({ httpMethod: 'POST', headers: { ...event.headers, 'content-type': 'application/json', 'x-csrf-token': 'test-csrf' },
      body: JSON.stringify({ symbol, accountId: 'fidelity-roth-ira', organizationId: 'org-atlas-local', reviewConfirmed: true }) })
    expect(rejected.statusCode).toBe(400)
    expect(JSON.parse(rejected.body).error.code).toBe('investment_thesis_issuer_unsupported')
    expect(secClient.readIssuer).toHaveBeenCalledTimes(1)
  })
})
