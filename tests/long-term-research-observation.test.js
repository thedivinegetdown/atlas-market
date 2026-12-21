import { describe, expect, it, vi } from 'vitest'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { createLongTermRecommendationRecordsHandler } from '../netlify/functions/long-term-recommendation-records.js'
import { buildLongTermForwardObservation, summarizeResearchHorizons, summarizeLongTermForwardPrices } from '../lib/intelligence/longTermRecommendationBenchmark.js'
import { compareResearchObservations, snapshotResearchCandidate } from '../lib/intelligence/researchObservationService.js'
import { RESEARCH_OBSERVATION_ACCOUNT, RESEARCH_OBSERVATION_DOMAIN, RESEARCH_OBSERVATION_VERSION, RESEARCH_OBSERVATION_BOUNDARIES } from '../lib/intelligence/researchObservationContract.js'
import { appleAcquisitionFixture, RETRIEVED_AT } from './fixtures/secAppleFundamentalFixtures.js'

const NOW = '2026-12-20T12:00:00.000Z'
const LATER = '2026-12-28T12:00:00.000Z'
const scope = { accountId: RESEARCH_OBSERVATION_ACCOUNT, decisionDomain: RESEARCH_OBSERVATION_DOMAIN }
const recordId = 'long-term-research-0123456789abcdef0123456789abcdef'
const mark = (symbol, value, asOf = NOW) => ({ symbol, value, asOf, source: 'fixture-provider', dataStatus: 'LIVE', currency: 'USD', mic: symbol === 'VTI' ? 'ARCX' : 'XNAS' })
function request(method, input, headers = {}) {
  return { httpMethod: method, headers: { authorization: 'Bearer fixture-token', ...(method === 'POST' ? { 'x-csrf-token': 'test-csrf', 'content-type': 'application/json' } : {}), ...headers },
    ...(method === 'GET' ? { queryStringParameters: { view: 'research', organizationId: 'org-a', symbol: 'AAPL', ...input } }
      : { body: JSON.stringify({ view: 'research', organizationId: 'org-a', symbol: 'AAPL', ...input }) }) }
}
function evidence(price = mark('AAPL', 100)) {
  return { ...scope, version: RESEARCH_OBSERVATION_VERSION, eligibility: 'RESEARCH_QUALIFIED', symbol: 'AAPL',
    observedAt: NOW, sources: { price }, benchmark: { status: 'CAPTURED_AT_SAVE_REVIEW', mark: mark('VTI', 200) },
    boundaries: RESEARCH_OBSERVATION_BOUNDARIES }
}
function configuration({ role = 'owner', withPrice = true, corporateActionEvidenceReader } = {}) {
  let now = NOW
  let record
  const observations = []
  const readIssuer = vi.fn(async () => {
    const shift = Date.parse(now) - Date.parse(RETRIEVED_AT)
    const data = JSON.parse(JSON.stringify(appleAcquisitionFixture()), (_key, value) => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value)) return value
      const shifted = new Date(Date.parse(value) + shift).toISOString()
      return value.length === 10 ? shifted.slice(0, 10) : shifted
    })
    data.submissions.data.sic = '3571'
    data.submissions.data.exchanges = ['Nasdaq']
    return data
  })
  const fundamentalService = createFundamentalEvidenceService({ secClient: { readIssuer }, clock: () => now })
  const getQuote = vi.fn(async symbol => withPrice ? { symbol, price: symbol === 'VTI' ? (now === NOW ? 200 : 210) : (now === NOW ? 100 : 120),
    instrumentIdentity: { mic: symbol === 'VTI' ? 'ARCX' : 'XNAS', currency: 'USD' },
    provenance: { provider: 'fixture-provider', dataStatus: 'LIVE', observedAt: now, fallbackUsed: false } } : null)
  const records = {
    listResearchBaselines: vi.fn(async () => record ? [record] : []),
    listHistory: vi.fn(async () => record ? [record] : []),
    findReviewed: vi.fn(async ({ recordId: id }) => id === record?.id ? record : null),
    saveResearchBaseline: vi.fn(async ({ evidence: original, reviewedAt }) => {
      record = { id: recordId, payload: { ...scope, symbol: 'AAPL', reviewedAt, evidence: original } }
      return { record, idempotent: false }
    }),
    listObservations: vi.fn(async () => observations),
    saveObservation: vi.fn(async ({ observation }) => {
      const saved = { id: 'sample', payload: { ...scope, recordId, symbol: 'AAPL', observation, observationDate: now.slice(0, 10) } }
      observations.unshift(saved)
      return { record: saved, idempotent: false }
    }),
  }
  const accountContextRepository = { getLatest: vi.fn() }
  const decisionComposer = vi.fn()
  const handler = createLongTermRecommendationRecordsHandler({ fundamentalService, marketDataService: { getQuote },
    recommendationRepository: records, thesisRepository: { listVersionHistory: async () => [] },
    accountContextRepository, decisionComposer, corporateActionEvidenceReader, clock: () => now, env: { NODE_ENV: 'test' },
    authorizationService: { assert: () => ({ allowed: true }) },
    organizationMembershipRepository: { getMembership: async (_, userId) => ({ organizationId: 'org-a', userId, role, status: 'active' }) },
    repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() } })
  return { handler, readIssuer, getQuote, records, accountContextRepository, decisionComposer, advance: value => { now = value } }
}
const data = response => JSON.parse(response.body).data

