import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import SymbolResearchWorkspace from '../src/workspaces/Research/SymbolResearchWorkspace.jsx'
import { workspaceApiClient } from '../src/api/workspaceApiClient.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { researchOverview } from './helpers/provisionalResearchFixtures.js'

let root
let container

function evidence() {
  return buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
}

function renderWorkspace(props = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<SymbolResearchWorkspace symbol="AAPL" initialOverview={researchOverview()}
    initialFundamentalEvidence={evidence()} autoLoad={false} {...props} />))
}

function button(label) {
  return [...container.querySelectorAll('button')].find((item) => item.textContent === label)
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Investment thesis Human Save Review', () => {
  it('requires explicit confirmation and records only the server-returned immutable version', async () => {
    const save = vi.spyOn(workspaceApiClient, 'saveReviewedInvestmentThesis').mockResolvedValue({
      savedVersion: { id: 'investment-thesis-reviewed-v1', payload: { symbol: 'AAPL', reviewedAt: '2026-11-29T20:00:00.000Z' } },
      idempotent: false,
      recommendationAuthority: false,
      governedTradingAuthority: false,
      liveBrokerExecution: 'NEVER',
    })
    renderWorkspace()

    expect(save).not.toHaveBeenCalled()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    act(() => button('Save Review').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(save).not.toHaveBeenCalled()
    expect(container.querySelector('[role="dialog"]').textContent).toContain('not a BUY, SELL, or trading authorization')

    await act(async () => button('Confirm Save Review').dispatchEvent(new MouseEvent('click', { bubbles: true })))

    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith({ symbol: 'AAPL', reviewFingerprint: expect.stringContaining('structured-investment-thesis-v1'),
      assumptionProfileVersion: 'aapl-valuation-assumptions-v1' })
    expect(container.querySelector('#investment-thesis').textContent).toContain('1 immutable reviewed version')
    expect(container.querySelector('#investment-thesis').textContent).toContain('Immutable reviewed thesis version saved')
    expect(container.querySelector('#investment-thesis').textContent).toContain('Recommendation and trading authority remain disabled')
  })

  it('shows scoped history without writing and surfaces stale-review failures without retrying', async () => {
    const stale = Object.assign(new Error('reviewed thesis evidence changed; review the current draft before saving'), { code: 'investment_thesis_review_stale' })
    const save = vi.spyOn(workspaceApiClient, 'saveReviewedInvestmentThesis').mockRejectedValue(stale)
    renderWorkspace({ initialInvestmentThesisHistory: [{ id: 'prior-version', payload: { symbol: 'AAPL', reviewedAt: '2026-11-28T18:00:00.000Z' } }] })

    expect(container.querySelector('#investment-thesis').textContent).toContain('1 immutable reviewed version')
    expect(container.querySelector('#investment-thesis').textContent).toContain('Latest reviewed version')
    expect(save).not.toHaveBeenCalled()
    act(() => button('Save Review').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await act(async () => button('Confirm Save Review').dispatchEvent(new MouseEvent('click', { bubbles: true })))

    expect(save).toHaveBeenCalledTimes(1)
    expect(container.querySelector('#investment-thesis [role="alert"]').textContent).toContain('evidence changed')
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('keeps the saved review date and invalidation criteria visible when current evidence is unavailable', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-03-01T20:00:00Z'))
    const save = vi.spyOn(workspaceApiClient, 'saveReviewedInvestmentThesis').mockResolvedValue(null)
    renderWorkspace({ initialFundamentalEvidence: null, initialInvestmentThesisHistory: [{ id: 'reviewed-version', payload: {
      symbol: 'AAPL', reviewedAt: '2026-11-29T20:00:00.000Z', thesis: { invalidationCriteria: [
        { key: 'losses', condition: 'Combined operating losses and negative cash flow require review.' },
      ] },
    } }] })
    const panel = container.querySelector('#investment-thesis')
    expect(panel.textContent).toContain('INSUFFICIENT EVIDENCE')
    expect(panel.textContent).toContain('Review due since')
    expect(panel.querySelector('time[datetime="2027-02-27T20:00:00.000Z"]')).not.toBeNull()
    expect(panel.textContent).toContain('Combined operating losses and negative cash flow require review.')
    expect(button('Save Review')).toBeUndefined()
    expect(save).not.toHaveBeenCalled()
  })

  it('loads current-symbol version history while keeping other-symbol rows out of the presentation', async () => {
    vi.spyOn(workspaceApiClient, 'getResearchHistory').mockResolvedValue(researchOverview())
    vi.spyOn(workspaceApiClient, 'getGovernedReviewPreparationStatus').mockResolvedValue({ observationCoverage: { checks: [] } })
    vi.spyOn(workspaceApiClient, 'getFundamentalResearchEvidence').mockResolvedValue({ fundamentalEvidence: evidence(), filingDocumentEvidence: null })
    const history = vi.spyOn(workspaceApiClient, 'getInvestmentThesisVersions').mockResolvedValue({ versions: [
      { id: 'aapl-version', payload: { symbol: 'AAPL', reviewedAt: '2026-11-29T20:00:00.000Z' } },
      { id: 'unexpected-msft-version', payload: { symbol: 'MSFT', reviewedAt: '2026-11-29T19:00:00.000Z' } },
    ] })
    const save = vi.spyOn(workspaceApiClient, 'saveReviewedInvestmentThesis')
    renderWorkspace({ autoLoad: true })

    await act(async () => new Promise((resolve) => globalThis.setTimeout(resolve, 20)))

    expect(history).toHaveBeenCalledWith('AAPL')
    expect(save).not.toHaveBeenCalled()
    expect(container.querySelector('#investment-thesis').textContent).toContain('1 immutable reviewed version')
  })
})
