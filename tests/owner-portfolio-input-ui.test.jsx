import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { LongTermHoldingChecks, OwnerPortfolioInputPanel } from '../src/workspaces/Portfolio/PortfolioWorkspace.jsx'
import { workspaceApiClient } from '../src/api/workspaceApiClient.js'
import { ContributionPlanningPanel } from '../src/workspaces/Portfolio/ContributionPlanningPanel.jsx'

let root
let container

function render(state) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<OwnerPortfolioInputPanel decisionDomain="LONG_TERM_INVESTMENT" state={state} />))
}

function button(label) {
  return [...container.querySelectorAll('button')].find((item) => item.textContent === label)
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  vi.restoreAllMocks()
})

describe('Owner portfolio input presentation', () => {
  it('models explicit example targets independently with no financial or market requests', () => {
    const read = vi.spyOn(workspaceApiClient, 'getInvestmentAccountContext')
    const save = vi.spyOn(workspaceApiClient, 'saveInvestmentAccountContext')
    const evaluate = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root.render(<ContributionPlanningPanel now="2026-12-27T01:00:00.000Z" />))
    expect(container.textContent).toContain('$200.00 cash remaining')
    act(() => button('Broad market with growth tilt example').click())
    expect(container.textContent).toContain('$0.00 cash remaining')
    expect(container.textContent).toContain('$140.00 modeled · 0.56 shares')
    expect(container.textContent).toContain('$40.00 modeled · 0.08 shares')
    expect(container.textContent).toContain('through VTI and QQQ')
    act(() => button('Broad market example').click())
    expect(container.textContent).toContain('$200.00 modeled · 0.8 shares')
    expect(read).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(evaluate).not.toHaveBeenCalled()
  })

  it('requires two-step Human Save Review and preserves unverified/manual boundaries', async () => {
    const save = vi.fn(async () => ({ savedRecord: { id: 'snapshot-v1' }, idempotent: false }))
    render({ loading: false, saving: false, error: null, saveResult: null, save,
      context: { latest: { id: 'snapshot-v0', payload: { snapshot: { decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2026-11-29', cashUsd: 200,
        totalContributionsUsd: 200, holdings: [{ symbol: 'AAPL', quantity: 0.5, averageCostUsd: 190 }], fractionalPlanningSymbols: ['AAPL'],
        vtiTargetAllocationPercent: 60 } } } } })
    expect(container.textContent).toContain('OWNER REPORTED / UNVERIFIED')
    expect(container.textContent).toContain('not synchronized with Fidelity')
    expect(container.textContent).toContain('Latest saved snapshot: 2026-11-29')
    expect(save).not.toHaveBeenCalled()
    act(() => button('Review Owner Inputs').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(save).not.toHaveBeenCalled()
    expect(container.querySelector('[role="dialog"]').textContent).toContain('does not contact Fidelity')
    expect(container.querySelector('[role="dialog"]').textContent).toContain('Fractional-share planning symbols: AAPL')
    expect(container.querySelector('[role="dialog"]').textContent).toContain('VTI target allocation: 60%')
    await act(async () => button('Confirm Save Review').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ accountId: 'fidelity-roth-ira', cashUsd: 200,
      holdings: [expect.objectContaining({ symbol: 'AAPL', quantity: 0.5 })], fractionalPlanningSymbols: ['AAPL'], vtiTargetAllocationPercent: 60,
      evidenceClassification: 'OWNER_REPORTED_UNVERIFIED' }))
    expect(container.textContent).toContain('LIVE_BROKER_EXECUTION=NEVER')
  })

  it('does not submit empty input and retains a one-column mobile holding contract', () => {
    const save = vi.fn()
    render({ loading: false, saving: false, error: null, saveResult: null, save, context: null })
    act(() => button('Review Owner Inputs').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(container.querySelector('[role="alert"]').textContent).toContain('portfolio snapshot empty')
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(save).not.toHaveBeenCalled()
    const css = readFileSync('src/App.css', 'utf8')
    expect(css).toMatch(/@media \(max-width: 760px\)[\s\S]*\.owner-holding-row\s*\{[^}]*grid-template-columns:\s*1fr/)
  })

  it('checks only explicitly selected supported holdings and loads scoped alerts on demand', async () => {
    const check = vi.spyOn(workspaceApiClient, 'checkLongTermHolding').mockResolvedValue({ monitoring: { symbol: 'AAPL', status: 'MATERIAL_CHANGE',
      limitations: [], event: { reasons: ['Revenue changed -21.7% year over year.'], sourceUrl: 'https://www.sec.gov/Archives/edgar/data/320193/' } }, notificationStatus: 'created' })
    const alerts = vi.spyOn(workspaceApiClient, 'getLongTermHoldingNotifications').mockResolvedValue([{ id: 'alert-1', title: 'AAPL filing needs review', status: 'unread', message: 'Annual revenue declined.' }])
    container = document.createElement('div')
    root = createRoot(container)
    act(() => root.render(<LongTermHoldingChecks holdings={[{ symbol: 'AAPL' }, { symbol: 'SPCX' }]} />))
    expect([...container.querySelectorAll('option')].map((item) => item.value)).toEqual(['AAPL'])
    expect(check).not.toHaveBeenCalled()
    expect(alerts).not.toHaveBeenCalled()
    await act(async () => button('Check filing changes').click())
    expect(check).toHaveBeenCalledExactlyOnceWith('AAPL')
    expect(container.textContent).toContain('Revenue changed -21.7% year over year.')
    expect(container.querySelector('a').href).toContain('sec.gov')
    await act(async () => button('Load saved holding alerts').click())
    expect(alerts).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('AAPL filing needs review')
  })

  it('checks a saved VTI holding only on request and shows allocation and quote provenance', async () => {
    const check = vi.spyOn(workspaceApiClient, 'checkLongTermHolding').mockResolvedValue({ notificationStatus: 'created',
      monitoring: { symbol: 'VTI', status: 'ABOVE_TARGET', allocation: { currentPercent: 80, targetPercent: 60 }, limitations: [],
        price: { value: 400, source: 'test-feed', asOf: '2026-11-30T18:00:00.000Z' } } })
    container = document.createElement('div')
    root = createRoot(container)
    act(() => root.render(<LongTermHoldingChecks holdings={[{ symbol: 'VTI' }]} />))
    expect(check).not.toHaveBeenCalled()
    await act(async () => button('Check VTI allocation').click())
    expect(check).toHaveBeenCalledExactlyOnceWith('VTI')
    expect(container.textContent).toContain('Direct VTI allocation 80.00% · reviewed target 60.00%')
    expect(container.textContent).toContain('Quote 400 USD from test-feed')
  })

  it('shows a stale filing as missing evidence rather than a change in fundamentals', async () => {
    vi.spyOn(workspaceApiClient, 'checkLongTermHolding').mockResolvedValue({ notificationStatus: 'created',
      monitoring: { symbol: 'AAPL', status: 'EVIDENCE_UNAVAILABLE', limitations: [], event: null, asOf: '2026-11-30T18:00:00.000Z',
        evidenceGap: { status: 'STALE', filingAgeDays: 142, reasons: ['The latest SEC filings fall outside the current evidence window.'] } } })
    container = document.createElement('div')
    root = createRoot(container)
    act(() => root.render(<LongTermHoldingChecks holdings={[{ symbol: 'AAPL' }]} />))
    await act(async () => button('Check filing changes').click())
    const result = container.querySelector('[aria-label="Fundamental check result"]')
    expect(result.textContent).toContain('The latest SEC filings fall outside the current evidence window.')
    expect(result.textContent).toContain('Atlas could not assess financial changes from this evidence.')
    expect(result.textContent).toContain('Latest supported filing age 142 days.')
    expect(result.querySelector('time').dateTime).toBe('2026-11-30T18:00:00.000Z')
  })

  it('runs a separate company concentration check on request', async () => {
    const check = vi.spyOn(workspaceApiClient, 'checkLongTermHolding').mockResolvedValue({ notificationStatus: 'created',
      monitoring: { symbol: 'AAPL', checkType: 'concentration', status: 'ABOVE_LIMIT', allocation: { currentPercent: 50, limitPercent: 25 }, limitations: [],
        price: { value: 100, source: 'test-feed', asOf: '2026-11-30T18:00:00.000Z' } } })
    container = document.createElement('div')
    root = createRoot(container)
    act(() => root.render(<LongTermHoldingChecks holdings={[{ symbol: 'AAPL' }]} />))
    expect(check).not.toHaveBeenCalled()
    await act(async () => button('Check company concentration').click())
    expect(check).toHaveBeenCalledExactlyOnceWith('AAPL', 'concentration')
    expect(container.textContent).toContain('Direct AAPL allocation 50.00% · single-issuer limit 25.00%')
    expect(container.querySelector('[aria-label="Concentration check result"]')).not.toBeNull()
  })

  it('shows a valuation review with its filing, modeled limit and quote provenance', async () => {
    const check = vi.spyOn(workspaceApiClient, 'checkLongTermHolding').mockResolvedValue({ notificationStatus: 'created',
      monitoring: { symbol: 'AAPL', checkType: 'valuation', status: 'IN_REVIEW_RANGE', limitations: [],
        valuationReview: { baseUsd: 200, entryLimitUsd: 150, minimumMarginOfSafetyPercent: 25, sourceUrl: 'https://www.sec.gov/Archives/edgar/data/320193/' },
        price: { value: 145, source: 'test-feed', asOf: '2026-11-30T18:00:00.000Z' } } })
    container = document.createElement('div')
    root = createRoot(container)
    act(() => root.render(<LongTermHoldingChecks holdings={[{ symbol: 'AAPL' }]} />))
    expect(check).not.toHaveBeenCalled()
    await act(async () => button('Check valuation').click())
    expect(check).toHaveBeenCalledExactlyOnceWith('AAPL', 'valuation')
    const result = container.querySelector('[aria-label="Valuation check result"]')
    expect(result.textContent).toContain('Modeled base value $200.00 per share · review limit $150.00')
    expect(result.textContent).toContain('25% margin of safety')
    expect(result.querySelector('a').href).toContain('www.sec.gov')
  })

  it('shows saved schedules on demand and permits withdrawal when enrollment is disabled', async () => {
    const id = 'long-term-monitor-1234567890abcdef1234567890abcdef'
    const active = { id, symbol: 'AAPL', checkType: 'fundamentals', status: 'active', nextRunAt: '2026-12-05T19:00:00Z', lastOutcome: 'duplicate' }
    const list = vi.spyOn(workspaceApiClient, 'getLongTermMonitoringSchedules')
      .mockResolvedValueOnce({ enrollmentEnabled: false, schedules: [active] })
      .mockResolvedValueOnce({ enrollmentEnabled: false, schedules: [{ ...active, status: 'disabled' }] })
    const withdraw = vi.spyOn(workspaceApiClient, 'withdrawLongTermMonitoringSchedule').mockResolvedValue({ withdrawn: true })
    const enroll = vi.spyOn(workspaceApiClient, 'enrollLongTermMonitoringSchedule')
    container = document.createElement('div')
    root = createRoot(container)
    act(() => root.render(<LongTermHoldingChecks holdings={[]} />))
    expect(list).not.toHaveBeenCalled()
    act(() => container.querySelector('summary').click())
    await act(async () => button('Load monitoring schedules').click())
    expect(container.textContent).toContain('Daily enrollment is currently disabled')
    expect(container.textContent).toContain('Last outcome duplicate')
    expect(container.querySelector('time').dateTime).toBe(active.nextRunAt)
    expect(button('Review daily enrollment')).toBeUndefined()
    await act(async () => button('Withdraw AAPL Filing changes').click())
    expect(withdraw).toHaveBeenCalledExactlyOnceWith(id)
    expect(list).toHaveBeenCalledTimes(2)
    expect(enroll).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Monitoring schedule withdrawn')
    expect(button('Withdraw AAPL Filing changes')).toBeUndefined()
  })

  it('requires explicit review of a supported daily check before enrolling', async () => {
    const enrolled = { id: 'long-term-monitor-1234567890abcdef1234567890abcdef', symbol: 'VTI', checkType: 'fund_allocation', status: 'active' }
    const list = vi.spyOn(workspaceApiClient, 'getLongTermMonitoringSchedules')
      .mockResolvedValueOnce({ enrollmentEnabled: true, schedules: [] })
      .mockResolvedValueOnce({ enrollmentEnabled: true, schedules: [enrolled] })
    const enroll = vi.spyOn(workspaceApiClient, 'enrollLongTermMonitoringSchedule').mockResolvedValue({ scheduleId: enrolled.id })
    container = document.createElement('div')
    root = createRoot(container)
    act(() => root.render(<LongTermHoldingChecks holdings={[{ symbol: 'VTI' }]} />))
    act(() => container.querySelector('summary').click())
    await act(async () => button('Load monitoring schedules').click())
    act(() => button('Review daily enrollment').click())
    expect(container.querySelector('[role="dialog"]').textContent).toContain('Enroll VTI for a daily check (VTI allocation)')
    expect(enroll).not.toHaveBeenCalled()
    await act(async () => button('Confirm daily enrollment').click())
    expect(enroll).toHaveBeenCalledExactlyOnceWith({ symbol: 'VTI', checkType: 'fund_allocation' })
    expect(list).toHaveBeenCalledTimes(2)
    expect(button('Review daily enrollment').disabled).toBe(true)
    expect(container.textContent).toContain('Daily monitoring enrollment saved')
  })
})
