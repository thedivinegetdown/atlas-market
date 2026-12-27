import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { createMarketDataService } from '../lib/market/marketDataService.js'
import { createProviderMetadata, MARKET_DATA_CAPABILITIES } from '../lib/market/providerContract.js'
import { createMarketDataProviderRegistry } from '../lib/market/providerRegistry.js'
import { createTwelveDataClient } from '../lib/market/twelveDataClient.js'
import {
  getProviderIdentity,
  getWatchlistSecurities,
  isMarketDataBlockedSymbol,
  RESEARCH_ONLY_SECURITIES,
  WATCHLIST_ACQUISITION_LIMIT,
  WATCHLIST_GROUPS,
} from '../lib/market/longTermWatchlist.js'
import { buildProvisionalResearch } from '../lib/research/provisionalResearch.js'
import { handler as watchlistHandler } from '../netlify/functions/watchlist.js'
import { workspaceApiClient } from '../src/api/workspaceApiClient.js'
import { WatchlistPanel } from '../src/components/panels.jsx'
import { useWatchlist } from '../src/hooks/useWatchlist.js'
import { RESEARCH_NOW, researchResponse } from './helpers/provisionalResearchFixtures.js'

function response(payload) {
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => payload }
}

function quote(symbol, index = 0) {
  return {
    symbol,
    price: 10 + index,
    change: 0.1,
    changePercent: 1,
    volume: 1000,
    provenance: { provider: 'twelvedata', dataStatus: 'LIVE', observedAt: RESEARCH_NOW, fallbackUsed: false, mock: false },
  }
}

function researchFor(symbol, exchange, mic) {
  const value = researchResponse(symbol)
  Object.assign(value.researchSource.instrument, { exchange, mic })
  return value
}

let root
let container

