import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import ResearchWorkspace from '../src/workspaces/Research/ResearchWorkspace.jsx'
import SymbolResearchWorkspace from '../src/workspaces/Research/SymbolResearchWorkspace.jsx'
import { workspaceApiClient } from '../src/api/workspaceApiClient.js'
import { researchOverview } from './helpers/provisionalResearchFixtures.js'
let root, container
function render(element) { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); act(() => root.render(element)) }
afterEach(() => { act(() => root?.unmount()); container?.remove(); vi.restoreAllMocks() })
describe('Research estimate rendering', () => {
  it('renders labeled estimates, separate LIVE quote, source cutoffs and local timeframe controls', () => {
    render(<SymbolResearchWorkspace symbol="AAPL" initialOverview={researchOverview()} autoLoad={false} />)
    expect(container.textContent).toContain('PROVISIONAL RESEARCH — NOT GOVERNED EVIDENCE')
    expect(container.textContent).toContain('Completion UNKNOWN')
    expect(container.textContent).toContain('Retrieved:')
    expect(container.textContent).toContain('provider session label Oct 19, 2026')
    expect(container.querySelector('[aria-label="Market data status LIVE"]')).not.toBeNull()
    expect(container.querySelectorAll('.research-chart__volume')).toHaveLength(66)
    expect(container.querySelector('#symbol-research-trend').textContent).not.toContain('INSUFFICIENT')
    act(() => container.querySelector('.research-timeframes button').click())
    expect(container.querySelectorAll('.research-chart__volume')).toHaveLength(22)
    act(() => container.querySelector('.research-timeframes button:last-child').click())
    expect(container.querySelectorAll('.research-chart__volume')).toHaveLength(259)
    expect(container.querySelector('#symbol-research-scanner').textContent).toContain('UNAVAILABLE')
    expect(container.querySelector('form')).toBeNull()
  })
  it('ignores mismatched estimate cutoffs instead of presenting stale values', () => {
    const data = structuredClone(researchOverview()); data.provisionalResearch.estimates.inputCutoff = '2026-10-20'
    render(<SymbolResearchWorkspace symbol="AAPL" initialOverview={data} autoLoad={false} />)
    expect(container.querySelector('.research-chart')).toBeNull()
    expect(container.querySelector('#symbol-research-trend').textContent).toContain('INSUFFICIENT')
  })
  it('loads the actual direct-link route once through the Research-only endpoint', async () => {
    vi.spyOn(workspaceApiClient, 'getResearchHistory').mockResolvedValue(researchOverview())
    vi.spyOn(workspaceApiClient, 'getFundamentalResearchEvidence').mockResolvedValue({ fundamentalEvidence: null, filingDocumentEvidence: null })
    vi.spyOn(workspaceApiClient, 'getMarketOverview')
    vi.spyOn(workspaceApiClient, 'getGovernedReviewPreparationStatus').mockResolvedValue({ observationCoverage: { checks: [] } })
    render(<MemoryRouter initialEntries={['/research/AAPL?view=technical']}><Routes><Route path="/research/:symbol" element={<ResearchWorkspace />} /></Routes></MemoryRouter>)
    await vi.waitFor(() => expect(container.querySelector('.research-chart')).not.toBeNull())
    expect(workspaceApiClient.getResearchHistory).toHaveBeenCalledExactlyOnceWith('AAPL', { skipQuote: false })
    expect(workspaceApiClient.getFundamentalResearchEvidence).toHaveBeenCalledExactlyOnceWith('AAPL')
    expect(workspaceApiClient.getMarketOverview).not.toHaveBeenCalled()
  })

  it('loads filing and thesis evidence independently, then requests market history only on an explicit action', async () => {
    const history = vi.spyOn(workspaceApiClient, 'getResearchHistory').mockResolvedValue(researchOverview())
    const scanner = vi.spyOn(workspaceApiClient, 'getGovernedReviewPreparationStatus').mockResolvedValue({ observationCoverage: { checks: [] } })
    const fundamentals = vi.spyOn(workspaceApiClient, 'getFundamentalResearchEvidence').mockResolvedValue({ fundamentalEvidence: null, filingDocumentEvidence: null })
    const thesis = vi.spyOn(workspaceApiClient, 'getInvestmentThesisVersions').mockResolvedValue({ versions: [] })
    const market = vi.spyOn(workspaceApiClient, 'getMarketOverview')
    render(<MemoryRouter initialEntries={['/research/AAPL']}><Routes><Route path="/research/:symbol" element={<ResearchWorkspace />} /></Routes></MemoryRouter>)
    await vi.waitFor(() => expect(fundamentals).toHaveBeenCalledExactlyOnceWith('AAPL', { includeQuarterly: true }))
    expect(thesis).toHaveBeenCalledOnce()
    expect(history).not.toHaveBeenCalled()
    expect(market).not.toHaveBeenCalled()
    expect(scanner).not.toHaveBeenCalled()
    expect(container.querySelector('#symbol-research-chart')).toBeNull()
    const load = [...container.querySelectorAll('button')].find(button => button.textContent === 'Load market and technical research')
    await act(async () => load.click())
    expect(history).toHaveBeenCalledExactlyOnceWith('AAPL', { skipQuote: false })
    expect(scanner).toHaveBeenCalledOnce()
    expect(fundamentals).toHaveBeenCalledOnce()
    expect(container.querySelector('.research-chart')).not.toBeNull()
  })

  it('requests AI research only on demand and clearly reports an unconfigured runtime alongside filing evidence', async () => {
    vi.spyOn(workspaceApiClient, 'getResearchHistory').mockResolvedValue(researchOverview())
    vi.spyOn(workspaceApiClient, 'getGovernedReviewPreparationStatus').mockResolvedValue({ observationCoverage: { checks: [] } })
    vi.spyOn(workspaceApiClient, 'getFundamentalResearchEvidence').mockResolvedValue({ fundamentalEvidence: null,
      filingDocumentEvidence: { issuer: { symbol: 'AAPL', name: 'Apple Inc.' }, filing: { form: '10-K', reportDate: '2026-09-26' }, status: 'AVAILABLE', sections: [] } })
    const analyze = vi.spyOn(workspaceApiClient, 'analyzeInvestmentResearch').mockResolvedValue({ symbol: 'AAPL', status: 'UNAVAILABLE', reason: 'APPROVED_RUNTIME_REQUIRED' })
    render(<MemoryRouter initialEntries={['/research/AAPL']}><Routes><Route path="/research/:symbol" element={<ResearchWorkspace />} /></Routes></MemoryRouter>)
    const section = () => container.querySelector('#business-quality-evidence')
    await vi.waitFor(() => expect(section()?.querySelector('button')).not.toBeNull())
    expect(analyze).not.toHaveBeenCalled()
    await act(async () => section().querySelector('button').click())
    expect(analyze).toHaveBeenCalledExactlyOnceWith('AAPL')
    expect(section().textContent).toContain('AI research is unavailable until an approved model is configured.')
    expect(section().textContent).toContain('2026-09-26')
  })
})
