import { describe, expect, it, vi } from 'vitest'
import { createInvestmentDiscoveryCycle, summarizeDiscoveryCycle, nextDiscoveryBatch } from '../lib/discovery/investmentDiscoveryCycle.js'
import { DISCOVERY_CYCLE_TARGETS, DISCOVERY_CYCLE_SEC_BUDGET, DISCOVERY_PAGE_DELAY_MS, RESEARCH_SCREEN_SYMBOLS } from '../lib/discovery/researchUniverse.js'
import { BROAD_MARKET_SYMBOLS, broadMarketSnapshotAt } from '../lib/research/broadMarketUniverse.js'
import { createBroadMarketScreen, screenInvestmentResearch } from '../lib/discovery/investmentResearchScreen.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { appleAcquisitionFixture, RETRIEVED_AT } from './fixtures/secAppleFundamentalFixtures.js'

const START = Date.parse('2026-12-20T12:00:00Z')
const BOUNDARIES = { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }

function fixturePage(offset, universe, limit, now = START) {
  const symbols = universe === 'top100' ? BROAD_MARKET_SYMBOLS : RESEARCH_SCREEN_SYMBOLS
  const candidates = symbols.slice(offset, offset + limit).map((symbol, index) => ({ symbol, issuer: 'Synthetic fixture issuer', stage: 'RESEARCH_QUALIFIED',
    quality: 'MEETS_INITIAL_CRITERIA', sourceUrl: 'https://www.sec.gov/Archives/fixture', reasons: [], suitability: { label: 'Fixture operating company' }, riskSignals: [],
    ...(universe === 'top100' ? { sourceRank: offset + index + 1, score: 4, comparisonIndustry: '35', cashExpenditureBasis: 'PPE_CASH_PURCHASES' } : {}),
    expiresAt: new Date(now + 3_600_000).toISOString(), evidenceReusableUntil: new Date(now + 3_600_000).toISOString(), valuationStatus: 'UNAVAILABLE' }))
  return { universe, offset, status: 'COMPLETE', candidates, universeSize: symbols.length,
    nextOffset: offset + candidates.length < symbols.length ? offset + candidates.length : null,
    ...(universe === 'top100' ? { snapshot: broadMarketSnapshotAt(new Date(now).toISOString()) } : {}), generatedAt: new Date(now).toISOString(),
    providerBudget: { maxSecRequests: candidates.filter(c => !['VTI', 'QQQ'].includes(c.symbol)).length * 2, quoteRequests: 0 }, boundaries: BOUNDARIES }
}

function memoryStorage() { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) } }
function settle(controller, predicate) {
  if (predicate(controller.getSnapshot())) return Promise.resolve(controller.getSnapshot())
  return new Promise(resolve => { const unsubscribe = controller.subscribe(() => { const state = controller.getSnapshot(); if (predicate(state)) { unsubscribe(); resolve(state) } }) })
}
function terminal(controller) { return settle(controller, state => !state.inFlight && !state.workerActive && ['COMPLETE', 'PAUSED', 'BLOCKED', 'CANCELLED'].includes(state.status)) }
function harness(requestPage, extra = {}) {
  let time = START
  const wait = vi.fn(async ms => { time += ms })
  const controller = createInvestmentDiscoveryCycle({ identityKey: 'org-a:owner-a', requestPage, storage: memoryStorage(), now: () => time, wait, ...extra })
  return { controller, wait, advance: ms => { time += ms } }
}

// Deliberately synthetic issuer identity and aligned filing dates. The same
// source-shaped financial observations exercise the real normalization pipeline.
function acquisition(identity, now) {
  const shift = now - Date.parse(RETRIEVED_AT)
  const source = JSON.parse(JSON.stringify(appleAcquisitionFixture()), (_key, value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value)) return value
    const shifted = new Date(Date.parse(value) + shift).toISOString()
    return value.length === 10 ? shifted.slice(0, 10) : shifted
  })
  Object.assign(source.submissions.data, { cik: identity.cik, name: identity.issuer, tickers: identity.tickers, exchanges: [identity.exchange], sic: '3571' })
  Object.assign(source.companyFacts.data, { cik: Number(identity.cik), entityName: identity.issuer })
  return JSON.parse(JSON.stringify(source).replaceAll('0000320193', identity.cik))
}

