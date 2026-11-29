import { useState } from 'react'
import { EmptyWorkspaceState, MetricCard, WorkspacePage, WorkspacePanel } from '../../components/workspace/WorkspacePage.jsx'
import { PortfolioSections } from './portfolioSections.jsx'
import { selectPortfolioOverview } from './portfolioSelectors.js'
import { INVESTMENT_DECISION_DOMAINS, getInvestmentWorkflow, listInvestmentWorkflows } from '../../../lib/investment/investmentWorkflow.js'
import { normalizeOwnerPortfolioInput } from '../../../lib/investment/ownerPortfolioInput.js'
import { useInvestmentAccountContext } from '../../hooks/useInvestmentAccountContext.js'

function planningContribution(workflow) {
  const range = workflow.planningAssumptions.contributionRangeUsd
  const amount = range.minimum === range.maximum ? `$${range.minimum}` : `$${range.minimum}–$${range.maximum}`
  return `${amount} ${workflow.planningAssumptions.contributionFrequency.toLowerCase()}`
}

export function InvestmentWorkflowPanel({ activeDomain, onSelect }) {
  const workflow = getInvestmentWorkflow(activeDomain) ?? getInvestmentWorkflow(INVESTMENT_DECISION_DOMAINS.LONG_TERM)
  return <WorkspacePanel id="investment-workflows" title="Investment Workflows" subtitle="Separate account and decision contexts">
    <div className="investment-workflow-tabs" role="tablist" aria-label="Investment workflow">
      {listInvestmentWorkflows().map((item) => <button type="button" role="tab" aria-selected={item.decisionDomain === workflow.decisionDomain}
        key={item.decisionDomain} onClick={() => onSelect(item.decisionDomain)}>{item.label}</button>)}
    </div>
    <section className="investment-workflow-card" role="tabpanel" aria-label={`${workflow.label} planning context`}>
      <div><strong>{workflow.accountReference}</strong><span>{workflow.decisionDomain.replaceAll('_', ' ')}</span></div>
      <p>{workflow.objective}</p>
      <div className="metric-grid">
        <MetricCard label="Planning capital" value={`≈ $${workflow.planningAssumptions.initialCapitalApproxUsd}`} />
        <MetricCard label="Planning contribution" value={planningContribution(workflow)} />
        <MetricCard label="Planning horizon" value={workflow.planningAssumptions.horizon} />
        <MetricCard label="Execution" value="Owner manual only" />
      </div>
      <p><strong>Planning assumptions only.</strong> These figures are not verified Fidelity balances, contributions, holdings, or buying power.</p>
      <p>Priorities: {workflow.priorities.join(' · ')}.</p>
      <p><strong>LIVE_BROKER_EXECUTION=NEVER.</strong> No Fidelity connection or credentials; Atlas researches and the Owner executes manually.</p>
    </section>
  </WorkspacePanel>
}

function latestSnapshot(state, decisionDomain) {
  const snapshot = state.context?.latest?.payload?.snapshot
  return snapshot?.decisionDomain === decisionDomain ? snapshot : null
}

