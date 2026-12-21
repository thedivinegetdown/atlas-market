import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
  vi.spyOn(workspaceApiClient, 'getLongTermRecommendationRecords').mockResolvedValue([])
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('long-term Decision Intelligence presentation', () => {
  it('loads and retries saved recommendation history without evaluating or saving a current decision', async () => {
    const evaluate = vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockRejectedValue(new Error('quotes unavailable'))
    const save = vi.spyOn(workspaceApiClient, 'saveLongTermRecommendationRecord').mockRejectedValue(new Error('unexpected save'))
    const records = workspaceApiClient.getLongTermRecommendationRecords
      .mockRejectedValueOnce(new Error('history unavailable'))
      .mockResolvedValueOnce([{ id: 'saved-aapl', payload: { reviewedAt: '2026-11-27T15:00:00Z', evidence: {
        decision: { recommendation: 'WAIT' }, sources: { price: { value: 190 } },
      } } }])
      .mockRejectedValueOnce(new Error('history refresh unavailable'))
      .mockResolvedValueOnce([])
    render()
    const history = container.querySelector('details')
    expect(history.querySelector('summary').textContent).toBe('Saved recommendations for AAPL')
    act(() => history.querySelector('summary').click())
    expect(records).not.toHaveBeenCalled()
    const load = history.querySelector('button')
    await act(async () => { load.click(); load.click() })
    expect(records).toHaveBeenCalledExactlyOnceWith('AAPL')
    expect(history.textContent).toContain('Recommendation history is unavailable')
    await act(async () => load.click())
    expect(history.textContent).toContain('Identified price $190.00')
    expect(history.textContent).toContain('Forward price observations')
    expect(history.textContent).not.toContain('Recommendation history is unavailable')
    expect(load.textContent.trim()).toBe('Refresh saved reviews')
    await act(async () => load.click())
    expect(history.textContent).toContain('Identified price $190.00')
    expect(history.textContent).toContain('Recommendation history is unavailable')
    await act(async () => load.click())
    expect(history.textContent).toContain('No saved recommendation reviews for AAPL')
    expect(history.textContent).not.toContain('Identified price $190.00')
    expect(evaluate).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it('shows original proposal terms, rationale and a bound filing when reopening a historical review', async () => {
    const asOf = '2026-11-27T15:00:00.000Z'
    const companionDeadline = '2026-11-27T15:00:30.000Z'
    const filingUrl = 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm'
    const evidence = { issuer: { cik: '0000320193' },
      sources: { price: { value: 140, source: 'fixture-provider', asOf, expiresAt: '2026-11-27T15:01:30.000Z' },
        portfolioPricing: { expiresAt: companionDeadline }, filing: { sourceUrl: filingUrl },
        valuation: { intrinsicValueRange: { low: 150, high: 240 } } },
      decision: { recommendation: 'BUY', actionReasons: ['Price was below the reviewed maximum.'],
        sizing: { status: 'OWNER_REPORTED_CONTEXT', side: 'BUY', proposedAmountUsd: 42.3, proposedShareQuantity: 0.3, limitPriceUsd: 141 },
        researchContext: { risks: ['Demand was sensitive to weaker upgrades.'],
          invalidationCriteria: [{ key: 'cash-flow', condition: 'Cash flow falls in two consecutive annual filings.', action: 'Review the thesis.' }] } } }
    workspaceApiClient.getLongTermRecommendationRecords.mockResolvedValueOnce([
      { id: 'reviewed', payload: { evidence, reviewedAt: '2026-11-27T15:00:07.000Z' } },
      { id: 'legacy', payload: { reviewedAt: '2026-11-26T15:00:00Z', evidence: {
        issuer: evidence.issuer, decision: { recommendation: 'WAIT' },
        sources: { filing: { sourceUrl: 'https://www.sec.gov/Archives/edgar/data/789019/000078901924000055/msft-20240630.htm' } },
      } } },
    ])
    render()
    const history = container.querySelector('details')
    await act(async () => history.querySelector('button').click())
    const evidencePanels = [...history.querySelectorAll('details')].filter((section) => section.querySelector('summary').textContent === 'Decision-time evidence')
    expect(evidencePanels).toHaveLength(1)
    const [review] = evidencePanels
    expect(review.querySelector(`time[datetime="${asOf}"]`)).not.toBeNull()
    expect(review.querySelector(`time[datetime="${companionDeadline}"]`)).not.toBeNull()
    expect(review.textContent).toContain('Original quote from fixture-provider')
    expect(review.textContent).toContain('Original proposed quantity 0.3 shares. Maximum entry price $141.00.')
    expect(review.textContent).toContain('Original valuation estimate $150.00 to $240.00.')
    expect(review.textContent).toContain('Price was below the reviewed maximum.')
    expect(review.textContent).toContain('Demand was sensitive to weaker upgrades.')
    expect(review.textContent).toContain('Cash flow falls in two consecutive annual filings.')
    expect([...history.querySelectorAll('a')].map(({ href }) => href)).toEqual([filingUrl])
    expect(container.textContent).not.toContain('Save Recommendation Review')
  })

  it('loads only on explicit request and displays policy-gated WAIT without action controls', async () => {
    const request = vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockResolvedValue({ recommendation: 'WAIT', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW',
      evidenceQuality: { completeness: '6/6', consistency: 'CONSISTENT', freshness: 'FRESH' },
      price: { value: 180, source: 'fixture-provider', asOf: '2026-11-29T12:00:00Z', expiresAt: '2026-11-29T12:01:30Z' },
      valuation: { intrinsicValueRange: { low: 150, high: 220 } }, marginOfSafetyPercent: 10, actionPolicy: { version: 'long-term-action-policy-v1' },
      actionReasons: ['base-value margin of safety is below 25%'], missingEvidence: [], sizing: { status: 'WITHHELD', reason: 'BUY threshold or cash requirement is not satisfied' } })
    render()
    expect(request).not.toHaveBeenCalled()
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Evaluate long-term evidence').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(request).toHaveBeenCalledExactlyOnceWith('AAPL')
    expect(container.textContent).toContain('WAIT')
    expect(container.textContent).toContain('ELIGIBLE FOR HUMAN REVIEW')
    expect(container.textContent).toContain('6/6 evidence gates')
    expect(container.textContent).toContain('Model estimate, not a market fact')
    expect(container.textContent).toContain('amount unavailable · shares unavailable')
    expect(container.textContent).toContain('recommendation authority disabled')
    expect(container.textContent).not.toMatch(/place order|execute trade|connect fidelity/i)
  })

  it('presents exact insufficiency blockers as a valid result', async () => {
    workspaceApiClient.getLongTermRecommendationRecords.mockRejectedValueOnce(new Error('history unavailable'))
    vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockResolvedValue({ recommendation: 'INSUFFICIENT_EVIDENCE', recommendationEligibility: 'BLOCKED',
      evidenceQuality: { completeness: '4/6', consistency: 'INCOMPLETE', freshness: 'FRESH' }, price: null, valuation: null,
      missingEvidence: [{ key: 'reviewedThesis', reason: 'a matching immutable Human Save Review thesis version is required' },
        { key: 'currentPrice', reason: 'The quote is too old to support a recommendation.' },
        { key: 'ownerAccountContext', reason: 'a separated Owner-reported Roth IRA snapshot is required' }],
      sizing: { status: 'WITHHELD', reason: 'required evidence is incomplete' } })
    render()
    await act(async () => container.querySelector('button').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(container.textContent).toContain('INSUFFICIENT EVIDENCE')
    expect(container.textContent).toContain('reviewedThesis')
    expect(container.textContent).toContain('The quote is too old to support a recommendation.')
    expect(container.textContent).toContain('Owner-reported Roth IRA snapshot')
    expect(container.textContent).toContain('Recommendation history is unavailable')
  })

  it.each([320, 390, 1280])('shows price-relative research without portfolio eligibility at %s px and withdraws it on expiry', async width => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
    container = document.createElement('div')
    container.style.width = `${width}px`
    document.body.appendChild(container)
    root = createRoot(container)
    vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockResolvedValue({ recommendation: 'INSUFFICIENT_EVIDENCE', recommendationEligibility: 'BLOCKED',
      evidenceQuality: { completeness: '4/6', consistency: 'INCOMPLETE', freshness: 'FRESH' },
      price: { value: 339.41, source: 'fixture-provider', asOf: '2026-11-29T12:00:00Z', expiresAt: '2026-11-29T12:01:30Z' },
      researchExpiresAt: '2026-11-30T12:00:00Z', valuation: { intrinsicValueRange: { low: 149.80, base: 205.97, high: 262.15 } },
      valuationComparison: { classification: 'ABOVE_ALL_MODELED_SCENARIOS', bear: { marginOfSafetyPercent: -126.58 },
        base: { marginOfSafetyPercent: -64.78, impliedUpsidePercent: -39.31 }, bull: { marginOfSafetyPercent: -29.47 },
        policyMarginOfSafetyPercent: 25, policyEntryReferenceUsd: 154.47 },
      missingEvidence: [{ key: 'ownerAccountContext', reason: 'Owner-reported cash and holdings required' }],
      sizing: { status: 'WITHHELD', proposedAmountUsd: null, proposedShareQuantity: null } })
    act(() => root.render(<LongTermDecisionPanel symbol="AAPL" />))
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Evaluate long-term evidence').click())
    expect(container.textContent).toContain('Current price exceeds all modeled valuation scenarios')
    expect(container.textContent).toContain('-64.78%')
    expect(container.textContent).toContain('$154.47')
    expect(container.textContent).toContain('Owner-reported cash and holdings required')
    expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Save Recommendation Review').disabled).toBe(true)
    await act(async () => vi.advanceTimersByTimeAsync(90_001))
    expect(container.textContent).not.toContain('Current price exceeds all modeled valuation scenarios')
    expect(container.textContent).not.toContain('$154.47')
    expect(container.textContent).toContain('Current price-relative valuation comparison unavailable')
  })

  it('labels an eligible policy plan as manual and Owner-reported without execution controls', async () => {
    vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockResolvedValue({ recommendation: 'BUY', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW',
      evidenceQuality: { completeness: '6/6', consistency: 'CONSISTENT', freshness: 'FRESH' },
      price: { value: 140, source: 'fixture-provider', asOf: '2026-11-29T12:00:00Z', expiresAt: '2026-11-29T12:01:30Z' },
      valuation: { intrinsicValueRange: { low: 150, high: 240 } }, marginOfSafetyPercent: 30, actionPolicy: { version: 'long-term-action-policy-v1' },
      actionReasons: ['base-value margin of safety meets the 25% threshold'], missingEvidence: [],
      recommendationReview: { eligibility: 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW', reviewFingerprint: 'review-fingerprint' },
      portfolioPricing: { marketValueUsd: 100, expiresAt: '2026-11-29T12:01:30Z',
        mark: { symbol: 'VTI', source: 'fixture-provider', value: 200, asOf: '2026-11-29T12:00:00Z' } },
      sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 49.95, proposedShareQuantity: 0.333, allocationImpactPercent: 24.98,
        manualOrderAssumptions: { fractionalSharesAssumed: true, quantityPrecision: 3, fractionalMinimumOrderUsd: 1,
          sourceUrl: 'https://www.fidelity.com/learning-center/trading-investing/fractional-shares' },
        beforeIssuerAllocationPercent: 0, afterIssuerAllocationPercent: 16.67, classification: 'OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN' } })
    const save = vi.spyOn(workspaceApiClient, 'saveLongTermRecommendationRecord').mockResolvedValue({ idempotent: false,
      savedRecord: { id: 'review-1', payload: { reviewedAt: '2026-11-29T12:00:00Z', evidence: {
        decision: { recommendation: 'BUY', sizing: { proposedAmountUsd: 49.95 } }, sources: { price: { value: 140 } },
        executionCostAssumptions: { reference: 'fixture review model', entryBasisPoints: 10, exitBasisPoints: 20 },
      } } } })
    render()
    await act(async () => container.querySelector('button').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(container.textContent).toContain('BUY')
    expect(container.textContent).toContain('30.00%')
    expect(container.textContent).toContain('$49.95 proposed')
    expect(container.textContent).toContain('0.333 fractional shares')
    expect(container.textContent).toContain('up to 3 decimal places and a $1.00 minimum')
    expect(container.textContent).toContain('OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN')
    expect(container.textContent).toContain('Proposed manual entry')
    expect(container.textContent).toContain('VTI · $100.00 at $200.00 per share')
    expect(container.textContent).toContain('Estimated direct issuer allocation')
    expect(container.textContent).toContain('indirect issuer exposure are unavailable')
    expect(save).not.toHaveBeenCalled()
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Save Recommendation Review').click())
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    await act(async () => {
      const confirm = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Confirm Save Review')
      confirm.click()
      confirm.click()
    })
    expect(save).toHaveBeenCalledExactlyOnceWith({ symbol: 'AAPL', expectedReviewFingerprint: 'review-fingerprint' })
    expect(container.textContent).toContain('Immutable recommendation evidence saved')
    expect(container.querySelector('details').textContent).toContain('Identified price $140.00 · $49.95 proposed')
    expect(container.textContent).toContain('Modeled execution costs saved with this review. 10 basis points on entry and 20 on exit.')
    expect(container.textContent).not.toMatch(/place order|execute trade|connect fidelity/i)
  })

  it('shows cited evidence and gross proceeds for a reviewed thesis exit', async () => {
    const sourceUrl = 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm'
    vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockResolvedValue({ recommendation: 'SELL', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW',
      evidenceQuality: { completeness: '4/4', consistency: 'CONSISTENT', freshness: 'FRESH' },
      price: { value: 180, source: 'fixture-provider', asOf: '2026-11-29T12:00:00Z', expiresAt: '2026-11-29T12:01:30Z' },
      valuation: null, missingEvidence: [], thesisExit: { reviewedAt: '2023-01-01T00:00:00Z',
        evidence: [{ measure: 'Free cash flow', end: '2024-09-28', value: -20_000, sourceUrl }] },
      sizing: { status: 'OWNER_REPORTED_CONTEXT', side: 'SELL', proposedAmountUsd: 22.5, proposedShareQuantity: 0.125 } })
    render()
    await act(async () => container.querySelector('button').click())
    expect(container.textContent).toContain('Proposed manual exit')
    expect(container.textContent).toContain('$22.50 estimated gross proceeds')
    expect(container.querySelector('details a').href).toBe(sourceUrl)
  })

  it('captures price-only forward evidence for a saved recommendation on explicit request', async () => {
    vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockResolvedValue({ recommendation: 'WAIT', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW',
      evidenceQuality: { completeness: '6/6', consistency: 'CONSISTENT', freshness: 'FRESH' }, missingEvidence: [], sizing: { status: 'WITHHELD' } })
    const account = { accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', symbol: 'AAPL' }
    const source = { value: 100, source: 'fixture-feed', currency: 'USD', mic: 'XNAS', dataStatus: 'LIVE', asOf: '2026-11-27T15:00:00Z' }
    const benchmark = { ...source, symbol: 'VTI', mic: 'ARCX', value: 200 }
    const observedAt = '2026-11-30T15:00:00Z'
    workspaceApiClient.getLongTermRecommendationRecords.mockResolvedValueOnce([{ id: 'saved-aapl', payload: { ...account,
      reviewedAt: '2026-11-27T15:01:00Z', evidence: { ...account, eligibility: 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW',
        decision: { recommendation: 'WAIT' }, benchmark: { status: 'CAPTURED_AT_SAVE_REVIEW', mark: benchmark }, sources: { price: source } } } }])
    const savedObservation = { id: 'capture-1',
      payload: { ...account, recordId: 'saved-aapl', observation: { classification: 'PRICE_ONLY_QUOTE_COMPARISON', observedAt,
        marks: { target: { ...source, symbol: 'AAPL', value: 110, asOf: observedAt }, benchmark: { ...benchmark, value: 210, asOf: observedAt } },
        targetReturnPercent: 999, benchmarkReturnPercent: 999, relativeReturnPoints: 'invalid' } } }
    const capture = vi.spyOn(workspaceApiClient, 'captureLongTermForwardObservation').mockResolvedValue({ savedObservation })
    const loadObservations = vi.spyOn(workspaceApiClient, 'getLongTermForwardObservations').mockResolvedValue([savedObservation, { id: 'cross-account',
      payload: { ...savedObservation.payload, accountId: 'fidelity-individual', observation: { ...savedObservation.payload.observation,
        relativeReturnPoints: 998 } } }])
    render()
    await act(async () => container.querySelector('button').click())
    expect(capture).not.toHaveBeenCalled()
    expect(container.querySelector('[aria-label="WAIT comparison with cash"]')).toBeNull()
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Capture price observation').click())
    expect(capture).toHaveBeenCalledExactlyOnceWith({ symbol: 'AAPL', recordId: 'saved-aapl' })
    expect(container.textContent).toContain('VTI baseline: $200.00')
    expect(container.textContent).toContain('AAPL 10.00% · VTI 5.00% · difference 5.00 percentage points')
    expect(container.querySelector('[aria-label="Sampled price performance"]').textContent).toContain('Qualified price observations 1 · aligned VTI comparisons 1')
    expect(container.textContent).toContain('Price comparisons exclude distributions, corporate actions and execution costs')
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Load observations').click())
    const history = [...container.querySelectorAll('details')].find((item) => item.querySelector('summary')?.textContent === 'Forward price observations')
    expect(history.textContent).toContain('Excluded 1 unverifiable or duplicate observations')
    const wait = history.querySelector('[aria-label="WAIT comparison with cash"]')
    expect(wait.textContent).toContain('10.00 percentage points (purchase minus cash)')
    expect(wait.textContent).toContain('Assumes 0% interest on cash')
    expect(wait.textContent).toContain('Uses price movement only. Splits and distributions are excluded.')
    expect(history.querySelectorAll('li')).toHaveLength(1)
    expect(history.textContent).not.toMatch(/998|999|invalid/)

    const corporateActions = { source: 'fixture filing', reference: 'dated distribution', quoteBasis: 'UNADJUSTED_PRICE',
      coveredFrom: source.asOf, coveredThrough: observedAt, retrievedAt: observedAt,
      events: [{ id: 'cash', kind: 'CASH_DISTRIBUTION', currency: 'USD', value: 2, reference: 'issuer distribution',
        effectiveAt: '2026-11-28T12:00:00Z', availableAt: '2026-11-27T19:00:00Z' }] }
    loadObservations.mockResolvedValueOnce([{ ...savedObservation, payload: { ...savedObservation.payload, observation: {
      ...savedObservation.payload.observation,
      performance: { status: 'COMPARISON_AVAILABLE', method: 'SPLIT_ADJUSTED_WITH_CASH_DISTRIBUTIONS', evaluatedAt: observedAt,
        target: { evidence: corporateActions }, benchmark: { evidence: corporateActions },
        costs: { reference: 'fixture cost model', entryBasisPoints: 10, exitBasisPoints: 20 } },
    } } }])
    await act(async () => [...history.querySelectorAll('button')].find((button) => button.textContent === 'Load observations').click())
    const performance = history.querySelector('[aria-label="Sampled price performance"]')
    expect(performance.textContent).toContain('Latest AAPL unadjusted price move 10.00%')
    expect(performance.textContent).toContain('Latest AAPL cash-inclusive return 12.00% before costs.')
    expect(performance.textContent).toContain('VTI cash-inclusive return 6.00%. Difference from VTI 6.00 percentage points.')
    expect(performance.textContent).toContain('Hypothetical return after modeled costs 11.67%. VTI after the same costs 5.68%. Difference 5.98 percentage points.')
    expect(performance.textContent).toContain('Historical scenario recorded at forward observation.')
    expect(history.querySelector('[aria-label="WAIT comparison with cash"]').textContent).toContain('11.67 percentage points')
    expect(performance.textContent).toContain('Cash-inclusive drawdown requires at least two observations')
  })

  it('withdraws the proposed terms and closes Save Review when the earlier holding quote expires', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
    const evaluation = { recommendation: 'BUY', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW',
      evidenceQuality: { completeness: '6/6', consistency: 'CONSISTENT', freshness: 'FRESH' },
      price: { value: 140, source: 'fixture-provider', asOf: '2026-11-29T12:00:00Z', expiresAt: '2026-11-29T12:01:30Z' },
      portfolioPricing: { marketValueUsd: 100, expiresAt: '2026-11-29T12:00:01Z',
        mark: { symbol: 'VTI', source: 'fixture-provider', value: 200, asOf: '2026-11-29T11:58:31Z' } },
      vtiIssuerExposure: { sourceUrl: 'https://www.sec.gov/fixture-vti', asOfDate: '2026-09-30',
        expiresAt: '2026-11-29T12:00:00.500Z', beforePercent: 6, afterPercent: 18 },
      sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 49, proposedShareQuantity: 0.35, limitPriceUsd: 141 },
      actionReasons: ['The decision satisfied its gates at evaluation time.'], missingEvidence: [],
      recommendationReview: { eligibility: 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW', reviewFingerprint: 'review-fingerprint' } }
    const request = vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockResolvedValue(evaluation)
    const save = vi.spyOn(workspaceApiClient, 'saveLongTermRecommendationRecord').mockResolvedValue({})
    const button = (label) => [...container.querySelectorAll('button')].find((item) => item.textContent === label)
    render()
    await act(async () => button('Evaluate long-term evidence').click())
    expect(container.textContent).toContain('$49.00 proposed')
    expect(container.textContent).toContain('6.00% → 18.00%')
    expect(container.querySelector('a[href="https://www.sec.gov/fixture-vti"]')).not.toBeNull()
    act(() => button('Save Recommendation Review').click())
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    act(() => vi.advanceTimersByTime(501))
    expect(container.querySelector('a[href="https://www.sec.gov/fixture-vti"]')).toBeNull()
    expect(container.textContent).toContain('$49.00 proposed')
    act(() => vi.advanceTimersByTime(500))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.textContent).not.toContain('$49.00 proposed')
    expect(container.textContent).not.toContain('Maximum entry price')
    expect(container.textContent).toContain('PREVIOUS EVALUATION')
    expect(container.textContent).toContain('The decision satisfied its gates at evaluation time.')
    expect(button('Save Recommendation Review').disabled).toBe(true)
    expect(button('Refresh long-term evidence').disabled).toBe(false)
    expect(request).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
  })
})
