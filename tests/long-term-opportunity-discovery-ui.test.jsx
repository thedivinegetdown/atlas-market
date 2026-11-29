import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWorkspaceApiClient, workspaceApiClient } from '../src/api/workspaceApiClient.js'
import { LongTermOpportunityPanel } from '../src/workspaces/Dashboard/dashboardSections.jsx'

let root; let container
function render(element) { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); act(() => root.render(element)); return container }
afterEach(() => { act(() => root?.unmount()); container?.remove(); vi.restoreAllMocks(); root = null; container = null })

function candidate(symbol, classification, recommendation, rankingScore = null, blockers = []) {
  return { symbol, classification, recommendation, rankingScore, blockers,
    scoreComponents: { marginOfSafetyPercent: rankingScore == null ? null : 30 } }
}

describe('Owner long-term opportunity presentation', () => {
  it('does not acquire evidence until the Owner explicitly requests it', async () => {
    const discovery = { evaluatedCount: 3, qualified: [candidate('AAPL', 'QUALIFIED', 'BUY', 100)],
      watch: [candidate('MSFT', 'WATCH', 'WAIT', 80)], blocked: [candidate('NVDA', 'BLOCKED', 'INSUFFICIENT_EVIDENCE', null, [{ stage: 'riskLiquidity' }])] }
    const request = vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery').mockResolvedValue(discovery)
    const view = render(<LongTermOpportunityPanel />)
    expect(request).not.toHaveBeenCalled()
    expect(view.textContent).toContain('has not been run')
    await act(async () => { view.querySelector('button').click(); await new Promise((resolve) => globalThis.setTimeout(resolve, 0)) })
    expect(request).toHaveBeenCalledOnce()
    expect(view.textContent).toContain('1 qualified · 1 watch · 1 blocked')
    expect(view.textContent).toContain('AAPL · BUY')
    expect(view.textContent).toContain('MSFT · WAIT')
    expect(view.textContent).toContain('Blocked: riskLiquidity')
    expect(view.querySelector('a[href="/research/AAPL"]')).not.toBeNull()
    expect(view.textContent).toContain('live broker execution NEVER')
  })

  it('shows an explicit unavailable state without fabricating candidates', async () => {
    vi.spyOn(workspaceApiClient, 'getLongTermOpportunityDiscovery').mockRejectedValue(new Error('evidence unavailable'))
    const view = render(<LongTermOpportunityPanel />)
    await act(async () => { view.querySelector('button').click(); await new Promise((resolve) => globalThis.setTimeout(resolve, 0)) })
    expect(view.querySelector('[role="alert"]').textContent).toContain('evidence unavailable')
    expect(view.textContent).not.toContain('qualified ·')
  })

  it('uses an authenticated GET request with only the bounded symbol universe', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true,
      data: { longTermOpportunityDiscovery: { evaluatedCount: 0, qualified: [], watch: [], blocked: [] } } }) }))
    const client = createWorkspaceApiClient({ fetchImpl, accessTokenProvider: () => 'access-token' })
    await client.getLongTermOpportunityDiscovery()
    expect(fetchImpl).toHaveBeenCalledOnce()
    const [url, options] = fetchImpl.mock.calls[0]
    expect(url).toContain('/long-term-opportunity-discovery?')
    expect(url).toContain('symbols=AAPL%2CMSFT%2CNVDA')
    expect(options).toMatchObject({ method: 'GET', headers: { authorization: 'Bearer access-token' } })
    expect(options.body).toBeUndefined()
  })
})