function render(ui) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(ui))
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('long-term Watchlist V1', () => {
  it('keeps each acquisition group within the accepted budget and leaves SPCX research-only', () => {
    expect(getWatchlistSecurities(WATCHLIST_GROUPS.CORE).map((item) => item.symbol))
      .toEqual(['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'META'])
    expect(getWatchlistSecurities(WATCHLIST_GROUPS.LONG_TERM).map((item) => item.symbol))
      .toEqual(['SOUN', 'RKLB', 'BBAI', 'JOBY', 'ACHR', 'MSTR'])
    expect(getWatchlistSecurities(WATCHLIST_GROUPS.CORE)).toHaveLength(WATCHLIST_ACQUISITION_LIMIT)
    expect(getWatchlistSecurities(WATCHLIST_GROUPS.LONG_TERM)).toHaveLength(6)
    expect(RESEARCH_ONLY_SECURITIES[0]).toMatchObject({ symbol: 'SPCX', marketDataEnabled: false, providerIdentity: null })
    expect(isMarketDataBlockedSymbol('SPCX')).toBe(true)
    expect(Object.fromEntries(getWatchlistSecurities(WATCHLIST_GROUPS.LONG_TERM).map((item) => [item.symbol, item.providerIdentity])))
      .toEqual({
        SOUN: { exchange: 'NASDAQ', compatibleMics: ['XNMS'] },
        RKLB: { exchange: 'NASDAQ', compatibleMics: ['XNCM'] },
        BBAI: { exchange: 'NYSE', compatibleMics: ['XNYS'] },
        JOBY: { exchange: 'NYSE', compatibleMics: ['XNYS'] },
        ACHR: { exchange: 'NYSE', compatibleMics: ['XNYS'] },
        MSTR: { exchange: 'NASDAQ', compatibleMics: ['XNGS'] },
      })
  })

  it('serves only the selected bounded group and exposes SPCX without acquiring it', async () => {
    const result = await watchlistHandler({ httpMethod: 'GET', queryStringParameters: { group: WATCHLIST_GROUPS.LONG_TERM }, headers: {} })
    const body = JSON.parse(result.body)
    expect(result.statusCode).toBe(200)
    expect(body.data.group).toBe(WATCHLIST_GROUPS.LONG_TERM)
    expect(body.data.securities.map((item) => item.symbol)).toEqual(['SOUN', 'RKLB', 'BBAI', 'JOBY', 'ACHR', 'MSTR'])
    expect(body.data.quotes).toEqual([])
    expect(body.data.acquisition).toMatchObject({ mode: 'PASSIVE', plannedSymbols: [] })
    expect(body.data.researchOnly).toContainEqual(expect.objectContaining({ symbol: 'SPCX', marketDataEnabled: false }))
  })

  it('binds documented Nasdaq segment identities and rejects contradictory quote metadata', async () => {
    const symbols = ['SOUN', 'RKLB']
    const fetchImpl = vi.fn(async () => response({
      SOUN: { symbol: 'SOUN', exchange: 'NASDAQ', mic_code: 'XNMS', type: 'Common Stock', close: '6.25', last_quote_at: 1_793_044_800 },
      RKLB: { symbol: 'RKLB', exchange: 'NASDAQ', mic_code: 'XNYS', type: 'Common Stock', close: '52.60', last_quote_at: 1_793_044_800 },
    }))
    const result = await createTwelveDataClient({ apiKey: 'fixture-only', fetchImpl }).getQuotes(symbols, {
      quoteIdentities: Object.fromEntries(symbols.map((symbol) => [symbol, getProviderIdentity(symbol)])),
    })
    const requestUrl = new URL(fetchImpl.mock.calls[0][0])

    expect(requestUrl.searchParams.get('symbol')).toBe('SOUN:NASDAQ,RKLB:NASDAQ')
    expect(result.data).toHaveLength(1)
    expect(result.data[0]).toMatchObject({ symbol: 'SOUN', exchange: 'NASDAQ', mic: 'XNMS' })
    expect(result.identityIssues).toContainEqual({ symbol: 'RKLB', code: 'provider_identity_mismatch' })
    expect(JSON.stringify(result)).not.toContain('fixture-only')
  })

  it.each([
    ['SOUN', 'XNMS'],
    ['RKLB', 'XNCM'],
  ])('accepts provisional %s history only with its configured MIC %s', (symbol, mic) => {
    const valid = researchFor(symbol, 'NASDAQ', mic)
    const accepted = buildProvisionalResearch({ symbol, historyResponse: valid, benchmarkResponse: researchResponse('SPY'), now: RESEARCH_NOW })
    expect(accepted.history.candles).toHaveLength(259)
    expect(accepted.completion.status).toBe('UNKNOWN')
    expect(accepted.authoritativeCompletedSessionCutoff).toBeNull()

    const contradictory = structuredClone(valid)
    contradictory.researchSource.instrument.mic = 'XNGS'
    const rejected = buildProvisionalResearch({ symbol, historyResponse: contradictory, benchmarkResponse: researchResponse('SPY'), now: RESEARCH_NOW })
    expect(rejected.history.candles).toEqual([])
    expect(rejected.history.reason).toMatch(/configured security binding/)
  })

  it('blocks SPCX before any registered quote or candle provider can run', async () => {
    const calls = { quote: vi.fn(), candles: vi.fn() }
    const registry = createMarketDataProviderRegistry({ logger: { debug: vi.fn(), warn: vi.fn() } })
    registry.register({
      metadata: createProviderMetadata({ id: 'fixture', priority: 1, capabilities: [MARKET_DATA_CAPABILITIES.QUOTES, MARKET_DATA_CAPABILITIES.CANDLES] }),
      getQuote: calls.quote,
      getCandles: calls.candles,
    })
    const service = createMarketDataService({ registry, logger: { info: vi.fn(), warn: vi.fn() } })

    const quoteResult = await service.getQuote('SPCX')
    const candleResult = await service.getCandles('SPCX')
    expect(quoteResult.provenance.dataStatus).toBe('UNAVAILABLE')
    expect(candleResult).toMatchObject({ ok: false, error: { code: 'market_data_identity_unverified' } })
    expect(calls.quote).not.toHaveBeenCalled()
    expect(calls.candles).not.toHaveBeenCalled()
  })

  it.each([
    ['SOUN', 'NASDAQ', 'XNMS'],
    ['RKLB', 'NASDAQ', 'XNCM'],
    ['BBAI', 'NYSE', 'XNYS'],
    ['JOBY', 'NYSE', 'XNYS'],
    ['ACHR', 'NYSE', 'XNYS'],
    ['MSTR', 'NASDAQ', 'XNGS'],
  ])('passes the configured %s identity into direct Research candle acquisition', async (symbol, exchange, mic) => {
    const getCandles = vi.fn(async () => ({ ok: false, error: { code: 'fixture_stop' } }))
    const registry = createMarketDataProviderRegistry({ logger: { debug: vi.fn(), warn: vi.fn() } })
    registry.register({
      metadata: createProviderMetadata({ id: 'fixture', priority: 1, capabilities: [MARKET_DATA_CAPABILITIES.CANDLES] }),
      getCandles,
    })
    const service = createMarketDataService({ registry, logger: { info: vi.fn(), warn: vi.fn() } })
    await service.getCandles(symbol)
    expect(getCandles).toHaveBeenCalledWith(symbol, expect.objectContaining({
      providerIdentity: { exchange, compatibleMics: [mic] },
    }))
  })

  it('renders research classes, keeps SPCX non-navigable, and routes an eligible symbol to Research', () => {
    const openResearch = vi.fn()
    const securities = getWatchlistSecurities(WATCHLIST_GROUPS.LONG_TERM)
    render(<MemoryRouter><WatchlistPanel
      quotes={securities.map((item, index) => ({ ...quote(item.symbol, index), researchClass: item.researchClass }))}
      securities={securities}
      researchOnly={RESEARCH_ONLY_SECURITIES}
      selectedGroup={WATCHLIST_GROUPS.LONG_TERM}
      onSelectGroup={vi.fn()}
      onOpenSymbol={openResearch}
      onRefresh={vi.fn()}
    /></MemoryRouter>)

    expect(container.textContent).toContain('Speculative growth company')
    expect(container.textContent).toContain('Bitcoin-linked exposure')
    expect(container.textContent).toContain('SPCX')
    expect(container.querySelector('[aria-label="Research SPCX"]')).toBeNull()
    act(() => container.querySelector('[aria-label="Research SOUN"]').click())
    expect(openResearch).toHaveBeenCalledWith('SOUN')
  })

  it('paces core and long-term acquisitions across provider minutes without concurrent batches', async () => {
    vi.useFakeTimers()
    const core = getWatchlistSecurities(WATCHLIST_GROUPS.CORE)
    const additions = getWatchlistSecurities(WATCHLIST_GROUPS.LONG_TERM)
    vi.spyOn(workspaceApiClient, 'getWatchlist').mockImplementation(async (group) => ({
      group,
      quotes: (group === WATCHLIST_GROUPS.CORE ? core : additions).map((item, index) => quote(item.symbol, index)),
      acquisition: { plannedSymbols: getWatchlistSecurities(group).map(item => item.symbol) },
    }))
    function Probe() {
      const state = useWatchlist({ autoLoad: false, providerMinuteMs: 100 })
      return <div>
        <button type="button" onClick={state.refresh}>Acquire</button>
        <button type="button" onClick={() => state.setSelectedGroup(WATCHLIST_GROUPS.LONG_TERM)}>Long term</button>
        <span>{state.isPacing ? 'paced' : 'ready'}</span>
      </div>
    }
    render(<Probe />)
    await act(async () => { container.querySelectorAll('button')[0].click(); await Promise.resolve() })
    expect(workspaceApiClient.getWatchlist).toHaveBeenCalledWith(WATCHLIST_GROUPS.CORE, { refresh: true })
    await act(async () => { container.querySelectorAll('button')[1].click(); container.querySelectorAll('button')[0].click(); await Promise.resolve() })
    expect(workspaceApiClient.getWatchlist).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(100); await Promise.resolve() })
    await act(async () => { container.querySelectorAll('button')[0].click(); await Promise.resolve() })
    expect(workspaceApiClient.getWatchlist).toHaveBeenLastCalledWith(WATCHLIST_GROUPS.LONG_TERM, { refresh: true })
  })

  it('keeps the expanded controls contained on mobile', () => {
    const css = readFileSync('src/App.css', 'utf8')
    expect(css).toMatch(/\.watchlist-panel \.table-card\s*\{[^}]*overflow-x:\s*auto/s)
    expect(css).toMatch(/\.watchlist-groups\s*\{[^}]*flex-wrap:\s*wrap/s)
    expect(css).toMatch(/\.watchlist-research-only\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  })
})
