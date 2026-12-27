import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { createWorkspaceApiClient, workspaceApiClient } from '../src/api/workspaceApiClient.js'
import { LongTermOpportunityPanel } from '../src/workspaces/Dashboard/dashboardSections.jsx'
import { screenInvestmentResearch } from '../lib/discovery/investmentResearchScreen.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { MarketSessionProvider } from '../src/state/MarketSessionProvider.jsx'
import { broadScreenPageSize, nextBroadScreenOffset } from '../src/state/marketSessionState.js'
import ResearchWorkspace from '../src/workspaces/Research/ResearchWorkspace.jsx'
import { broadMarketSnapshotAt } from '../lib/research/broadMarketUniverse.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { emptyDiscoveryCycle } from '../lib/discovery/investmentDiscoveryCycle.js'

let root; let container
function render(element) { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); act(() => root.render(element)); return container }
afterEach(() => { act(() => root?.unmount()); container?.remove(); vi.restoreAllMocks(); vi.useRealTimers(); root = null; container = null })

function portfolioEvaluationButton(view) {
  return [...view.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Evaluate long-term opportunities')
}

function candidate(symbol, classification, recommendation, rankingScore = null, blockers = []) {
  return { symbol, classification, recommendation, rankingScore, blockers,
    scoreComponents: { marginOfSafetyPercent: rankingScore == null ? null : 30 } }
}

describe('Owner long-term opportunity presentation', () => {
  it('presents saved financial change evidence and independent monitoring controls without provider acquisition', async () => {
    const run={runId:'76f02ebc-4827-4a73-81ac-589efe2ac930',status:'completed',cycle:emptyDiscoveryCycle(),schedule:{enabled:true,frequencyHours:156},maxSecRequests:220}
    const source='https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/aapl.htm'
    vi.spyOn(workspaceApiClient,'getDurableDiscovery').mockResolvedValue({mode:'DURABLE',enabled:true,schemaReady:true,weeklyRecurring:true,runnerAuthorized:true,notificationMonitoringAvailable:true,notificationMonitoring:{enabled:false},run})
    const load=vi.spyOn(workspaceApiClient,'getDiscoveryChangeNotifications').mockResolvedValue([{id:'fixture',title:'Investment review',message:'Review risks',severity:'caution',createdAt:'2026-12-21T18:00:00Z',researchChange:{symbol:'AAPL',route:'/research/AAPL?view=financial-screen',events:[{kind:'FINANCIAL_DECLINE',label:'Free cash flow',why:'Review sustainability',previous:{value:'100',unit:'USD',period:'2025-09-30',sourceUrl:source},current:{value:'70',unit:'USD',period:'2026-09-30',sourceUrl:source}}]}}])
    const control=vi.spyOn(workspaceApiClient,'controlDurableDiscovery').mockResolvedValue({run,notificationMonitoring:{enabled:true}})
    const screen=vi.spyOn(workspaceApiClient,'screenInvestmentResearch')
    const view=render(<MemoryRouter><MarketSessionProvider identityKey="monitor-fixture:owner"><LongTermOpportunityPanel/></MarketSessionProvider></MemoryRouter>)
    await act(async()=>{})
    const panel=view.querySelector('[aria-label="Investment research notifications"]')
    expect(load).toHaveBeenCalledOnce()
    expect(panel.textContent).toContain('Previous: 100 USD (2025-09-30)')
    expect(panel.textContent).toContain('Current: 70 USD (2026-09-30)')
    expect(panel.textContent).toContain('Review sustainability')
    expect(panel.querySelector(`a[href="${source}"]`)).toBeTruthy()
    expect(panel.querySelector('a[href="/research/AAPL?view=financial-screen"]')).toBeTruthy()
    await act(async()=>panel.querySelector('button').click())
    expect(control).toHaveBeenCalledWith('enable-notifications',{runId:run.runId,confirmed:true})
    expect(panel.querySelector('button').textContent).toBe('Disable investment notifications')
    expect(screen).not.toHaveBeenCalled()
  })
  it('consolidates bounded screening evidence into the briefing without portfolio requests and removes expired leaders', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))
    const sourceUrl = 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000100/annual.htm'
    const observation = { value: 18, unit: 'percent', start: '2025-10-01', end: '2026-09-30', sourceUrl }
    const candidate = { symbol: 'AAPL', issuer: 'Apple Inc.', cik: '0000320193', sourceRank: 1, stage: 'RESEARCH_QUALIFIED', freshness: 'FRESH',
      retrievedAt: '2026-12-20T11:59:00Z', expiresAt: '2026-12-20T12:01:00Z', evidenceReusableUntil: '2026-12-20T12:01:00Z',
      score: 4, comparisonIndustry: '35', cashExpenditureBasis: 'PPE_CASH_PURCHASES', sourceUrl, asOf: '2026-09-30',
      quality: 'MEETS_INITIAL_CRITERIA', reasons: [], riskSignals: [], suitability: { label: 'Operating company', financialResearch: true, companyDecisionModel: true },
      researchRoute: '/research/AAPL', metrics: { operatingMargin: observation, revenueGrowth: { ...observation, value: 12 }, freeCashFlowMargin: { ...observation, value: 20 } },
      valuationStatus: 'VALUATION_QUALIFIED', valuationSummary: { range: { low: 100, base: 200, high: 300, unit: 'USD/share' },
        sourceUrl, periodEnd: '2026-09-30', assumptionProfileVersion: getValuationAssumptions('AAPL').version, method: 'EQUITY_FREE_CASH_FLOW_APPROXIMATION' } }
    const screening = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch').mockResolvedValue({ universe: 'top100', offset: 0, nextOffset: 1,
      universeSize: 100, status: 'COMPLETE', generatedAt: '2026-12-20T12:00:00Z', snapshot: broadMarketSnapshotAt('2026-12-20T12:00:00Z'),
      candidates: [candidate], boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } })
    const decisions = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery')
    const view = render(<LongTermOpportunityPanel />)
    expect(screening).not.toHaveBeenCalled()
    const select = view.querySelector('select')
    await act(async () => { select.value = 'top100'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => view.querySelector('button').click())
    const briefing = view.querySelector('[aria-label="Investment opportunity briefing"]')
    expect(briefing.textContent).toContain('1/110 securities screened')
    expect(briefing.textContent).toContain('Bear $100.00 · Base $200.00 · Bull $300.00')
    expect(briefing.textContent).toContain('Conditional 25% base-value margin reference: $150.00 per share')
    expect(briefing.textContent).toContain('Annual revenue growth12%')
    expect(briefing.textContent).toContain('No current actionable proposals')
    expect(briefing.querySelector('a[href="' + sourceUrl + '"]')).not.toBeNull()
    expect(briefing.querySelector('a[href="/research/AAPL"]')).not.toBeNull()
    expect(briefing.querySelector('.investment-briefing-grid .investment-briefing-card')).not.toBeNull()
    act(() => vi.advanceTimersByTime(60_001))
    expect(briefing.textContent).toContain('Historical model · bear $100.00')
    expect(briefing.textContent).toContain('0 research-qualified')
    expect(briefing.textContent).toContain('Previously qualified research (1) · current evidence expired')
    expect(briefing.textContent).toContain('Previously met 4/4 financial criteria.')
    expect(briefing.textContent).toContain('Current ranks, price-relative comparisons and purchase terms require renewed qualifying evidence')
    expect(screening).toHaveBeenCalledOnce()
    expect(decisions).not.toHaveBeenCalled()
  })

  it('uses approved durable discovery controls in the existing panel without dispatching browser screening', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))
    const run = { runId: '76f02ebc-4827-4a73-81ac-589efe2ac930', status: 'queued', cycle: emptyDiscoveryCycle(),
      schedule: { enabled: true, frequencyHours: 24 }, maxSecRequests: 220, dueAt: '2026-12-20T12:00:00Z' }
    vi.spyOn(workspaceApiClient, 'getDurableDiscovery').mockResolvedValue({ mode: 'DURABLE', enabled: true, schemaReady: true, run: null })
    const sourceUrl = 'https://www.sec.gov/Archives/edgar/data/320193/annual.htm'
    const observation = { value: 18, unit: 'percent', start: '2025-10-01', end: '2026-09-30', sourceUrl }
    const candidate = { symbol: 'AAPL', issuer: 'Apple Inc.', sourceRank: 1, stage: 'RESEARCH_QUALIFIED', freshness: 'FRESH',
      retrievedAt: '2026-12-20T12:00:01Z', expiresAt: '2026-12-20T12:01:00Z', evidenceReusableUntil: '2026-12-20T12:01:00Z',
      score: 4, comparisonIndustry: '35', cashExpenditureBasis: 'PPE_CASH_PURCHASES', sourceUrl, asOf: '2026-09-30',
      quality: 'MEETS_INITIAL_CRITERIA', suitability: { label: 'Operating company', financialResearch: true, companyDecisionModel: true },
      metrics: { operatingMargin: observation, revenueGrowth: { ...observation, value: 12 }, freeCashFlowMargin: { ...observation, value: 20 } },
      reasons: [], riskSignals: [], valuationStatus: 'UNAVAILABLE', researchRoute: '/research/AAPL' }
    const updated = { ...run, status: 'paused', cycle: { ...run.cycle, checked: ['AAPL'], updatedAt: Date.parse(candidate.retrievedAt),
      results: { top100: { universe: 'top100', offset: 0, universeSize: 100, status: 'COMPLETE', generatedAt: candidate.retrievedAt,
        snapshot: broadMarketSnapshotAt(candidate.retrievedAt), candidates: [candidate],
        boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } } } } }
    const control = vi.spyOn(workspaceApiClient, 'controlDurableDiscovery').mockResolvedValueOnce({ run }).mockResolvedValueOnce({ run: updated })
    const screen = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch')
    const view = render(<MemoryRouter><MarketSessionProvider identityKey="org-durable:owner-durable"><LongTermOpportunityPanel /></MarketSessionProvider></MemoryRouter>)
    await act(async () => {})
    expect(view.textContent).toContain('Server discovery continues')
    const select = [...view.querySelectorAll('select')].find(element => [...element.options].some(option => option.textContent === 'Daily'))
    await act(async () => { select.value = '24'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    const button = label => [...view.querySelectorAll('button')].find(item => item.textContent === label)
    await act(async () => button('Run full discovery').click())
    expect(control).toHaveBeenCalledWith('start', expect.objectContaining({ expectedRunId: null, confirmed: true, frequencyHours: 24, maxSecRequests: 220 }))
    expect(view.textContent).toContain('QUEUED · 0 of 110')
    await act(async () => button('Pause discovery').click())
    expect(control).toHaveBeenCalledWith('pause', { runId: run.runId })
    expect(view.textContent).toContain('PAUSED · 1 of 110')
    const briefing = view.querySelector('[aria-label="Investment opportunity briefing"]')
    expect(briefing.textContent).toContain('AAPL · Apple Inc.')
    expect(briefing.textContent).toContain('1 research-qualified')
    expect(screen).not.toHaveBeenCalled()
  })

  it('presents the authorized weekly schedule and Owner withdrawal without starting browser screening', async () => {
    const run = { runId: '76f02ebc-4827-4a73-81ac-589efe2ac930', status:'completed', cycle:emptyDiscoveryCycle(),
      schedule:{enabled:true,frequencyHours:156},maxSecRequests:220,dueAt:'2026-12-27T23:00:00Z' }
    vi.spyOn(workspaceApiClient,'getDurableDiscovery').mockResolvedValue({ mode:'DURABLE', enabled:true,schemaReady:true,
      weeklyRecurring:true,runnerAuthorized:true,secBudgetAdjustmentAvailable:true,authorizationExpiresAt:'2026-12-30T00:00:00Z',nextExpectedExecution:'2026-12-28T11:00:00Z',run })
    const control = vi.spyOn(workspaceApiClient,'controlDurableDiscovery').mockResolvedValueOnce({run,secBudgetAdjustment:{status:'INCREASED'}}).mockResolvedValue({run:{...run,status:'disabled',schedule:{...run.schedule,enabled:false}}})
    const screen = vi.spyOn(workspaceApiClient,'screenInvestmentResearch')
    const view = render(<MemoryRouter><MarketSessionProvider identityKey="weekly-fixture:owner"><LongTermOpportunityPanel /></MarketSessionProvider></MemoryRouter>)
    await act(async () => {})
    expect(view.textContent).toContain('Monday at 6:00 AM Eastern')
    expect(view.textContent).toContain('2026-12-28T11:00:00Z')
    const approve = [...view.querySelectorAll('button')].find(button=>button.textContent==="Authorize today's SEC research limit")
    expect(approve).toBeTruthy()
    await act(async () => approve.click())
    expect(control).toHaveBeenCalledWith('authorize-sec-budget',{runId:run.runId,confirmed:true,maxSecRequests:220})
    expect(view.textContent).toContain('Daily SEC research limit increased.')
    const withdraw = [...view.querySelectorAll('button')].find(button=>button.textContent==='Disable and withdraw weekly authorization')
    expect(withdraw).toBeTruthy()
    await act(async () => withdraw.click())
    expect(control).toHaveBeenCalledWith('disable',{runId:run.runId})
    expect(view.textContent).toContain('Restricted runner not authorized')
    expect(screen).not.toHaveBeenCalled()
  })

  it('initiates automation with one click, retains in-flight progress across navigation, and respects a provider pause', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))
    window.sessionStorage.removeItem('atlas.ownerDiscoveryCycle.v1')
    let resolvePage
    const screen = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch').mockImplementation(() => new Promise(resolve => { resolvePage = resolve }))
    const decisions = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery')
    const view = render(<MemoryRouter><MarketSessionProvider identityKey="org-cycle:owner-cycle"><Routes>
      <Route path="/" element={<><Link to="/away">Navigate away</Link><LongTermOpportunityPanel /></>} />
      <Route path="/away" element={<Link to="/">Return to Dashboard</Link>} />
    </Routes></MarketSessionProvider></MemoryRouter>)
    const button = text => [...view.querySelectorAll('button')].find(item => item.textContent === text)
    await act(async () => button('Run full discovery').click())
    expect(screen).toHaveBeenCalledExactlyOnceWith(0, 'top100', 2)
    expect(view.textContent).toContain('RUNNING')
    await act(async () => view.querySelector('a[href="/away"]').click())
    await act(async () => resolvePage({ universe: 'top100', offset: 0, nextOffset: 1, status: 'PROVIDER_PAUSED', retryAfterSeconds: 120, universeSize: 100,
      generatedAt: new Date().toISOString(), snapshot: broadMarketSnapshotAt(new Date().toISOString()), providerBudget: { maxSecRequests: 4, quoteRequests: 0, cacheHits: 0 },
      boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' },
      candidates: [{ symbol: 'AAPL', issuer: 'Fixture issuer', sourceRank: 1, stage: 'RESEARCH_QUALIFIED', quality: 'MEETS_INITIAL_CRITERIA', sourceUrl: 'https://www.sec.gov/Archives/fixture',
        suitability: { label: 'Operating company' }, riskSignals: [], reasons: [], score: 4, comparisonIndustry: '35', cashExpenditureBasis: 'PPE_CASH_PURCHASES',
        expiresAt: '2026-12-20T18:00:00Z', evidenceReusableUntil: '2026-12-20T18:00:00Z', valuationStatus: 'VALUATION_QUALIFIED' }] }))
    await act(async () => view.querySelector('a[href="/"]').click())
    expect(view.textContent).toContain('PAUSED · 1 of 110 securities screened')
    expect(view.textContent).toContain('0 research-qualified · 0 valuation-qualified')
    expect(button('Resume discovery').disabled).toBe(true)
    await act(async () => button('Cancel discovery').click())
    expect(view.textContent).toContain('CANCELLED · 1 of 110 securities screened')
    expect(screen).toHaveBeenCalledOnce()
    expect(decisions).not.toHaveBeenCalled()
    window.sessionStorage.removeItem('atlas.ownerDiscoveryCycle.v1')
  })

  it('retains broad-screen progress during signed-in navigation and only requests the remaining or refreshable pages', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))
    const base = { issuer: 'Fixture issuer', stage: 'RESEARCH_QUALIFIED', quality: 'MEETS_INITIAL_CRITERIA', score: 4, reasons: [], riskSignals: [],
      sourceUrl: 'https://www.sec.gov/Archives/edgar/data/123/fixture.htm', suitability: { label: 'Operating company' }, comparisonIndustry: '73',
      cashExpenditureBasis: 'PPE_CASH_PURCHASES', expiresAt: '2026-12-20T18:00:00Z', evidenceReusableUntil: '2026-12-20T18:00:00Z',
      retrievedAt: '2026-12-20T11:59:00Z', freshness: 'FRESH' }
    const listing = { universe: 'top100', universeSize: 3, status: 'COMPLETE', generatedAt: '2026-12-20T12:00:00Z',
      snapshot: broadMarketSnapshotAt('2026-12-20T12:00:00Z'),
      boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } }
    const screen = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch').mockResolvedValueOnce({ ...listing, offset: 0, nextOffset: 2,
      candidates: [{ ...base, sourceRank: 1, symbol: 'AAPL', researchRoute: '/research/AAPL' }, { ...base, sourceRank: 2, symbol: 'GOOGL', researchRoute: '/research/GOOGL?view=financial-screen' }] })
      .mockResolvedValueOnce({ ...listing, offset: 2, nextOffset: null, candidates: [{ ...base, sourceRank: 3, symbol: 'MSFT' }] })
    const quotes = vi.spyOn(workspaceApiClient, 'getResearchHistory')
    const decisions = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery')
    const ai = vi.spyOn(workspaceApiClient, 'analyzeInvestmentResearch')
    const app = (identityKey) => <MemoryRouter><MarketSessionProvider key={identityKey} identityKey={identityKey}><Routes>
      <Route path="/" element={<LongTermOpportunityPanel />} /><Route path="/dashboard" element={<LongTermOpportunityPanel />} />
      <Route path="/research/:symbol" element={<ResearchWorkspace />} />
    </Routes></MarketSessionProvider></MemoryRouter>
    const view = render(app('org-a:user-a'))
    const screenButton = label => [...view.querySelectorAll('button')].find(button=>button.textContent.trim()===label)
    const select = view.querySelector('select')
    await act(async () => { select.value = 'top100'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => screenButton('Screen research candidates').click())
    expect(view.textContent).toContain('1 remaining')
    await act(async () => view.querySelector('a[href="/research/GOOGL?view=financial-screen"]').click())
    expect(view.textContent).toContain('Financial screening research')
    expect(view.textContent).toContain('4/4 initial financial criteria met')
    expect(quotes).not.toHaveBeenCalled()
    await act(async () => view.querySelector('a[href="/dashboard"]').click())
    expect(view.textContent).toContain('2 of 3 snapshot candidates screened')
    expect(screen).toHaveBeenCalledTimes(1)
    await act(async () => screenButton('Screen next securities').click())
    expect(screen).toHaveBeenLastCalledWith(2, 'top100')
    expect(view.textContent).toContain('0 remaining')
    await act(async () => screenButton('Refresh expired or unavailable evidence').click())
    expect(view.textContent).toContain('All screened candidates retain reusable evidence')
    expect(screen).toHaveBeenCalledTimes(2)
    expect(decisions).not.toHaveBeenCalled()
    expect(ai).not.toHaveBeenCalled()
    act(() => root.render(app('org-b:user-b')))
    expect(view.textContent).not.toContain('3 of 3 snapshot candidates screened')
  })

  it('finds gaps in a 100-company sequence before refreshing expired evidence', () => {
    const now = Date.parse('2026-12-20T12:00:00Z')
    const candidates = Array.from({ length: 100 }, (_, index) => ({ sourceRank: index + 1, evidenceReusableUntil: '2026-12-20T18:00:00Z' }))
    const complete = { universeSize: 100, status: 'COMPLETE', candidates }
    expect(nextBroadScreenOffset(complete, now)).toBeNull()
    expect(nextBroadScreenOffset({ ...complete, candidates: candidates.filter(({ sourceRank }) => sourceRank !== 45) }, now)).toBe(44)
    candidates[44].evidenceReusableUntil = '2026-12-20T11:59:00Z'
    expect(nextBroadScreenOffset(complete, now)).toBe(44)
    expect(broadScreenPageSize(complete, 44, now)).toBe(1)
    candidates[45].evidenceReusableUntil = '2026-12-20T11:59:00Z'
    expect(broadScreenPageSize(complete, 44, now)).toBe(2)
  })
  it('selects the dated broad universe, orders comparable candidates, and withdraws expired rankings', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))
    const example = { issuer: 'Fixture issuer', retrievedAt: '2026-12-20T11:59:00Z', freshness: 'FRESH', stage: 'RESEARCH_QUALIFIED', quality: 'MEETS_INITIAL_CRITERIA', reasons: [],
      comparisonIndustry: '73', cashExpenditureBasis: 'PPE_CASH_PURCHASES',
      sourceUrl: 'https://www.sec.gov/Archives/fixture', suitability: { label: 'Operating company' }, riskSignals: [], expiresAt: '2026-12-20T12:01:00Z' }
    const screen = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch').mockResolvedValue({ universe: 'top100', offset: 0, nextOffset: 2,
      universeSize: 100, generatedAt: '2026-12-20T12:00:00Z', status: 'COMPLETE', snapshot: broadMarketSnapshotAt('2026-12-20T12:00:00Z'),
      boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' },
      candidates: [{ ...example, symbol: 'AAPL', sourceRank: 1, score: 2, researchRoute: '/research/AAPL' }, { ...example, symbol: 'GOOGL', sourceRank: 2, score: 4 }] })
    const view = render(<LongTermOpportunityPanel />)
    const select = view.querySelector('select')
    await act(async () => { select.value = 'top100'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(screen).not.toHaveBeenCalled()
    await act(async () => view.querySelector('button').click())
    expect(screen).toHaveBeenCalledWith(0, 'top100')
    const result = view.querySelector('[aria-label="Investment research screening"]')
    expect([...result.querySelectorAll('li strong')].map((item) => item.textContent.split(' · ')[0])).toEqual(['GOOGL', 'AAPL'])
    expect(result.textContent).toContain('2 of 100 snapshot candidates screened')
    expect(result.querySelector('a[href="/research/GOOGL"]')).toBeNull()
    expect(result.textContent).toContain('4/4 financial criteria met')
    act(() => vi.advanceTimersByTime(60_001))
    expect(result.textContent).not.toContain('4/4 financial criteria met')
    expect(result.textContent).toContain('0 research-qualified')
  })

  it('shows differing cash-expenditure bases and missing current quarter evidence without comparing the scores across groups', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))
    const common = { issuer: 'Fixture issuer', retrievedAt: '2026-12-20T11:59:00Z', freshness: 'FRESH', stage: 'RESEARCH_QUALIFIED', quality: 'MEETS_INITIAL_CRITERIA', reasons: [],
      sourceUrl: 'https://www.sec.gov/Archives/fixture', suitability: { label: 'Operating company' }, riskSignals: [],
      comparisonIndustry: '73', expiresAt: '2026-12-20T13:00:00Z' }
    const snapshot = broadMarketSnapshotAt('2026-12-20T12:00:00Z')
    vi.spyOn(workspaceApiClient, 'screenInvestmentResearch').mockResolvedValue({ universe: 'top100', offset: 0, nextOffset: 2,
      universeSize: 100, generatedAt: '2026-12-20T12:00:00Z', status: 'COMPLETE', snapshot,
      boundaries: { researchOnly: true, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' },
      candidates: [{ ...common, symbol: 'GOOGL', score: 4, sourceRank: 2, cashExpenditureBasis: 'PRODUCTIVE_ASSET_CASH_PURCHASES',
        cashFlowEvidence: { quarterly: { freeCashFlow: null }, yearToDate: { freeCashFlow: { value: -10, start: '2026-01-01', end: '2026-09-30', sourceUrl: common.sourceUrl, concept: 'AtlasFreeCashFlow' } } } },
      { ...common, symbol: 'MSFT', score: 2, sourceRank: 3, cashExpenditureBasis: 'PPE_CASH_PURCHASES' }] })
    const view = render(<LongTermOpportunityPanel />)
    const select = view.querySelector('select')
    await act(async () => { select.value = 'top100'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => view.querySelector('button').click())
    const result = view.querySelector('[aria-label="Investment research screening"]')
    expect([...result.querySelectorAll('li strong')].map((item) => item.textContent.split(' · ')[0])).toEqual(['MSFT', 'GOOGL'])
    expect(result.textContent).toContain('productive assets, including software and intangible assets')
    expect(result.textContent).toContain('Unavailable for the current reporting period')
    expect(result.textContent).toContain('Fiscal year to date')
    expect(result.textContent).toContain('-$10.00 USD')
  })
  it('keeps completed results and resumes the same issuer only on request after the cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
    const apple = { symbol: 'AAPL', issuer: 'Apple Inc.', stage: 'RESEARCH_QUALIFIED',
      quality: 'MEETS_INITIAL_CRITERIA', reasons: [], asOf: '2026-09-26', sourceUrl: 'https://www.sec.gov/Archives/fixture',
      suitability: { label: 'Operating company', companyDecisionModel: true } }
    const screen = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch')
      .mockResolvedValueOnce({ offset: 0, nextOffset: 2, universeSize: 13, status: 'COMPLETE',
        candidates: [apple, { ...apple, symbol: 'MSFT', issuer: 'Microsoft Corporation' }] })
      .mockResolvedValueOnce({ offset: 2, nextOffset: 2, universeSize: 13, status: 'PROVIDER_PAUSED', pausedSymbol: 'NVDA', retryAfterSeconds: 120, candidates: [] })
      .mockRejectedValueOnce(new Error('Screening evidence is temporarily unavailable'))
      .mockResolvedValueOnce({ offset: 2, nextOffset: 4, universeSize: 13, status: 'COMPLETE',
        candidates: [{ ...apple, symbol: 'NVDA', issuer: 'NVIDIA Corporation', suitability: { label: 'Historical earnings', companyDecisionModel: false } },
          { ...apple, symbol: 'SE', issuer: 'Sea Limited', quality: 'NOT_ASSESSED', suitability: { label: 'Foreign issuer', companyDecisionModel: false } }] })
    const decisions = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery')
    const view = render(<LongTermOpportunityPanel />)
    expect(screen).not.toHaveBeenCalled()
    const button = [...view.querySelectorAll('button')].find((element) => element.textContent === 'Screen research candidates')
    await act(async () => { button.click(); button.click() })
    expect(screen).toHaveBeenCalledExactlyOnceWith(0)
    const result = view.querySelector('[aria-label="Investment research screening"]')
    expect(result.textContent).toContain('Evidence unavailable')
    expect(result.textContent).toContain('MEETS INITIAL CRITERIA')
    expect(result.textContent).not.toContain('proposed')
    expect(result.querySelector('a[href="/research/AAPL"]')).not.toBeNull()
    await act(async () => button.click())
    expect(screen).toHaveBeenLastCalledWith(2)
    expect(result.textContent).toContain('2 of 13 registered securities screened · 0 research-qualified at screening')
    expect(result.textContent).toContain('SEC requests paused after a rate limit or timeout. Resume at NVDA.')
    expect(button.disabled).toBe(true)
    expect(portfolioEvaluationButton(view).disabled).toBe(true)
    act(() => vi.advanceTimersByTime(119_999))
    expect(button.disabled).toBe(true)
    act(() => vi.advanceTimersByTime(1))
    expect(button.disabled).toBe(false)
    expect(button.textContent.trim()).toBe('Resume screening at NVDA')
    expect(screen.mock.calls).toEqual([[0], [2]])
    expect([...result.querySelectorAll('a[href^="/research/"]')].map((link) => link.getAttribute('href')))
      .toEqual(['/research/AAPL', '/research/MSFT'])
    await act(async () => button.click())
    expect(screen.mock.calls).toEqual([[0], [2], [2]])
    expect(result.textContent).toContain('2 of 13 registered securities screened')
    expect(view.querySelector('[role="alert"]').textContent).toContain('temporarily unavailable')
    await act(async () => button.click())
    expect(screen.mock.calls).toEqual([[0], [2], [2], [2]])
    expect(result.textContent).toContain('4 of 13 registered securities screened')
    expect(result.querySelector('a[href="/research/NVDA"]')).not.toBeNull()
    expect(decisions).not.toHaveBeenCalled()
  })

  it('shows account-independent screening first and displays the dated evidence returned by the screen', async () => {
    const packet = buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, generatedAt: RETRIEVED_AT,
      acquisition: appleAcquisitionFixture() })
    const read = vi.fn(async (symbol) => symbol === 'AAPL'
      ? { ...packet, ratios: { ...packet.ratios, debtToEquity: null } } : {})
    const screen = vi.spyOn(workspaceApiClient, 'screenInvestmentResearch').mockImplementation((offset) =>
      screenInvestmentResearch({ offset, fundamentalService: { read }, now: RETRIEVED_AT }))
    const evaluate = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery')
    const view = render(<LongTermOpportunityPanel />)
    const button = view.querySelector('button')
    expect(button.textContent.trim()).toBe('Screen research candidates')
    expect(button.closest('details').open).toBe(true)
    expect(read).not.toHaveBeenCalled()
    await act(async () => button.click())
    expect(screen).toHaveBeenCalledExactlyOnceWith(0)
    expect(read.mock.calls).toEqual([['AAPL'], ['MSFT']])
    expect(evaluate).not.toHaveBeenCalled()
    const result = view.querySelector('[aria-label="Investment research screening"]')
    const figures = result.querySelector('dl')
    const margin = packet.ratios.operatingMargin
    expect(figures.textContent).toContain('Operating margin')
    expect(figures.querySelector('dd').textContent).toContain(`${margin.start} to ${margin.end}`)
    expect(figures.querySelector('a').getAttribute('href')).toBe(margin.sourceUrl)
    expect([...figures.querySelectorAll('dd')].at(-1).textContent).toBe('Unavailable')
    expect(result.textContent).toContain('INSUFFICIENT EVIDENCE')
    expect(result.textContent).not.toMatch(/proposed amount|\bBUY\b|\bSELL\b/)
  })

  it('does not acquire evidence until the Owner explicitly requests it', async () => {
    const price = { value: 140, source: 'identified-fixture', asOf: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }
    const discovery = { evaluatedCount: 3, qualified: [{ ...candidate('AAPL', 'QUALIFIED', 'BUY', 100), summary: { price } }],
      watch: [{ ...candidate('MSFT', 'WATCH', 'WAIT', 80), summary: { price } }],
      blocked: [candidate('NVDA', 'BLOCKED', 'INSUFFICIENT_EVIDENCE', null, [{ stage: 'riskLiquidity', reason: 'Eligible liquidity evidence is required.' }])] }
    const request = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery').mockResolvedValue(discovery)
    const view = render(<LongTermOpportunityPanel />)
    expect(request).not.toHaveBeenCalled()
    expect(view.textContent).toContain('has not been run')
    await act(async () => { portfolioEvaluationButton(view).click(); await new Promise((resolve) => globalThis.setTimeout(resolve, 0)) })
    expect(request).toHaveBeenCalledOnce()
    expect(view.textContent).toContain('1 qualified · 1 watch · 1 blocked')
    expect(view.textContent).toContain('AAPL · BUY')
    expect(view.textContent).toContain('MSFT · WAIT')
    expect(view.textContent).toContain('Eligible liquidity evidence is required.')
    expect(view.querySelector('a[href="/research/AAPL"]')).not.toBeNull()
    expect(view.textContent).toContain('live broker execution disabled')
  })

  it('shows an explicit unavailable state without fabricating candidates', async () => {
    vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery').mockRejectedValue(new Error('evidence unavailable'))
    const view = render(<LongTermOpportunityPanel />)
    await act(async () => { portfolioEvaluationButton(view).click(); await new Promise((resolve) => globalThis.setTimeout(resolve, 0)) })
    expect(view.querySelector('[role="alert"]').textContent).toContain('evidence unavailable')
    expect(view.textContent).not.toContain('qualified ·')
  })

  it('lets the Owner swap verified research symbols without exceeding the cap or starting an automatic request', async () => {
    const request = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery').mockResolvedValue({
      evaluatedCount: 2, qualified: [], watch: [], blocked: [],
    })
    const view = render(<LongTermOpportunityPanel />)
    const option = (symbol) => view.querySelector(`input[value="${symbol}"]`)
    expect(option('SPCX')).toBeNull()
    expect(option('QQQ')).toBeNull()
    expect(option('VTI').checked).toBe(true)
    expect(option('NVDA').disabled).toBe(true)
    act(() => option('MSFT').click())
    expect(option('NVDA').disabled).toBe(false)
    act(() => option('NVDA').click())
    expect(option('MSFT').disabled).toBe(true)
    expect(request).not.toHaveBeenCalled()
    await act(async () => portfolioEvaluationButton(view).click())
    expect(request).toHaveBeenCalledExactlyOnceWith(['VTI', 'AAPL', 'NVDA'])
    expect(view.textContent).toContain('2 company candidates')
    act(() => option('NVDA').click())
    expect(view.textContent).not.toContain('2 company candidates')
    expect(request).toHaveBeenCalledOnce()
  })

  it('uses an authenticated GET request with only the bounded symbol universe', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true,
      data: { longTermOpportunityDiscovery: { evaluatedCount: 0, qualified: [], watch: [], blocked: [] } } }) }))
    const client = createWorkspaceApiClient({ fetchImpl, accessTokenProvider: () => 'access-token' })
    await client.getLongTermOpportunityDiscovery()
    expect(fetchImpl).toHaveBeenCalledOnce()
    const [url, options] = fetchImpl.mock.calls[0]
    expect(url).toContain('/long-term-opportunity-discovery?')
    expect(url).toContain('symbols=VTI%2CAAPL%2CMSFT')
    expect(options).toMatchObject({ method: 'GET', headers: { authorization: 'Bearer access-token' } })
    expect(options.body).toBeUndefined()
  })

  it('presents a reviewed fund allocation and qualified company plans from the same Owner-triggered scan', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
    const expiresAt = '2026-11-29T12:01:30Z'
    const request = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery').mockResolvedValue({ evaluatedCount: 2,
      qualified: [{ ...candidate('AAPL', 'QUALIFIED', 'BUY', 100), proposedPlan: { proposedAmountUsd: 45, proposedShareQuantity: 0.3, limitPriceUsd: 150,
        beforeIssuerAllocationPercent: 0, afterIssuerAllocationPercent: 9, quoteExpiresAt: expiresAt } }],
      watch: [], blocked: [], portfolioOverview: { cashUsd: 200, asOfDate: '2026-11-29', holdings: [] },
      fundAllocationOpportunity: { recommendation: 'ADD', fundAllocation: { targetPercent: 60, currentPercent: 51 },
        price: { expiresAt }, sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 40, proposedShareQuantity: 0.1, limitPriceUsd: 400,
          beforeIssuerAllocationPercent: 51, afterIssuerAllocationPercent: 59 } } })
    const view = render(<LongTermOpportunityPanel />)
    expect(request).not.toHaveBeenCalled()
    await act(async () => portfolioEvaluationButton(view).click())
    const allocation = view.querySelector('[aria-label="VTI allocation check"]')
    expect(allocation.textContent).toContain('Reviewed target 60%')
    expect(allocation.textContent).toContain('$40.00 proposed · 0.1 shares · limit $400.00')
    expect(allocation.textContent).toContain('from 51.00% to 59.00% at the quoted price')
    expect(allocation.textContent).toContain('$160.00 before costs')
    expect(allocation.querySelector('a[href="/research/VTI"]')).not.toBeNull()
    expect(view.textContent).toContain('$45.00 proposed · 0.3 shares · limit $150.00')
    expect(view.textContent).toContain('from 0.00% to 9.00% at the quoted price')
    expect(view.textContent).toContain('$155.00 before costs')
    expect(view.textContent).toContain('Each proposal uses the same reported cash independently.')
    expect(view.textContent).toContain('2 company candidates')
  })

  it('shows the held-company reason, sale terms and source inside the existing opportunity workflow', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
    const price = { value: 400, source: 'fixture-provider', mic: 'XNAS', asOf: '2026-11-29T12:00:00Z', expiresAt: '2026-11-29T12:01:30Z' }
    const view = render(<LongTermOpportunityPanel state={{ discovery: { evaluatedCount: 2, qualified: [], watch: [], blocked: [],
      holdingReviews: [{ symbol: 'AAPL', recommendation: 'REDUCE', price, quoteExpiresAt: price.expiresAt, reasons: ['Allocation exceeds the reviewed limit.'],
        plannedSale: { estimatedGrossProceedsUsd: 100, proposedShareQuantity: 0.25, minimumPriceUsd: 370, afterIssuerAllocationPercent: 25 } },
      { symbol: 'MSFT', recommendation: 'SELL', price, quoteExpiresAt: price.expiresAt, reasons: ['The reviewed thesis no longer holds.'], plannedSale: null,
        sizingLimitation: 'Review the reported share quantity in Fidelity.' }] } }} />)
    expect(view.textContent).toContain('AAPL · REDUCE')
    expect(view.textContent).toContain('0.25 shares · estimated gross proceeds $100.00')
    expect(view.textContent).toContain('Minimum price $370.00')
    expect(view.textContent).toContain('MSFT · SELL')
    expect(view.textContent).toContain('Review the reported share quantity in Fidelity.')
    expect(view.querySelectorAll('time')).toHaveLength(4)
    expect(view.querySelectorAll('a[href="/research/MSFT"]')).toHaveLength(1)
  })

  it('withdraws advice and terms for each expired review at its own deadline without requesting market data', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
    const request = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery').mockResolvedValue(null)
    const expiresAt = '2026-11-29T12:00:03Z'
    const quoteExpiresAt = '2026-11-29T12:01:30Z'
    const view = render(<LongTermOpportunityPanel state={{ discovery: { evaluatedCount: 2,
      qualified: [{ ...candidate('MSFT', 'QUALIFIED', 'BUY', 100),
        summary: { reasons: ['The modeled price meets the review range.'], risks: ['Future margins are uncertain.'],
          price: { value: 140, source: 'identified-fixture', asOf: '2026-11-29T12:00:00Z', expiresAt: quoteExpiresAt } },
        proposedPlan: { proposedAmountUsd: 45, proposedShareQuantity: 0.3, limitPriceUsd: 150,
          beforeIssuerAllocationPercent: 0, afterIssuerAllocationPercent: 9, quoteExpiresAt: '2026-11-29T12:00:01Z',
          vtiIssuerExposure: { sourceUrl: 'https://www.sec.gov/fixture-vti', asOfDate: '2026-09-30',
            expiresAt: '2026-11-29T12:00:00.500Z', beforePercent: 2, afterPercent: 11 } } }],
      watch: [], blocked: [], portfolioOverview: { cashUsd: 200, asOfDate: '2026-11-29', holdings: [] },
      capitalAlternatives: { availableCashUsd: 200, asOfDate: '2026-11-29', expiresAt: '2026-11-29T12:00:01Z', alternatives: [
        { symbol: 'MSFT', recommendation: 'BUY', proposedAmountUsd: 45, proposedShareQuantity: 0.3, limitPriceUsd: 150, cashRemainingUsd: 155 },
        { symbol: 'VTI', recommendation: 'ADD', proposedAmountUsd: 40, proposedShareQuantity: 0.1, limitPriceUsd: 400, cashRemainingUsd: 160 },
      ] },
      fundAllocationOpportunity: { recommendation: 'ADD',
        price: { expiresAt: quoteExpiresAt }, fundAllocation: { targetPercent: 60, currentPercent: 51 },
        portfolioPricing: { expiresAt: quoteExpiresAt, positions: [{ expiresAt: '2026-11-29T12:00:02Z' }] },
        sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 40, proposedShareQuantity: 0.1, limitPriceUsd: 400,
          beforeIssuerAllocationPercent: 51, afterIssuerAllocationPercent: 59 } },
      holdingReviews: [{ symbol: 'AAPL', recommendation: 'REDUCE', reasons: ['Allocation exceeds the reviewed limit.'],
        price: { value: 400, source: 'fixture-provider', mic: 'XNAS', asOf: '2026-11-29T12:00:00Z', expiresAt: '2026-11-29T12:01:30Z' },
        quoteExpiresAt: expiresAt,
        plannedSale: { estimatedGrossProceedsUsd: 100, proposedShareQuantity: 0.25, minimumPriceUsd: 370 } }] } }} />)
    const fund = view.querySelector('[aria-label="VTI allocation check"]')
    const comparison = view.querySelector('[aria-label="Compare uses of reported cash"]')
    expect(comparison.textContent).toContain('Keep cash · $200.00 remaining')
    expect(comparison.textContent).toContain('$155.00 remaining before costs')
    expect(comparison.textContent).toContain('$160.00 remaining before costs')
    expect(view.textContent).toContain('MSFT · BUY')
    expect(view.textContent).toContain('$45.00 proposed')
    expect(view.textContent).toContain('Quote $140.00 from identified-fixture')
    expect(view.textContent).toContain('Future margins are uncertain.')
    expect(fund.querySelector('strong').textContent).toBe('ADD')
    expect(fund.textContent).toContain('$40.00 proposed')
    expect(view.textContent).toContain('AAPL · REDUCE')
    expect(view.textContent).toContain('gross proceeds $100.00')
    expect(view.textContent).toContain('2.00% → 11.00%')
    act(() => vi.advanceTimersByTime(501))
    expect(view.textContent).not.toContain('2.00% → 11.00%')
    expect(view.textContent).toContain('$45.00 proposed')
    act(() => vi.advanceTimersByTime(500))
    expect(view.querySelector('[aria-label="Compare uses of reported cash"]')).toBeNull()
    expect(view.textContent).toContain('MSFT · Review needs refresh')
    expect(view.textContent).not.toContain('MSFT · BUY')
    expect(view.textContent).not.toContain('$45.00 proposed')
    expect(view.textContent).not.toContain('$155.00 before costs')
    expect(view.textContent).not.toContain('from 0.00% to 9.00%')
    expect(view.textContent).not.toContain('margin of safety 30%')
    expect(view.textContent).not.toContain('Quote $140.00 from identified-fixture')
    expect(view.textContent).toContain('Future margins are uncertain.')
    expect(fund.textContent).toContain('$40.00 proposed')
    expect(view.textContent).toContain('gross proceeds $100.00')
    act(() => vi.advanceTimersByTime(1000))
    expect(fund.querySelector('strong').textContent).toBe('Review needs refresh')
    expect(fund.textContent).toContain('direct allocation unavailable')
    expect(fund.textContent).not.toContain('$40.00 proposed')
    expect(fund.textContent).not.toContain('$160.00 before costs')
    expect(fund.textContent).not.toContain('from 51.00% to 59.00%')
    expect(view.textContent).toContain('gross proceeds $100.00')
    act(() => vi.advanceTimersByTime(1000))
    expect(view.textContent).toContain('AAPL · Review needs refresh')
    expect(view.textContent).not.toContain('AAPL · REDUCE')
    expect(view.textContent).not.toContain('Quote $400.00 from fixture-provider')
    expect(view.textContent).not.toContain('gross proceeds $100.00')
    expect(view.textContent).not.toContain('Allocation exceeds the reviewed limit.')
    expect(view.textContent).toContain('Refresh the evaluation for current proposal terms.')
    expect(view.querySelector('a[href="/research/AAPL"]')).not.toBeNull()
    expect(request).not.toHaveBeenCalled()
  })

  it('withholds action labels and sizing when the supplied evidence deadlines are missing or invalid', () => {
    const view = render(<LongTermOpportunityPanel state={{ discovery: { evaluatedCount: 1,
      qualified: [{ ...candidate('MSFT', 'QUALIFIED', 'BUY', 100), proposedPlan: { proposedAmountUsd: 45, quoteExpiresAt: 'invalid' } }],
      watch: [], blocked: [], fundAllocationOpportunity: { recommendation: 'ADD',
        sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 40 } } } }} />)
    expect(view.textContent).toContain('MSFT · Review needs refresh')
    expect(view.querySelector('[aria-label="VTI allocation check"] strong').textContent).toBe('Review needs refresh')
    expect(view.textContent).not.toContain('$45.00 proposed')
    expect(view.textContent).not.toContain('$40.00 proposed')
  })

  it('keeps reported cash and quantities while withdrawing expired portfolio values and fund exposure', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
    const view = render(<LongTermOpportunityPanel state={{ discovery: { evaluatedCount: 2, qualified: [], watch: [], blocked: [],
      portfolioOverview: { status: 'MARKED', cashUsd: 100, asOfDate: '2026-11-29', totalMarkedValueUsd: 300,
        holdings: [{ symbol: 'AAPL', quantity: 1, valueUsd: 100, directAllocationPercent: 33.33, mark: { source: 'fixture-feed', expiresAt: '2026-11-29T12:00:01Z' } },
          { symbol: 'VTI', quantity: 0.25, valueUsd: 100, directAllocationPercent: 33.33, mark: { source: 'fixture-feed', expiresAt: '2026-11-29T12:01:00Z' } }],
        downsideScenarios: [{ holdingsDeclinePercent: 30, lossUsd: 60, accountDeclinePercent: 20, scenarioValueUsd: 240 }],
        vtiLookThrough: { sourceUrl: 'https://investor.vanguard.com/', asOfDate: '2026-08-31', expiresAt: '2026-11-29T12:00:00.650Z',
          exposure: [{ symbol: 'AAPL', throughVtiPercent: 2.1, minimumCombinedPercent: 35.43 }] } } } }} />)
    const portfolio = view.querySelector('[aria-label="Roth IRA portfolio overview"]')
    expect(portfolio.textContent).toContain('$300.00')
    expect(portfolio.textContent).toContain('35.43%')
    expect(portfolio.textContent).toContain('Holdings down 30% · account down $60.00 (20.00%) · estimated value $240.00')
    act(() => vi.advanceTimersByTime(651))
    expect(portfolio.textContent).not.toContain('35.43%')
    expect(portfolio.textContent).toContain('$300.00')
    expect(portfolio.textContent).toContain('Hypothetical portfolio downside')
    act(() => vi.advanceTimersByTime(350))
    expect(portfolio.textContent).toContain('Owner-reported cash $100.00')
    expect(portfolio.textContent).toContain('AAPL · 1 share')
    expect(portfolio.textContent).not.toContain('$300.00')
    expect(portfolio.textContent).not.toContain('35.43%')
    expect(portfolio.textContent).not.toContain('33.33%')
    expect(portfolio.textContent).not.toContain('Hypothetical portfolio downside')
    expect(portfolio.textContent).not.toContain('$240.00')
  })
})
