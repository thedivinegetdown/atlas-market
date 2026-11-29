import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { InvestmentWorkflowPanel } from '../src/workspaces/Portfolio/PortfolioWorkspace.jsx'
import { INVESTMENT_DECISION_DOMAINS } from '../lib/investment/investmentWorkflow.js'

let root
let container

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
})

function render(activeDomain, onSelect = vi.fn()) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<InvestmentWorkflowPanel activeDomain={activeDomain} onSelect={onSelect} />))
  return onSelect
}

describe('Investment workflow presentation', () => {
  it('defaults to a clearly bounded Roth IRA planning context', () => {
    const onSelect = render(INVESTMENT_DECISION_DOMAINS.LONG_TERM)
    expect(container.textContent).toContain('Fidelity Roth IRA')
    expect(container.textContent).toContain('≈ $200')
    expect(container.textContent).toContain('$20–$30 weekly')
    expect(container.textContent).toContain('not verified Fidelity balances')
    expect(container.textContent).toContain('LIVE_BROKER_EXECUTION=NEVER')
    const swing = [...container.querySelectorAll('[role="tab"]')].find((item) => item.textContent === 'Swing trading')
    act(() => swing.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(onSelect).toHaveBeenCalledWith(INVESTMENT_DECISION_DOMAINS.SWING)
  })

  it('presents the Individual account as a separate manual swing planning context', () => {
    render(INVESTMENT_DECISION_DOMAINS.SWING)
    expect(container.textContent).toContain('Fidelity Individual')
    expect(container.textContent).toContain('≈ $100')
    expect(container.textContent).toContain('$30 monthly')
    expect(container.textContent).toContain('verified technical setups')
    expect(container.textContent).toContain('Owner manual only')
  })
})
