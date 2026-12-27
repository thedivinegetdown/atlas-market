import cyclicalAcquisition from './fixtures/secCyclicalValuationFixture.json' with { type: 'json' }
import { InvestmentScreenEvidence } from '../src/components/InvestmentScreenEvidence.jsx'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { InvestmentOpportunityBriefing } from '../src/components/InvestmentOpportunityBriefing.jsx'
import { MarketSessionContext, useMarketSession } from '../src/state/marketSessionState.js'
import { MarketSessionProvider } from '../src/state/MarketSessionProvider.jsx'
import { createBroadMarketScreen } from '../lib/discovery/investmentResearchScreen.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { BROAD_MARKET_SYMBOLS } from '../lib/research/broadMarketUniverse.js'
import { COMPARISON_FIXTURE_NOW as NOW, sourceWithCompensation } from './fixtures/comparativeResearchFixtures.js'
import { workspaceApiClient } from '../src/api/workspaceApiClient.js'

function ResearchLink({ to, children }) { return <a href={to}>{children}</a> }
async function screeningResults() {
  const readIssuer = vi.fn(async identity => sourceWithCompensation(identity.symbol, identity.symbol === 'GOOGL' ? '7370' : '3571'))
  const service = createFundamentalEvidenceService({ secClient: { readIssuer }, clock: () => NOW })
  const screen = createBroadMarketScreen({ fundamentalService: service, clock: () => NOW })
  const pages = []
  for (const symbol of ['AAPL', 'DELL', 'GOOGL']) pages.push(await screen(BROAD_MARKET_SYMBOLS.indexOf(symbol), 1))
  return { top100: { ...pages[0], candidates: pages.flatMap(page => page.candidates) } }
}

