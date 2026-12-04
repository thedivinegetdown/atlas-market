import{act}from'react';import{createRoot}from'react-dom/client';import{afterEach,describe,expect,it,vi}from'vitest';import{PaperPerformanceReviewPanel,ReportSections}from'../src/workspaces/Reports/reportSections.jsx'
let root,container;function render(e){container=document.createElement('div');document.body.appendChild(container);root=createRoot(container);act(()=>root.render(e));return container}afterEach(()=>{act(()=>root?.unmount());container?.remove()});const review={status:'INSUFFICIENT_SAMPLE',sample:{completedTrades:3,status:'INSUFFICIENT_SAMPLE'},performance:{winRate:67,expectancyPerTrade:10,profitFactor:2,netRealizedPnl:30,maximumDrawdownPct:2},recentTrend:'INSUFFICIENT_DATA',feedback:['Insufficient sample; continue paper observation.'],strategies:[],qualityBands:[],trendRegimes:[],forwardObservation:{status:'NOT_STARTED',sessionsElapsed:0,completedOutcomes:0,minimumSessions:20,minimumOutcomes:30,blockers:['deterministic_exit_policy_required'],reviewClassification:null}}
describe('paper performance UI',()=>{it('renders loading and error states',()=>{expect(render(<PaperPerformanceReviewPanel state={{isLoading:true}}/>).querySelector('[role=status]').textContent).toContain('Loading');act(()=>root.unmount());root=createRoot(container);act(()=>root.render(<PaperPerformanceReviewPanel state={{isLoading:false,error:'failed'}}/>));expect(container.querySelector('[role=alert]')).toBeTruthy()});it('renders empty and insufficient sample states',()=>{expect(render(<PaperPerformanceReviewPanel state={{isLoading:false,review:null}}/>).textContent).toContain('No paper performance');act(()=>root.unmount());root=createRoot(container);act(()=>root.render(<PaperPerformanceReviewPanel state={{isLoading:false,review}}/>));expect(container.textContent).toContain('Small sample');expect(container.textContent).toContain('PAPER ONLY');expect(container.textContent).toContain('NO OPTIMIZATION DURING OBSERVATION');expect(container.textContent).toContain('0/20');expect(container.textContent).toContain('0/30');expect(container.textContent).toContain('No profitability classification')});it('renders completed metrics and feedback',()=>{const r={...review,status:'HEALTHY',sample:{completedTrades:30,status:'DEVELOPING'},recentTrend:'STABLE'};const v=render(<PaperPerformanceReviewPanel state={{isLoading:false,review:r}}/>);expect(v.textContent).toContain('30 completed');expect(v.textContent).toContain('67%')})})

