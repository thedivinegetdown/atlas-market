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
      provenance: { provider: 'fixture', dataStatus: 'LIVE', observedAt: NOW, fallbackUsed: false } }
    const snapshot = { quotes: [quote] }
    const context = { readWatchlist: () => snapshot, readComparisonDisclosures: () => ({}) }
    const screenRequest = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch')
    const accounts = vi.spyOn(workspaceApiClient, 'getInvestmentAccountContext')
    await render(<MarketSessionContext.Provider value={context}><InvestmentOpportunityBriefing results={results} ResearchLink={ResearchLink} /></MarketSessionContext.Provider>)
    const panel = container.querySelector('[aria-label="Comparative investment research"]')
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
    expect(screenRequest).not.toHaveBeenCalled()
    expect(accounts).not.toHaveBeenCalled()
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