export function OwnerPortfolioInputPanel({ decisionDomain, state }) {
  const snapshot = latestSnapshot(state, decisionDomain)
  const [asOfDate, setAsOfDate] = useState(snapshot?.asOfDate ?? new Date().toISOString().slice(0, 10))
  const [cashUsd, setCashUsd] = useState(snapshot?.cashUsd == null ? '' : String(snapshot.cashUsd))
  const [totalContributionsUsd, setTotalContributionsUsd] = useState(snapshot?.totalContributionsUsd == null ? '' : String(snapshot.totalContributionsUsd))
  const [holdings, setHoldings] = useState(() => snapshot?.holdings?.map((holding) => ({ symbol: holding.symbol, quantity: String(holding.quantity),
    averageCostUsd: holding.averageCostUsd == null ? '' : String(holding.averageCostUsd) })) ?? [])
  const [validationError, setValidationError] = useState(null)
  const [reviewedSnapshot, setReviewedSnapshot] = useState(null)
  const workflow = getInvestmentWorkflow(decisionDomain)
  const updateHolding = (index, key, value) => setHoldings((current) => current.map((holding, itemIndex) => itemIndex === index ? { ...holding, [key]: value } : holding))
  const prepareReview = () => {
    const normalized = normalizeOwnerPortfolioInput({ decisionDomain, asOfDate, cashUsd: cashUsd === '' ? null : cashUsd,
      totalContributionsUsd: totalContributionsUsd === '' ? null : totalContributionsUsd,
      holdings: holdings.filter((holding) => holding.symbol || holding.quantity || holding.averageCostUsd) })
    if (!normalized.ok) {
      setValidationError(normalized.code.replaceAll('_', ' '))
      setReviewedSnapshot(null)
      return
    }
    setValidationError(null)
    setReviewedSnapshot(normalized.data)
  }
  return <WorkspacePanel id={`owner-portfolio-${decisionDomain.toLowerCase()}`} title="Owner Portfolio Inputs" subtitle={`${workflow.accountReference} · manually reported`}>
    <p><strong>OWNER REPORTED / UNVERIFIED.</strong> Entered values are not synchronized with Fidelity and are never treated as broker-confirmed balances or holdings.</p>
    {state.loading ? <p role="status">Loading the latest separated account snapshot…</p> : null}
    {state.error ? <p role="alert">{state.error}</p> : null}
    {snapshot ? <p role="status">Latest saved snapshot: {snapshot.asOfDate} · {snapshot.holdings.length} holding{snapshot.holdings.length === 1 ? '' : 's'} · immutable history retained.</p> : !state.loading ? <p>No Owner-reported snapshot is saved for this account.</p> : null}
    <div className="owner-portfolio-form" aria-label={`${workflow.accountReference} Owner inputs`}>
      <label>As-of date<input aria-label="Portfolio as-of date" type="date" value={asOfDate} onChange={(event) => setAsOfDate(event.target.value)} /></label>
      <label>Cash (USD)<input aria-label="Owner-reported cash" inputMode="decimal" value={cashUsd} onChange={(event) => setCashUsd(event.target.value)} placeholder="Not provided" /></label>
      <label>Total contributions (USD)<input aria-label="Owner-reported total contributions" inputMode="decimal" value={totalContributionsUsd} onChange={(event) => setTotalContributionsUsd(event.target.value)} placeholder="Not provided" /></label>
      <div className="owner-holdings" aria-label="Owner-reported holdings">
        <div><strong>Holdings</strong><button type="button" onClick={() => setHoldings((current) => [...current, { symbol: '', quantity: '', averageCostUsd: '' }])}>Add holding</button></div>
        {holdings.map((holding, index) => <div className="owner-holding-row" key={`${index}-${holding.symbol}`}>
          <label>Symbol<input aria-label={`Holding ${index + 1} symbol`} value={holding.symbol} onChange={(event) => updateHolding(index, 'symbol', event.target.value)} /></label>
          <label>Quantity<input aria-label={`Holding ${index + 1} quantity`} inputMode="decimal" value={holding.quantity} onChange={(event) => updateHolding(index, 'quantity', event.target.value)} /></label>
          <label>Average cost (USD)<input aria-label={`Holding ${index + 1} average cost`} inputMode="decimal" value={holding.averageCostUsd} onChange={(event) => updateHolding(index, 'averageCostUsd', event.target.value)} placeholder="Optional" /></label>
          <button type="button" onClick={() => setHoldings((current) => current.filter((_item, itemIndex) => itemIndex !== index))}>Remove</button>
        </div>)}
      </div>
      {validationError ? <p role="alert">Cannot review: {validationError}.</p> : null}
      <button type="button" disabled={state.saving} onClick={prepareReview}>Review Owner Inputs</button>
    </div>
    {reviewedSnapshot ? <div className="owner-input-review" role="dialog" aria-modal="true" aria-labelledby="owner-input-review-title">
      <h3 id="owner-input-review-title">Confirm Human Save Review</h3>
      <p>{workflow.accountReference} · as of {reviewedSnapshot.asOfDate} · cash {reviewedSnapshot.cashUsd == null ? 'not provided' : `$${reviewedSnapshot.cashUsd}`} · contributions {reviewedSnapshot.totalContributionsUsd == null ? 'not provided' : `$${reviewedSnapshot.totalContributionsUsd}`} · {reviewedSnapshot.holdings.length} holdings.</p>
      <p>This saves an immutable Owner-reported snapshot. It does not contact Fidelity, value positions, create a recommendation, or authorize a trade.</p>
      <div><button type="button" disabled={state.saving} onClick={async () => {
        try { await state.save(reviewedSnapshot); setReviewedSnapshot(null) } catch { setReviewedSnapshot(null) }
      }}>{state.saving ? 'Saving snapshot…' : 'Confirm Save Review'}</button>
      <button type="button" disabled={state.saving} onClick={() => setReviewedSnapshot(null)}>Cancel</button></div>
    </div> : null}
    {state.saveResult ? <p role="status">{state.saveResult.idempotent ? 'This exact account snapshot was already saved.' : 'Immutable Owner portfolio snapshot saved.'} Brokerage connection remains disabled.</p> : null}
    <p><strong>LIVE_BROKER_EXECUTION=NEVER.</strong> Manual Owner execution only; no brokerage credentials or financial operations.</p>
  </WorkspacePanel>
}

export default function PortfolioWorkspace() {
  const [activeDomain, setActiveDomain] = useState(INVESTMENT_DECISION_DOMAINS.LONG_TERM)
  const accountContext = useInvestmentAccountContext(activeDomain)
  return (
    <WorkspacePage title="Portfolio" description="Separated long-term investment planning and paper-only swing-trade evaluation.">
      <InvestmentWorkflowPanel activeDomain={activeDomain} onSelect={setActiveDomain} />
      <OwnerPortfolioInputPanel key={`${activeDomain}-${accountContext.context?.latest?.id ?? 'empty'}`} decisionDomain={activeDomain} state={accountContext} />
      {activeDomain === INVESTMENT_DECISION_DOMAINS.LONG_TERM ? <WorkspacePanel id="long-term-portfolio-context" title="Long-term Portfolio" subtitle="Owner-managed Fidelity Roth IRA context">
        <EmptyWorkspaceState>Long-term holdings remain separate from the swing paper simulator. Valuation and recommendation eligibility will use only saved Owner-reported context with explicit uncertainty.</EmptyWorkspaceState>
      </WorkspacePanel> : <>
        <WorkspacePanel id="swing-paper-boundary" title="Swing Research & Paper Evaluation" subtitle="Fidelity Individual reference · Atlas paper simulator">
          <p><strong>PAPER ONLY.</strong> The records below belong to Atlas account `paper-portfolio`; they are not the Owner’s Fidelity Individual holdings or cash.</p>
          <p>Existing 1% per-trade risk, 6% portfolio heat, human review, candle-finality and strategy-authority restrictions remain unchanged.</p>
        </WorkspacePanel>
        <PortfolioSections overview={selectPortfolioOverview()} />
      </>}
    </WorkspacePage>
  )
}