describe('Owner-initiated complete discovery', () => {
  it('runs the actual screening services over 100 snapshot rows and ten supplemental securities without duplicate issuer acquisition', async () => {
    let time = START
    const clock = () => new Date(time).toISOString()
    const readIssuer = vi.fn(async identity => acquisition(identity, time))
    const service = createFundamentalEvidenceService({ secClient: { readIssuer }, clock })
    const broad = createBroadMarketScreen({ fundamentalService: service, clock })
    const requestPage = vi.fn((offset, universe, limit) => universe === 'top100' ? broad(offset, limit) : screenInvestmentResearch({ offset, limit, fundamentalService: service, now: clock(), clock }))
    const wait = vi.fn(async ms => { time += ms })
    const controller = createInvestmentDiscoveryCycle({ identityKey: 'org-a:owner-a', requestPage, now: () => time, wait })
    expect(controller.start()).toBe(true)
    expect(controller.start()).toBe(false)
    const state = await terminal(controller)
    expect(state.status).toBe('COMPLETE')
    expect(state.checked).toHaveLength(110)
    expect(state.results.top100.candidates).toHaveLength(100)
    expect(state.results.registered.candidates).toHaveLength(10)
    expect(new Set(state.checked).size).toBe(110)
    expect(new Set(readIssuer.mock.calls.map(([id]) => id.cik)).size).toBe(readIssuer.mock.calls.length)
    expect(state.reservedSec).toBe(216)
    expect(state.reportedSecCeiling).toBeLessThanOrEqual(state.reservedSec)
    expect(state.pages).toBe(55)
    expect(wait).toHaveBeenCalledTimes(54)
    expect(wait).toHaveBeenCalledWith(DISCOVERY_PAGE_DELAY_MS)
    expect(state.results.top100.candidates.find(c => c.symbol === 'SPCX')).toMatchObject({ stage: 'SCREENED', score: null, valuationStatus: 'UNAVAILABLE' })
    expect(summarizeDiscoveryCycle(state, time)).toMatchObject({ total: 110, broadScreened: 100, screened: 110 })
    expect(state.results.top100.boundaries).toMatchObject({ recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' })
  })

  it('resumes only the missing offset after a partial rate-limited batch, preserving budget and cooldown', async () => {
    let calls = 0
    const requestPage = vi.fn(async (offset, universe, limit) => {
      const page = fixturePage(offset, universe, limit)
      if (++calls === 1) return { ...page, status: 'PROVIDER_PAUSED', candidates: page.candidates.slice(0, 1), nextOffset: 1, retryAfterSeconds: 120 }
      return page
    })
    const { controller, advance } = harness(requestPage)
    controller.start()
    const paused = await terminal(controller)
    expect(paused).toMatchObject({ status: 'PAUSED', checked: ['AAPL'], reservedSec: 4, retryAt: START + 120_000 })
    expect(controller.resume()).toBe(false)
    expect(requestPage).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    advance(120_001)
    expect(controller.resume()).toBe(true)
    const complete = await terminal(controller)
    expect(complete.status).toBe('COMPLETE')
    expect(requestPage.mock.calls[1]).toEqual([1, 'top100', 2])
    expect(complete.checked).toHaveLength(110)
    expect(complete.reservedSec).toBeLessThanOrEqual(DISCOVERY_CYCLE_SEC_BUDGET)
  })

  it('pauses and cancels without dispatching another page, preserving completed in-flight evidence', async () => {
    let resolve
    const requestPage = vi.fn(() => new Promise(r => { resolve = r }))
    const { controller } = harness(requestPage)
    controller.start()
    controller.pause()
    expect(controller.getSnapshot().status).toBe('PAUSED')
    expect(controller.resume()).toBe(false)
    controller.cancel()
    resolve(fixturePage(0, 'top100', 2))
    const result = await terminal(controller)
    expect(result).toMatchObject({ status: 'CANCELLED', checked: ['AAPL', 'GOOGL'], reservedSec: 4 })
    expect(requestPage).toHaveBeenCalledOnce()
  })

  it('reuses fresh evidence in a new cycle and skips a reusable adjacent row', async () => {
    const requestPage = vi.fn(async (...args) => fixturePage(...args))
    const { controller } = harness(requestPage)
    controller.start({ results: { top100: fixturePage(1, 'top100', 1) } })
    const complete = await terminal(controller)
    expect(requestPage.mock.calls[0]).toEqual([0, 'top100', 1])
    expect(requestPage.mock.calls.some(([offset, universe]) => offset === 1 && universe === 'top100')).toBe(false)
    expect(complete.checked).toHaveLength(110)
    await Promise.resolve()
    requestPage.mockClear()
    expect(controller.start()).toBe(true)
    expect((await terminal(controller)).pages).toBe(0)
    expect(requestPage).not.toHaveBeenCalled()
  })

  it('restores interrupted reservations for the same identity and discards another identity’s progress', () => {
    const storage = memoryStorage()
    const requestPage = vi.fn(() => new Promise(() => {}))
    const first = createInvestmentDiscoveryCycle({ identityKey: 'org-a:owner-a', requestPage, storage, now: () => START })
    first.start()
    expect(first.getSnapshot()).toMatchObject({ inFlight: true, reservedSec: 4, pages: 1 })
    first.dispose()
    const restored = createInvestmentDiscoveryCycle({ identityKey: 'org-a:owner-a', requestPage, storage, now: () => START + 1 })
    expect(restored.getSnapshot()).toMatchObject({ status: 'PAUSED', inFlight: false, reservedSec: 4, pages: 1 })
    expect(restored.resume()).toBe(false)
    const other = createInvestmentDiscoveryCycle({ identityKey: 'org-b:owner-a', requestPage, storage, now: () => START + 1 })
    expect(other.getSnapshot()).toMatchObject({ status: 'IDLE', pages: 0, checked: [] })
    expect(requestPage).toHaveBeenCalledOnce()
  })

  it.each([
    page => { page.candidates[0].symbol = 'SPCX' },
    page => { page.boundaries = { ...page.boundaries, governedTradingAuthority: true } },
    page => { page.providerBudget.quoteRequests = 1 },
    page => { page.providerBudget.maxSecRequests = 6 },
    page => { page.candidates.pop() },
  ])('pauses on unverifiable page identity, security, completeness or budget', async mutate => {
    const requestPage = vi.fn(async (...args) => { const page = fixturePage(...args); mutate(page); return page })
    const { controller } = harness(requestPage)
    controller.start()
    expect(await terminal(controller)).toMatchObject({ status: 'PAUSED', checked: [], reservedSec: 4 })
    expect(requestPage).toHaveBeenCalledOnce()
  })

  it('does not start against an expired universe snapshot', () => {
    const requestPage = vi.fn()
    const controller = createInvestmentDiscoveryCycle({ identityKey: 'org-a:owner-a', requestPage, now: () => Date.parse('2027-02-01T12:00:00Z') })
    expect(controller.start()).toBe(false)
    expect(controller.getSnapshot().status).toBe('BLOCKED')
    expect(requestPage).not.toHaveBeenCalled()
  })

  it('plans a bounded supplemental page without reacquiring overlapping registered issuers', () => {
    const checked = DISCOVERY_CYCLE_TARGETS.filter(t => t.universe === 'top100').map(t => t.symbol)
    expect(nextDiscoveryBatch(checked)).toMatchObject({ universe: 'registered', offset: 3, limit: 2, targets: [{ symbol: 'SOUN' }, { symbol: 'RKLB' }] })
  })

  it('never refunds failed reservations or exceeds the cycle ceiling after repeated explicit resumes', async () => {
    const requestPage = vi.fn(async () => { throw new Error('unavailable') })
    const { controller, advance } = harness(requestPage)
    controller.start()
    let result = await terminal(controller)
    while (result.status === 'PAUSED') {
      advance(60_001)
      expect(controller.resume()).toBe(true)
      result = await terminal(controller)
    }
    expect(result).toMatchObject({ status: 'BLOCKED', reservedSec: DISCOVERY_CYCLE_SEC_BUDGET, checked: [] })
    expect(requestPage).toHaveBeenCalledTimes(DISCOVERY_CYCLE_SEC_BUDGET / 4)
  })

  it('reports a material change only for comparable newer disclosed periods and excludes expired evidence from qualification', async () => {
    const earlier = fixturePage(0, 'top100', 1)
    earlier.candidates[0].metrics = { operatingMargin: { value: 10, unit: 'percent', start: '2024-10-01', end: '2025-09-30', sourceUrl: 'https://www.sec.gov/Archives/earlier' } }
    earlier.candidates[0].evidenceReusableUntil = new Date(START - 1).toISOString()
    const requestPage = vi.fn(async (...args) => {
      const page = fixturePage(...args)
      if (page.offset === 0 && page.universe === 'top100') {
        page.candidates[0].metrics = { operatingMargin: { value: 16, unit: 'percent', start: '2025-10-01', end: '2026-09-30', sourceUrl: 'https://www.sec.gov/Archives/newer' } }
        page.candidates[0].expiresAt = new Date(START + 1).toISOString()
      }
      return page
    })
    const { controller } = harness(requestPage)
    controller.start({ results: { top100: earlier } })
    const result = await terminal(controller)
    expect(result.changes).toMatchObject([{ symbol: 'AAPL', metric: 'operatingMargin', previous: { value: 10 }, current: { value: 16 } }])
    expect(summarizeDiscoveryCycle(result, START + 2)).toMatchObject({ screened: 110, researchQualified: 109, expiredOrUnavailable: 1 })
  })
})
