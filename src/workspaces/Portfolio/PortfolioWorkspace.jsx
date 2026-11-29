import { useState } from 'react'
import { EmptyWorkspaceState, MetricCard, WorkspacePage, WorkspacePanel } from '../../components/workspace/WorkspacePage.jsx'
import { PortfolioSections } from './portfolioSections.jsx'
import { selectPortfolioOverview } from './portfolioSelectors.js'
import { INVESTMENT_DECISION_DOMAINS, getInvestmentWorkflow, listInvestmentWorkflows } from '../../../lib/investment/investmentWorkflow.js'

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

export default function PortfolioWorkspace() {
  const [activeDomain, setActiveDomain] = useState(INVESTMENT_DECISION_DOMAINS.LONG_TERM)
  return (
    <WorkspacePage title="Portfolio" description="Separated long-term investment planning and paper-only swing-trade evaluation.">
      <InvestmentWorkflowPanel activeDomain={activeDomain} onSelect={setActiveDomain} />
      {activeDomain === INVESTMENT_DECISION_DOMAINS.LONG_TERM ? <WorkspacePanel id="long-term-portfolio-context" title="Long-term Portfolio" subtitle="Owner-managed Fidelity Roth IRA context">
        <EmptyWorkspaceState>Actual cash, holdings and contributions have not been entered. Atlas will not treat planning assumptions or paper balances as the Owner’s Fidelity portfolio.</EmptyWorkspaceState>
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

