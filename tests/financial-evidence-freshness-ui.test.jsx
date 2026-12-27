import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { LongTermOpportunityPanel } from '../src/workspaces/Dashboard/dashboardSections.jsx'
import { InvestmentOpportunityBriefing } from '../src/components/InvestmentOpportunityBriefing.jsx'
import ResearchWorkspace from '../src/workspaces/Research/ResearchWorkspace.jsx'
import { MarketSessionContext } from '../src/state/marketSessionState.js'
import { workspaceApiClient } from '../src/api/workspaceApiClient.js'
import { createBroadMarketScreen } from '../lib/discovery/investmentResearchScreen.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { buildInvestmentOpportunityBriefing } from '../lib/discovery/investmentOpportunityBriefing.js'
import { COMPARISON_FIXTURE_NOW, sourceWithCompensation } from './fixtures/comparativeResearchFixtures.js'

const START = Date.parse(COMPARISON_FIXTURE_NOW)
const iso = time => new Date(time).toISOString()
function ResearchLink({ to, children }) { return <a href={to}>{children}</a> }

async function screeningPage(serverTime, offset = 0, deadline = START + 5_000) {
  const time = () => iso(serverTime)
  const fundamentalService = createFundamentalEvidenceService({ clock: time, secClient: {
    readIssuer: async identity => {
      const evidence = sourceWithCompensation(identity.symbol, identity.symbol === 'GOOGL' ? '7370' : '3571')
      evidence.submissions.retrievedAt = iso(serverTime - 20)
      evidence.companyFacts.retrievedAt = iso(serverTime - 10)
      return evidence
    },
  } })
  const page = await createBroadMarketScreen({ fundamentalService, clock: time })(offset, 2)
  // A short fixture lifetime exercises expiry without advancing six actual hours.
  // Provider retrieval and server generation are still distinct source times.
  return { ...page, candidates: page.candidates.map(candidate => ({ ...candidate,
    expiresAt: iso(deadline), evidenceReusableUntil: iso(deadline) })) }
}

