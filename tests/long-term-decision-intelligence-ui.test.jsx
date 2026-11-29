import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { LongTermDecisionPanel } from '../src/workspaces/Research/SymbolResearchWorkspace.jsx'
import { workspaceApiClient } from '../src/api/workspaceApiClient.js'

let root
let container

function render() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<LongTermDecisionPanel symbol="AAPL" />))
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  vi.restoreAllMocks()
})

describe('long-term Decision Intelligence presentation', () => {
  it('loads only on explicit request and displays policy-gated WAIT without action controls', async () => {
    const request = vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockResolvedValue({ recommendation: 'WAIT', recommendationEligibility: 'POLICY_NOT_AUTHORIZED',
      evidenceQuality: { completeness: '6/6', consistency: 'CONSISTENT', freshness: 'FRESH' }, price: { value: 180, source: 'fixture-provider', asOf: '2026-11-29T12:00:00Z' },
      valuation: { intrinsicValueRange: { low: 150, high: 220 } }, missingEvidence: [], sizing: { status: 'WITHHELD', reason: 'long-term action policy is not yet authorized' } })
    render()
    expect(request).not.toHaveBeenCalled()
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Evaluate long-term evidence').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(request).toHaveBeenCalledExactlyOnceWith('AAPL')
    expect(container.textContent).toContain('WAIT')
    expect(container.textContent).toContain('POLICY NOT AUTHORIZED')
    expect(container.textContent).toContain('6/6 evidence gates')
    expect(container.textContent).toContain('Model estimate, not a market fact')
    expect(container.textContent).toContain('amount unavailable · shares unavailable')
    expect(container.textContent).toContain('recommendation authority disabled')
    expect(container.textContent).not.toMatch(/place order|execute trade|connect fidelity/i)
  })

  it('presents exact insufficiency blockers as a valid result', async () => {
    vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockResolvedValue({ recommendation: 'INSUFFICIENT_EVIDENCE', recommendationEligibility: 'BLOCKED',
      evidenceQuality: { completeness: '4/6', consistency: 'INCOMPLETE', freshness: 'FRESH' }, price: null, valuation: null,
      missingEvidence: [{ key: 'reviewedThesis', reason: 'a matching immutable Human Save Review thesis version is required' },
        { key: 'ownerAccountContext', reason: 'a separated Owner-reported Roth IRA snapshot is required' }],
      sizing: { status: 'WITHHELD', reason: 'required evidence is incomplete' } })
    render()
    await act(async () => container.querySelector('button').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(container.textContent).toContain('INSUFFICIENT EVIDENCE')
    expect(container.textContent).toContain('reviewedThesis')
    expect(container.textContent).toContain('Owner-reported Roth IRA snapshot')
  })
})