describe('paper report history', () => {
  const learning = { status: 'INSUFFICIENT_EVIDENCE', sample: { status: 'INSUFFICIENT_SAMPLE', completedTrades: 3 },
    qualityCalibration: { groups: [] }, strategyEvidence: [], coverage: {}, regimeEvidence: { trend: [], volatility: [], risk: [] },
    observations: [], reviewActions: [] }
  const oldCutoff = '2026-09-24T23:59:59.999Z'
  const laterCutoff = '2026-09-25T23:59:59.999Z'
  const flush = () => act(async () => vi.runOnlyPendingTimersAsync())

  function selectDate(date) {
    const form = container.querySelector('form')
    form.querySelector('input').value = date
    act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  }

  function responseFor(url, asOf, status = 'COMPLETE') {
    const completedTrades = asOf === oldCutoff ? 3 : asOf === laterCutoff ? 4 : 9
    const base = url.pathname.endsWith('/paper-learning') ? learning : review
    return Response.json({ ok: true, data: { ...base, sample: { ...base.sample, completedTrades },
      history: asOf ? { asOf, latest: false, status } : { latest: true, status }, forwardObservation: asOf ? null : review.forwardObservation } })
  }

  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it('loads only scoped investment coverage on request, with WAIT reviews separate from purchases', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    let available = false
    const fetch = vi.fn(async (path) => {
      const url = new URL(path, 'https://workspace.invalid')
      if (!url.pathname.endsWith('/long-term-recommendation-records')) return responseFor(url, null)
      const data = { readOnly: true, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT',
        reviewCoverage: { windowDays: 90, from: '2026-09-05T21:00:00.000Z', through: '2026-12-04T21:00:00.000Z', unclassified: 0,
          counts: [{ action: 'WAIT', saved: 3, observed: 2 }, { action: 'BUY', saved: 1, observed: 0 }] } }
      return Response.json({ ok: true, data: available ? data : { ...data, accountId: 'paper-portfolio' } })
    })
    vi.stubGlobal('fetch', fetch)
    const view = render(<ReportSections />)
    await flush()
    const panel = view.querySelector('#investment-review-coverage')
    expect(fetch).toHaveBeenCalledTimes(2)
    act(() => panel.querySelector('button').click())
    await flush()
    expect(panel.querySelector('[role="alert"]').textContent).toContain('unavailable')
    expect(panel.textContent).not.toContain('3 saved reviews')

    available = true
    act(() => panel.querySelector('button').click())
    await flush()
    const [path, options] = fetch.mock.calls.at(-1)
    const url = new URL(path, 'https://workspace.invalid')
    expect(url.pathname).toContain('/long-term-recommendation-records')
    expect(Object.fromEntries(url.searchParams)).toEqual({ organizationId: 'org-atlas-local', view: 'coverage' })
    expect(options.method).toBe('GET')
    expect(panel.textContent).toContain('WAIT · 2 of 3 saved reviews with a price follow-up')
    expect(panel.textContent).toContain('BUY · 0 of 1 saved review with a price follow-up')
    expect(panel.querySelector('time').dateTime).toBe('2026-09-05T21:00:00.000Z')
    expect(panel.querySelector('[role="alert"]')).toBeNull()
  })

  it('applies one UTC cutoff across the panels without duplicate reads or stale responses', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-12-04T00:15:00.000Z'))
    const lateResponses = []
    const fetch = vi.fn(async (path) => {
      const url = new URL(path, 'https://workspace.invalid')
      const asOf = url.searchParams.get('asOf')
      if (asOf === oldCutoff) return new Promise((resolve) => lateResponses.push(() => resolve(responseFor(url, asOf))))
      return responseFor(url, asOf, asOf ? 'INCOMPLETE' : 'COMPLETE')
    })
    vi.stubGlobal('fetch', fetch)

    const view = render(<ReportSections />)
    await flush()
    expect(view.querySelector('input').max).toBe('2026-12-03')
    expect(view.querySelector('#paper-performance-review').textContent).toContain('9 completed trades')
    expect(view.querySelector('#forward-evidence-heading')).not.toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
    selectDate('2026-12-04')
    await flush()
    expect(fetch).toHaveBeenCalledTimes(2)

    selectDate('2026-09-24')
    await flush()
    expect(view.querySelector('#paper-performance-review').textContent).toContain('Loading')
    expect(view.querySelector('#forward-evidence-heading')).toBeNull()
    expect(view.querySelector('#decision-quality').textContent).toContain('Loading')
    expect(lateResponses).toHaveLength(2)
    selectDate('2026-09-25')
    await flush()
    expect(view.textContent).toContain('Historical paper reports through the end of 2026-09-25 UTC.')
    expect(view.textContent).toContain('Execution history is incomplete for this cutoff. Account drawdown is unavailable.')
    expect(view.querySelector('#paper-performance-review').textContent).toContain('4 completed trades')
    expect(view.querySelector('#paper-learning').textContent).toContain('4 realized trades')
    expect(view.querySelector('#decision-quality').textContent).not.toContain('null%')
    await act(async () => lateResponses.forEach((resolve) => resolve()))
    expect(view.querySelector('#paper-performance-review').textContent).toContain('4 completed trades')
    expect(view.querySelector('#paper-learning').textContent).toContain('4 realized trades')
    expect(view.querySelector('#forward-evidence-heading')).toBeNull()

    act(() => [...view.querySelectorAll('button')].find((button) => button.textContent === 'Use latest').click())
    await flush()
    expect(view.querySelector('#paper-performance-review').textContent).toContain('9 completed trades')
    expect(view.querySelector('#forward-evidence-heading')).not.toBeNull()
    expect(fetch.mock.calls.map(([path, options]) => {
      const url = new URL(path, 'https://workspace.invalid')
      return [url.pathname.split('/').at(-1), url.searchParams.get('asOf'), url.searchParams.get('accountId'), options.method]
    })).toEqual([null, oldCutoff, laterCutoff, null].flatMap((asOf) =>
      ['paper-performance-review', 'paper-learning'].map((path) => [path, asOf, 'paper-portfolio', 'GET'])))
  })

  it('withholds current snapshots returned by a server that does not honor the cutoff', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-12-04T00:15:00.000Z'))
    vi.stubGlobal('fetch', vi.fn(async (path) => responseFor(new URL(path, 'https://workspace.invalid'), null)))
    const view = render(<ReportSections />)
    await flush()
    selectDate('2026-09-24')
    await flush()
    expect(view.querySelector('#paper-performance-review [role="alert"]').textContent).toContain('unavailable')
    expect(view.querySelector('#paper-learning [role="alert"]').textContent).toContain('unavailable')
    expect(view.querySelector('#decision-quality [role="alert"]').textContent).toContain('unavailable')
    expect(view.querySelector('#forward-evidence-heading')).toBeNull()
    expect(view.textContent).not.toContain('9 completed trades')
  })
})