describe('financial evidence freshness clock', () => {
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

  const briefing = () => container.querySelector('[aria-label="Investment opportunity briefing"]')
  const status = () => briefing().querySelector('[role="status"]').textContent
  const button = name => [...container.querySelectorAll('button')].find(element => element.textContent.trim() === name)
  async function selectBroad() {
    const select = container.querySelector('select')
    await act(async () => {
      select.value = 'top100'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  it('automatically qualifies a live-shaped manual screening page when the real client clock reaches its generation time', async () => {
    const page = await screeningPage(START + 200)
    const before = buildInvestmentOpportunityBriefing({ results: { top100: page }, now: START })
    const after = buildInvestmentOpportunityBriefing({ results: { top100: page }, now: START + 200 })
    expect(before.qualified).toBe(0)
    expect(after.qualified).toBe(2)
    expect(after.valuationQualified).toBe(1)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(START))
    const acquisition = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch').mockResolvedValue(page)
    const decision = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery')
    await render(<LongTermOpportunityPanel />)
    await selectBroad()
    await act(async () => button('Screen research candidates').click())
    expect(status()).toContain('0 research-qualified')
    expect(status()).toContain('2 awaiting timestamp alignment')
    expect(status()).toContain('0 expired · 0 unavailable')
    expect(briefing().textContent).toContain('Evidence will be checked automatically')
    expect(container.textContent).toContain('2 research-qualified at screening')
    await act(async () => vi.advanceTimersByTime(199))
    expect(status()).toContain('0 research-qualified')
    await act(async () => vi.advanceTimersByTime(2))
    // This reproduces the production failure: the pre-repair hook waits until
    // expiry rather than re-evaluating when the actual clock catches up.
    expect(status()).toContain('2 research-qualified')
    expect(status()).toContain('1 valuation-qualified')
    expect(status()).not.toContain('awaiting timestamp alignment')
    expect(briefing().querySelector('[aria-label="Comparative investment research"]').textContent).toContain('Modeled bear/base/bull USD/share')
    expect(briefing().querySelector(`time[datetime="${page.candidates[0].retrievedAt}"]`)).not.toBeNull()
    await act(async () => vi.advanceTimersByTime(5_000 - 201))
    expect(status()).toContain('2 expired · 0 unavailable')
    expect(status()).toContain('0 research-qualified')
    expect(briefing().textContent).not.toContain('Modeled bear/base/bull USD/share')
    expect(acquisition).toHaveBeenCalledTimes(1)
    expect(decision).not.toHaveBeenCalled()
  })

  it('rechecks each merged screening batch and preserves sources without further acquisition', async () => {
    const first = await screeningPage(START + 100)
    const second = await screeningPage(START + 400, 2)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(START))
    const acquisition = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch').mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    await render(<LongTermOpportunityPanel />)
    await selectBroad()
    await act(async () => button('Screen research candidates').click())
    await act(async () => vi.advanceTimersByTime(100))
    expect(status()).toContain('2 research-qualified')
    await act(async () => button('Screen next securities').click())
    expect(status()).toContain('4/110 securities screened')
    expect(status()).toContain('4 awaiting timestamp alignment')
    await act(async () => vi.advanceTimersByTime(300))
    const expected = buildInvestmentOpportunityBriefing({ results: { top100: { ...second, candidates: [...first.candidates, ...second.candidates] } }, now: START + 400 })
    expect(status()).toContain(`${expected.qualified} research-qualified`)
    expect(status()).toContain('0 expired · 0 unavailable')
    expect(status()).not.toContain('awaiting timestamp alignment')
    expect(briefing().textContent).toContain(first.candidates[0].retrievedAt)
    expect(acquisition).toHaveBeenCalledTimes(2)
    expect(acquisition.mock.calls.map(args => args[0])).toEqual([0, 2])
  })

  it('rechecks a boundary already crossed before effects run and restores current cached evidence after remount', async () => {
    const page = await screeningPage(START + 100)
    const results = { top100: page }
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(START))
    const acquisition = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch')
    await render(<InvestmentOpportunityBriefing results={{}} ResearchLink={ResearchLink} />)
    vi.setSystemTime(new Date(START + 500))
    const cached = <InvestmentOpportunityBriefing results={results} receivedAt={START} ResearchLink={ResearchLink} />
    await render(cached)
    await act(async () => vi.advanceTimersByTime(1))
    expect(status()).toContain('2 research-qualified')
    await act(async () => root.unmount())
    container.remove()
    root = null
    await render(cached)
    expect(status()).toContain('2 research-qualified')
    expect(briefing().textContent).toContain(page.candidates[0].retrievedAt)
    expect(acquisition).not.toHaveBeenCalled()
  })

  it('uses the same evidence clock on the cached company Research route', async () => {
    const page = await screeningPage(START + 200)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(START))
    const context = { readResearchScreenProgress: () => ({ results: { top100: page } }) }
    const history = vi.spyOn(workspaceApiClient, 'getResearchHistory')
    await render(<MemoryRouter initialEntries={['/research/GOOGL?view=financial-screen']}><MarketSessionContext.Provider value={context}><Routes>
      <Route path="/research/:symbol" element={<ResearchWorkspace />} />
    </Routes></MarketSessionContext.Provider></MemoryRouter>)
    expect(container.textContent).toContain('Awaiting timestamp alignment')
    await act(async () => vi.advanceTimersByTime(200))
    expect(container.textContent).toContain('RESEARCH QUALIFIED')
    expect(container.textContent).toContain('initial financial criteria met')
    await act(async () => vi.advanceTimersByTime(4_800))
    expect(container.textContent).toContain('Evidence expired')
    expect(container.textContent).not.toContain('initial financial criteria met')
    expect(history).not.toHaveBeenCalled()
  })

  it('fails closed for invalid timestamps or impossible lifetimes, and waits for the actual retrieval boundary', async () => {
    const page = await screeningPage(START)
    const candidate = page.candidates[0]
    for (const invalid of [
      { ...page, generatedAt: undefined },
      { ...page, generatedAt: 'invalid' },
      { ...page, candidates: [{ ...candidate, retrievedAt: null }] },
      { ...page, candidates: [{ ...candidate, retrievedAt: 'invalid' }] },
      { ...page, candidates: [{ ...candidate, expiresAt: 'invalid' }] },
      { ...page, generatedAt: candidate.expiresAt },
    ]) {
      const result = buildInvestmentOpportunityBriefing({ results: { top100: invalid }, now: START })
      expect(result).toMatchObject({ qualified: 0, valuationQualified: 0, pending: 0, leaders: [], recommendations: [] })
      expect(result.unavailable).toBe(result.screened)
    }
    const futureSource = { ...page, candidates: [{ ...candidate, retrievedAt: iso(START + 100) }] }
    expect(buildInvestmentOpportunityBriefing({ results: { top100: futureSource }, now: START })).toMatchObject({ qualified: 0, pending: 1, expired: 0 })
    expect(buildInvestmentOpportunityBriefing({ results: { top100: futureSource }, now: START + 100 })).toMatchObject({ qualified: 1, pending: 0, expired: 0 })
  })

  it('withholds price-relative conclusions when a quote expires before financial evidence becomes current', async () => {
    const page = await screeningPage(START + 200)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(START))
    const apple = page.candidates.find(candidate => candidate.symbol === 'AAPL')
    const quote = { symbol: 'AAPL', price: apple.valuationSummary.range.base * 0.7, instrumentIdentity: { mic: 'XNAS', currency: 'USD' },
      provenance: { provider: 'fixture', dataStatus: 'LIVE', observedAt: iso(START - 89_900), fallbackUsed: false } }
    const context = { readWatchlist: () => ({ quotes: [quote] }) }
    await render(<MarketSessionContext.Provider value={context}><InvestmentOpportunityBriefing results={{ top100: page }} ResearchLink={ResearchLink} /></MarketSessionContext.Provider>)
    expect(briefing().textContent).not.toContain('Potential undervaluation')
    await act(async () => vi.advanceTimersByTime(100))
    expect(status()).toContain('2 awaiting timestamp alignment')
    await act(async () => vi.advanceTimersByTime(100))
    expect(status()).toContain('1 valuation-qualified')
    expect(briefing().textContent).not.toContain('Potential undervaluation')
    expect(briefing().textContent).toContain('Price-relative conclusions withheld')
    expect(briefing().textContent).toContain('No current actionable proposals')
  })
})