describe('comparative research Owner presentation', () => {
  let container
  let root
  afterEach(async () => {
    if (root) await act(async () => root.unmount())
    container?.remove()
    root = null
    container = null
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  async function render(ui) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    if (!root) {
      container = document.createElement('div')
      document.body.append(container)
      root = createRoot(container)
    }
    await act(async () => root.render(ui))
  }
  it('presents ranked peers side by side, switches to incompatible research and withdraws expired prices without acquisition', async () => {
    const results = await screeningResults()
    vi.useFakeTimers()
    vi.setSystemTime(new Date(NOW))
    const base = results.top100.candidates[0].valuationSummary.range.base
    const quote = { symbol: 'AAPL', price: base * 0.7, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
      provenance: { provider: 'fixture', dataStatus: 'LIVE', observedAt: NOW, sourceObservedAt: NOW, receivedAt: NOW,
        sourceTimestampStatus: 'VALID', fallbackUsed: false, mock: false, delayed: false } }
    const snapshot = { quotes: [quote] }
    const context = { readWatchlist: () => snapshot, readComparisonDisclosures: () => ({}) }
    const screenRequest = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch')
    const accounts = vi.spyOn(workspaceApiClient, 'getInvestmentAccountContext')
    await render(<MarketSessionContext.Provider value={context}><InvestmentOpportunityBriefing results={results} ResearchLink={ResearchLink} /></MarketSessionContext.Provider>)
    const panel = container.querySelector('[aria-label="Comparative investment research"]')
    const shortlist = container.querySelector('[aria-label="Long-term investment shortlist"]')
    expect(shortlist.textContent).toContain('Attractive valuation (1)')
    expect(shortlist.textContent).toContain('Base margin of safety 30%')
    expect(shortlist.querySelector('a[href="/portfolio#contribution-planner"]')).toBeTruthy()
    expect(panel.querySelectorAll('.investment-briefing-card')).toHaveLength(2)
    expect(panel.textContent).toContain('The selected peers have equal initial financial priority')
    expect(panel.textContent).toContain('Potential undervaluation')
    expect(panel.textContent).toContain('Share-based compensation')
    expect(panel.textContent).toContain('ROIC unavailable')
    expect(panel.textContent).toContain('Competitive advantages and long-term growth opportunities remain unassessed')
    expect(panel.querySelector('a[href="/research/AAPL"]')).not.toBeNull()
    const second = [...panel.querySelectorAll('select')][1]
    await act(async () => { second.value = 'GOOGL'; second.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(panel.textContent).toContain('Relative financial priority withheld')
    expect(panel.textContent).toContain('GOOGL')
    expect(panel.textContent).toContain('Qualified valuation range unavailable')
    await act(async () => vi.advanceTimersByTime(91_000))
    expect(panel.textContent).not.toContain('Potential undervaluation')
    expect(panel.textContent).toContain('Price-relative conclusions withheld')
    expect(shortlist.textContent).not.toContain('Attractive valuation (1)')
    expect(shortlist.textContent).toContain('Dated price comparisons')
    expect(screenRequest).not.toHaveBeenCalled()
    expect(accounts).not.toHaveBeenCalled()
  })

  it('shows two genuine issuer scenario sets and withdraws expired conditional references', async () => {
    const now = '2026-12-22T03:00:00.000Z'
    const clock = () => now
    const service = createFundamentalEvidenceService({ secClient: { readIssuer: async identity => cyclicalAcquisition[identity.tickers[0]] }, clock })
    const screen = createBroadMarketScreen({ fundamentalService: service, clock })
    const pages = await Promise.all(['AMAT','TXN'].map(symbol => screen(BROAD_MARKET_SYMBOLS.indexOf(symbol), 1)))
    const results = { top100: { ...pages[0], candidates: pages.flatMap(page => page.candidates) } }
    vi.useFakeTimers()
    vi.setSystemTime(new Date(now))
    const appliedValue = results.top100.candidates[0].valuationSummary.range.base
    const quotes = [{ symbol: 'AMAT', price: appliedValue * .8, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
      provenance: { dataStatus: 'LIVE', provider: 'fixture', observedAt: now, mock: false, delayed: false, fallbackUsed: false } }]
    const context = { readWatchlist: () => ({ quotes }), readComparisonDisclosures: () => ({}) }
    const quoteRequest = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch')
    await render(<MarketSessionContext.Provider value={context}><InvestmentOpportunityBriefing results={results} ResearchLink={ResearchLink} /></MarketSessionContext.Provider>)
    expect(container.textContent).toContain('2 valuation-qualified')
    expect(container.textContent).toContain('Valuation scenarios, assumptions and downside')
    expect(container.textContent).toContain('Terminal value contribution')
    expect(container.textContent).toContain('Conditional 25%')
    expect(container.textContent).toContain('Price-relative')
    const shortlist = container.querySelector('[aria-label="Long-term investment shortlist"]')
    expect(shortlist.textContent).toContain('Approaching attractive valuation (1)')
    expect(shortlist.textContent).toContain('Decline to entry 6.25%')
    expect(shortlist.textContent).toContain('No candidate in the current shortlist qualifies as attractive')
    expect(container.querySelector('a[href="/research/AMAT?view=financial-screen"]')).toBeTruthy()
    expect(quoteRequest).not.toHaveBeenCalled()
    const candidate = pages[0].candidates[0]
    await render(<InvestmentScreenEvidence candidate={candidate} valuationCurrent={false} />)
    expect(container.textContent).not.toContain('Conditional 25%')
    expect(container.textContent).not.toContain('Valuation scenarios, assumptions and downside')
  })

  it('keeps cached filing disclosures scoped to the signed-in identity', async () => {
    function Probe() {
      const session = useMarketSession()
      const [, setRevision] = useState(0)
      return <div><button onClick={() => {
        session.writeComparisonDisclosures({ symbol: 'AAPL', sections: [{ excerpt: 'research disclosure' }] })
        setRevision(value => value + 1)
      }}>Remember public filing</button><p>{session.readComparisonDisclosures().AAPL?.sections[0].excerpt ?? 'Empty'}</p></div>
    }
    await render(<MarketSessionProvider identityKey="org-test:user-one"><Probe /></MarketSessionProvider>)
    await act(async () => container.querySelector('button').click())
    expect(container.textContent).toContain('research disclosure')
    await render(<MarketSessionProvider identityKey="org-test:user-two"><Probe /></MarketSessionProvider>)
    expect(container.textContent).toContain('Empty')
    expect(container.textContent).not.toContain('research disclosure')
  })
})
