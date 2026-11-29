import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { OwnerPortfolioInputPanel } from '../src/workspaces/Portfolio/PortfolioWorkspace.jsx'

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
})

describe('Owner portfolio input presentation', () => {
  it('requires two-step Human Save Review and preserves unverified/manual boundaries', async () => {
    const save = vi.fn(async () => ({ savedRecord: { id: 'snapshot-v1' }, idempotent: false }))
    render({ loading: false, saving: false, error: null, saveResult: null, save,
      context: { latest: { id: 'snapshot-v0', payload: { snapshot: { decisionDomain: 'LONG_TERM_INVESTMENT', asOfDate: '2026-11-29', cashUsd: 200,
        totalContributionsUsd: 200, holdings: [{ symbol: 'AAPL', quantity: 0.5, averageCostUsd: 190 }] } } } } })
    expect(container.textContent).toContain('OWNER REPORTED / UNVERIFIED')
    expect(container.textContent).toContain('not synchronized with Fidelity')
    expect(container.textContent).toContain('Latest saved snapshot: 2026-11-29')
    expect(save).not.toHaveBeenCalled()
    act(() => button('Review Owner Inputs').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(save).not.toHaveBeenCalled()
    expect(container.querySelector('[role="dialog"]').textContent).toContain('does not contact Fidelity')
    await act(async () => button('Confirm Save Review').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ accountId: 'fidelity-roth-ira', cashUsd: 200,
      holdings: [expect.objectContaining({ symbol: 'AAPL', quantity: 0.5 })], evidenceClassification: 'OWNER_REPORTED_UNVERIFIED' }))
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
})
