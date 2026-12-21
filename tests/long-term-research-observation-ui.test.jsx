import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { ResearchObservationPanel } from '../src/workspaces/Research/SymbolResearchWorkspace.jsx'
import { workspaceApiClient } from '../src/api/workspaceApiClient.js'
import { RESEARCH_OBSERVATION_ACCOUNT, RESEARCH_OBSERVATION_DOMAIN, RESEARCH_OBSERVATION_VERSION, RESEARCH_OBSERVATION_BOUNDARIES } from '../lib/intelligence/researchObservationContract.js'

const NOW = '2026-12-20T12:00:00Z'
const scope = { accountId: RESEARCH_OBSERVATION_ACCOUNT, decisionDomain: RESEARCH_OBSERVATION_DOMAIN, symbol: 'AAPL' }
const record = { id: 'research-fixture', payload: { ...scope, reviewedAt: NOW, evidence: { ...scope, version: RESEARCH_OBSERVATION_VERSION,
  eligibility: 'RESEARCH_QUALIFIED', observedAt: NOW, boundaries: RESEARCH_OBSERVATION_BOUNDARIES,
  sources: { price: null }, research: { stage: 'RESEARCH_QUALIFIED', asOf: '2026-09-30', freshness: 'FRESH', retrievedAt: NOW,
    expiresAt: '2026-12-20T18:00:00Z', sourceUrl: 'https://www.sec.gov/Archives/edgar/data/320193/fixture', reasons: [] } } } }
const sample = { id: 'sample-fixture', payload: { ...scope, recordId: record.id, observation: {
  observedAt: '2026-12-28T12:00:00Z', classification: 'RESEARCH_EVIDENCE_ONLY', status: 'RESEARCH_EVIDENCE_ONLY',
  research: { stage: 'SCREENED', freshness: 'UNKNOWN', reasons: ['Updated filing unavailable.'] }, boundaries: RESEARCH_OBSERVATION_BOUNDARIES,
} } }

describe('research performance observation panel', () => {
  let container
  let root
  afterEach(async () => {
    if (root) await act(async () => root.unmount())
    container?.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  it('requires explicit start and forward capture, shows immutable evidence and missing price or returns', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const start = vi.spyOn(workspaceApiClient, 'startResearchObservation').mockResolvedValue({ savedRecord: record })
    const capture = vi.spyOn(workspaceApiClient, 'captureResearchObservation').mockResolvedValue({ savedObservation: sample })
    const portfolio = vi.spyOn(workspaceApiClient, 'getInvestmentAccountContext')
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root.render(<ResearchObservationPanel symbol="AAPL" />))
    expect(start).not.toHaveBeenCalled()
    const button = label => [...container.querySelectorAll('button')].find(element => element.textContent === label)
    await act(async () => button('Confirm & start research observation').click())
    expect(start).toHaveBeenCalledExactlyOnceWith('AAPL')
    expect(button('Confirm & start research observation').disabled).toBe(true)
    expect(container.textContent).toContain('No qualifying reference price was captured')
    expect(container.textContent).toContain('Original research evidence')
    await act(async () => button('Confirm & capture research observation').click())
    expect(capture).toHaveBeenCalledExactlyOnceWith({ symbol: 'AAPL', recordId: record.id })
    expect(container.textContent).toContain('Insufficient observations')
    expect(container.textContent).toContain('Updated filing unavailable.')
    expect(container.textContent).toContain('Investment effectiveness requires broader forward evidence')
    expect(portfolio).not.toHaveBeenCalled()
  })

  it('requires explicit comparative capture and preserves the standalone VTI workflow', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const start = vi.spyOn(workspaceApiClient, 'startResearchObservation').mockRejectedValue(new Error('Fresh aligned quotes required'))
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root.render(<ResearchObservationPanel symbol="AAPL" />))
    const button = [...container.querySelectorAll('button')].find(element => element.textContent === 'Confirm & start VTI comparison')
    await act(async () => button.click())
    expect(start).toHaveBeenCalledExactlyOnceWith('AAPL', { requireAlignedBenchmark: true })
    expect(container.textContent).toContain('Fresh aligned quotes required')
    expect(container.textContent).not.toContain('Original observation')
    await act(async () => root.render(<ResearchObservationPanel key="VTI" symbol="VTI" />))
    expect(container.textContent).toContain('Confirm & start research observation')
    expect(container.textContent).not.toContain('Confirm & start VTI comparison')
  })
})