describe('research-only investment observation', () => {
  it('captures a fresh SEC-shaped baseline and aligned later price evidence without portfolio reads', async () => {
    const c = configuration()
    const first = await c.handler(request('POST', { operation: 'start', reviewConfirmed: true }))
    expect(first.statusCode).toBe(200)
    const original = data(first).savedRecord
    expect(original.payload.evidence).toMatchObject({ ...scope, eligibility: 'RESEARCH_QUALIFIED', research: { valuationStatus: 'VALUATION_QUALIFIED' },
      sources: { price: mark('AAPL', 100) }, benchmark: { mark: mark('VTI', 200) }, boundaries: RESEARCH_OBSERVATION_BOUNDARIES })
    expect(original.payload.evidence.research.valuationSummary.assumptions.scenarios).toHaveProperty('base')
    expect((await c.handler(request('POST', { operation: 'observe', recordId, observationConfirmed: true }))).statusCode).toBe(409)
    const repeated = await c.handler(request('POST', { operation: 'start', reviewConfirmed: true }))
    expect(data(repeated).idempotent).toBe(true)
    expect(c.readIssuer).toHaveBeenCalledTimes(1)
    c.advance(LATER)
    const next = await c.handler(request('POST', { operation: 'observe', recordId, observationConfirmed: true }))
    expect(next.statusCode).toBe(200)
    const sample = data(next).observation
    expect(sample).toMatchObject({ status: 'COMPARISON_AVAILABLE', researchOnly: true, decisionAction: null })
    expect(sample.targetReturnPercent).toBeCloseTo(20)
    expect(sample.benchmarkReturnPercent).toBeCloseTo(5)
    expect(sample.relativeReturnPoints).toBeCloseTo(15)
    const later = await c.handler(request('GET', { recordId }))
    const rows = data(later).observations
    expect(summarizeResearchHorizons(original, rows)[0]).toMatchObject({ days: 7, elapsedDays: 8, asOf: LATER, totalReturnPercent: null })
    expect(summarizeResearchHorizons(original, rows)[1].targetReturnPercent).toBeNull()
    expect(summarizeLongTermForwardPrices(original, rows).sampledDrawdownPercent).toBeNull()
    expect(data(await c.handler(request('POST', { operation: 'observe', recordId, observationConfirmed: true }))).idempotent).toBe(true)
    expect(c.getQuote).toHaveBeenCalledTimes(4)
    const index = { ...request('GET', {}), queryStringParameters: { organizationId: 'org-a', view: 'research' } }
    expect(data(await c.handler(index)).records).toEqual([original])
    expect(c.accountContextRepository.getLatest).not.toHaveBeenCalled()
    expect(c.decisionComposer).not.toHaveBeenCalled()
  })

  it('reconciles cash distributions and benchmark total return only with complete point-in-time action evidence', async () => {
    const reader = async ({ periods, observedAt }) => Object.fromEntries(periods.map(({ symbol, initial, terminal }) => [symbol, {
      symbol, mic: terminal.mic, currency: 'USD', quoteSource: terminal.source, quoteBasis: 'UNADJUSTED_PRICE', complete: true,
      coveredFrom: initial.asOf, coveredThrough: terminal.asOf, retrievedAt: observedAt, source: 'fixture action ledger', reference: 'dated evidence',
      events: [{ id: symbol + '-dividend', reference: 'fixture distribution', kind: 'CASH_DISTRIBUTION', currency: 'USD',
        value: symbol === 'AAPL' ? 2 : 4, effectiveAt: '2026-12-25T12:00:00Z', availableAt: '2026-12-24T12:00:00Z' }],
    }]))
    const c = configuration({ corporateActionEvidenceReader: reader })
    const original = data(await c.handler(request('POST', { operation: 'start', reviewConfirmed: true }))).savedRecord
    c.advance(LATER)
    const sample = data(await c.handler(request('POST', { operation: 'observe', recordId, observationConfirmed: true }))).savedObservation
    const summary = summarizeLongTermForwardPrices(original, [sample])
    expect(summary.cashInclusive.targetReturnPercent).toBeCloseTo(22)
    expect(summary.cashInclusive.benchmarkReturnPercent).toBeCloseTo(7)
    expect(summary.cashInclusive.relativeReturnPoints).toBeCloseTo(15)
    expect(summarizeResearchHorizons(original, [sample])[0].totalReturnPercent).toBeCloseTo(22)
    const tampered = structuredClone(sample)
    tampered.payload.observation.performance.target.evidence.events[0].availableAt = '2026-12-29T12:00:00Z'
    expect(summarizeLongTermForwardPrices(original, [tampered]).cashInclusive).toBeNull()
  })

  it('never backfills absent starting price and still records later financial research', async () => {
    const c = configuration({ withPrice: false })
    const first = data(await c.handler(request('POST', { operation: 'start', reviewConfirmed: true })))
    expect(first.savedRecord.payload.evidence.sources.price).toBeNull()
    c.advance(LATER)
    const actual = await c.handler(request('POST', { operation: 'observe', recordId, observationConfirmed: true }))
    expect(data(actual).observation).toMatchObject({ status: 'RESEARCH_EVIDENCE_ONLY', researchOnly: true, targetReturnPercent: null })
    expect(c.getQuote).toHaveBeenCalledTimes(1)
    expect(summarizeLongTermForwardPrices(first.savedRecord, [data(actual).savedObservation]).targetCount).toBe(0)
  })

  it('requires authentication, matching tenant, Owner confirmation and server-generated evidence', async () => {
    const c = configuration()
    const get = request('GET', {})
    expect((await c.handler({ ...get, headers: {} })).statusCode).toBe(401)
    expect((await c.handler(request('GET', { organizationId: 'org-other' }))).statusCode).toBe(403)
    expect((await c.handler(request('POST', { operation: 'start' }))).statusCode).toBe(400)
    expect((await c.handler(request('POST', { operation: 'start', reviewConfirmed: true, observedAt: NOW }))).statusCode).toBe(400)
    expect((await c.handler(request('POST', { operation: 'start', reviewConfirmed: true, accountId: 'fidelity-roth-ira' }))).statusCode).toBe(400)
    expect((await c.handler(request('GET', { recordId: 'long-term-recommendation-0123456789abcdef0123456789abcdef' }))).statusCode).toBe(400)
    expect((await c.handler(request('POST', { operation: 'start', reviewConfirmed: true, symbol: 'SPCX' }))).statusCode).toBe(400)
    expect((await c.handler(request('POST', { operation: 'start', reviewConfirmed: true }, { 'x-csrf-token': '' }))).statusCode).toBe(403)
    const member = configuration({ role: 'viewer' })
    expect((await member.handler(request('POST', { operation: 'start', reviewConfirmed: true }))).statusCode).toBe(403)
    expect(c.readIssuer).not.toHaveBeenCalled()
    expect(c.records.saveResearchBaseline).not.toHaveBeenCalled()
  })

  it('rejects lookahead, stale and mismatched comparison evidence and unsupported market marks', () => {
    const initial = evidence()
    const aligned = buildLongTermForwardObservation({ evidence: initial, targetMark: mark('AAPL', 120, LATER), benchmarkMark: mark('VTI', 210, LATER), observedAt: LATER })
    expect(aligned.status).toBe('COMPARISON_AVAILABLE')
    for (const targetMark of [mark('AAPL', 120, NOW), { ...mark('AAPL', 120, LATER), mic: 'XNYS' },
      { ...mark('AAPL', 120, LATER), source: 'other' }, mark('AAPL', 120, '2026-12-29T12:00:00.000Z')]) {
      expect(buildLongTermForwardObservation({ evidence: initial, targetMark, observedAt: LATER }).status).toBe('INSUFFICIENT_EVIDENCE')
    }
    expect(buildLongTermForwardObservation({ evidence: initial, targetMark: mark('AAPL', 120, LATER), benchmarkMark: mark('VTI', 210, NOW), observedAt: LATER }).status).toBe('TARGET_ONLY')
    expect(buildLongTermForwardObservation({ evidence: evidence(null), targetMark: mark('AAPL', 120, LATER), observedAt: LATER }).status).toBe('INSUFFICIENT_EVIDENCE')
  })

  it('reports only compatible newer financial changes and fails closed on expired evidence', () => {
    const sourceUrl = 'https://www.sec.gov/fixture'
    const before = { symbol: 'AAPL', stage: 'RESEARCH_QUALIFIED', comparisonIndustry: '35', cashExpenditureBasis: 'PPE',
      metrics: { operatingMargin: { start: '2024-01-01', end: '2024-12-31', value: 20, unit: 'percent', sourceUrl } } }
    const after = { ...before, sourceUrl, retrievedAt: LATER, freshness: 'FRESH', asOf: '2025-12-31', expiresAt: '2026-12-29T12:00:00Z',
      metrics: { operatingMargin: { start: '2025-01-01', end: '2025-12-31', value: 10, unit: 'percent', sourceUrl } } }
    expect(compareResearchObservations(before, after, LATER).financialChanges[0].direction).toBe('DETERIORATED')
    expect(compareResearchObservations(before, { ...after, cashExpenditureBasis: 'OTHER' }, LATER).financialChanges).toEqual([])
    expect(compareResearchObservations(before, { ...after, metrics: before.metrics }, LATER).financialChanges).toEqual([])
    expect(snapshotResearchCandidate(after, '2026-12-30T12:00:00Z')).toMatchObject({ stage: 'SCREENED', metrics: null, valuationSummary: null })
    const priorValuation = { assumptionProfileVersion: 'profile-v1', method: 'DCF', periodEnd: '2024-12-31', range: { base: 100, unit: 'USD/share' } }
    const updatedValuation = { ...priorValuation, periodEnd: '2025-12-31', range: { base: 110, unit: 'USD/share' } }
    const priorThesis = { contentFingerprint: 'prior', reviewedAt: NOW }
    const updatedThesis = { contentFingerprint: 'updated', reviewedAt: LATER }
    const earlier = { ...before, valuationSummary: priorValuation, thesis: priorThesis }
    const later = { ...after, valuationSummary: updatedValuation, thesis: updatedThesis }
    expect(compareResearchObservations(earlier, later, LATER)).toMatchObject({ valuationChange: { baseChange: 10 }, thesisChange: { current: updatedThesis } })
    expect(compareResearchObservations(earlier, { ...later, valuationSummary: { ...updatedValuation, assumptionProfileVersion: 'profile-v2' }, thesis: priorThesis }, LATER))
      .toMatchObject({ valuationChange: null, thesisChange: null })
  })
})
