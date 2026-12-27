import { useRef, useState } from 'react'
import { EmptyWorkspaceState, MetricCard, WorkspacePage, WorkspacePanel } from '../../components/workspace/WorkspacePage.jsx'
import { PortfolioSections } from './portfolioSections.jsx'
import { ContributionPlanningPanel } from './ContributionPlanningPanel.jsx'
import { selectPortfolioOverview } from './portfolioSelectors.js'
import { INVESTMENT_DECISION_DOMAINS, getInvestmentWorkflow, listInvestmentWorkflows } from '../../../lib/investment/investmentWorkflow.js'
import { normalizeOwnerPortfolioInput } from '../../../lib/investment/ownerPortfolioInput.js'
import { useInvestmentAccountContext } from '../../hooks/useInvestmentAccountContext.js'
import { workspaceApiClient } from '../../api/workspaceApiClient.js'
import { getSupportedFundamentalIdentity } from '../../../lib/research/fundamentalIssuerRegistry.js'
import { supportsLongTermFundAllocation } from '../../../lib/research/fundEvidenceRegistry.js'
import { getValuationAssumptions } from '../../../lib/research/valuationAssumptions.js'
import { LONG_TERM_PORTFOLIO_SYMBOLS } from '../../../lib/intelligence/longTermPortfolioPricing.js'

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
      {workflow.decisionDomain === INVESTMENT_DECISION_DOMAINS.LONG_TERM ? <p><a href="#contribution-planner">Open the hypothetical contribution planner</a></p> : null}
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
  const [fractionalSymbols, setFractionalSymbols] = useState(snapshot?.fractionalPlanningSymbols?.join(', ') ?? '')
  const [vtiTarget, setVtiTarget] = useState(snapshot?.vtiTargetAllocationPercent == null ? '' : String(snapshot.vtiTargetAllocationPercent))
  const [combinedLimit, setCombinedLimit] = useState(snapshot?.combinedIssuerLimitPercent ?? '')
  const [holdings, setHoldings] = useState(() => snapshot?.holdings?.map((holding) => ({ symbol: holding.symbol, quantity: String(holding.quantity),
    averageCostUsd: holding.averageCostUsd == null ? '' : String(holding.averageCostUsd) })) ?? [])
  const [validationError, setValidationError] = useState(null)
  const [reviewedSnapshot, setReviewedSnapshot] = useState(null)
  const workflow = getInvestmentWorkflow(decisionDomain)
  const updateHolding = (index, key, value) => setHoldings((current) => current.map((holding, itemIndex) => itemIndex === index ? { ...holding, [key]: value } : holding))
  const prepareReview = () => {
    const normalized = normalizeOwnerPortfolioInput({ decisionDomain, asOfDate, cashUsd: cashUsd === '' ? null : cashUsd,
      totalContributionsUsd: totalContributionsUsd === '' ? null : totalContributionsUsd,
      fractionalPlanningSymbols: decisionDomain === 'LONG_TERM_INVESTMENT' ? fractionalSymbols.split(',').map((symbol) => symbol.trim()).filter(Boolean) : [],
      vtiTargetAllocationPercent: decisionDomain === 'LONG_TERM_INVESTMENT' && vtiTarget.trim() ? vtiTarget.trim() : null,
      combinedIssuerLimitPercent: decisionDomain === 'LONG_TERM_INVESTMENT' ? String(combinedLimit).trim() : null,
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
      {decisionDomain === 'LONG_TERM_INVESTMENT' ? <label>Fractional-share symbols confirmed in Fidelity
        <input value={fractionalSymbols} onChange={(event) => setFractionalSymbols(event.target.value)} placeholder="AAPL, MSFT" aria-describedby="fractional-planning-hint" />
        <small id="fractional-planning-hint">Only include symbols you confirmed can be traded in fractions in this Roth IRA. Separate symbols with commas. <a href="https://www.fidelity.com/learning-center/trading-investing/fractional-shares" target="_blank" rel="noreferrer">Fidelity’s published rules</a></small>
      </label> : null}
      {decisionDomain === 'LONG_TERM_INVESTMENT' ? <label>VTI target allocation (%)
        <input value={vtiTarget} onChange={(event) => setVtiTarget(event.target.value)} inputMode="decimal" placeholder="Optional" />
        <small>Enter the share of your Roth IRA you want to hold in VTI, from 0 to 100.</small>
      </label> : null}
      {decisionDomain === 'LONG_TERM_INVESTMENT' ? <label>Combined issuer exposure limit (%)
        <input value={combinedLimit} onChange={(event) => setCombinedLimit(event.target.value)} inputMode="decimal" placeholder="Optional" />
        <small>Set an optional limit for direct and disclosed indirect exposure to one company. Incomplete ETF holdings may prevent verifying the limit.</small>
      </label> : null}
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
      {reviewedSnapshot.fractionalPlanningSymbols ? <p>Fractional-share planning symbols: {reviewedSnapshot.fractionalPlanningSymbols.join(', ') || 'none confirmed'}.</p> : null}
      {reviewedSnapshot.vtiTargetAllocationPercent != null ? <p>VTI target allocation: {reviewedSnapshot.vtiTargetAllocationPercent}%.</p> : null}
      {reviewedSnapshot.combinedIssuerLimitPercent != null ? <p>Combined issuer exposure limit {reviewedSnapshot.combinedIssuerLimitPercent}%.</p> : null}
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

const MONITORING_LABELS = { fundamentals: 'Filing changes', valuation: 'Valuation', concentration: 'Company concentration', fund_allocation: 'VTI allocation' }

function HoldingMonitoringSchedules({ symbol }) {
  const [result, setResult] = useState(null)
  const [selectedCheck, setSelectedCheck] = useState('fundamentals')
  const [confirmation, setConfirmation] = useState(null)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState(null)
  const [error, setError] = useState(null)
  const inFlight = useRef(false)
  const valuation = getValuationAssumptions(symbol)
  const supportedTypes = LONG_TERM_PORTFOLIO_SYMBOLS.includes(symbol) ? (symbol === 'VTI' ? ['fund_allocation']
    : ['fundamentals', 'concentration', ...(valuation && !valuation.researchOnly ? ['valuation'] : [])]) : []
  const types = supportedTypes.filter((type) => !result?.enrollableCheckTypes || result.enrollableCheckTypes.includes(type))
  const checkType = types.includes(selectedCheck) ? selectedCheck : types[0]

  async function manage(operation, input) {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    setError(null)
    setNotice(null)
    setConfirmation(null)
    try {
      if (operation === 'enroll') {
        await workspaceApiClient.enrollLongTermMonitoringSchedule(input)
        setNotice('Daily monitoring enrollment saved.')
      } else if (operation === 'withdraw') {
        const response = await workspaceApiClient.withdrawLongTermMonitoringSchedule(input)
        if (!response.withdrawn) throw new Error('The monitoring schedule could not be withdrawn.')
        setNotice('Monitoring schedule withdrawn.')
      }
      setResult(await workspaceApiClient.getLongTermMonitoringSchedules())
    } catch (cause) {
      setResult(null)
      setError(cause?.message ?? 'Monitoring schedules are unavailable.')
    } finally { inFlight.current = false; setPending(false) }
  }

  const alreadyEnrolled = result?.schedules.some((schedule) => schedule.symbol === symbol && schedule.checkType === checkType
    && schedule.status !== 'disabled')
  return <details>
    <summary>Daily monitoring schedules</summary>
    <button type="button" disabled={pending || Boolean(confirmation)} onClick={() => manage('load')}>Load monitoring schedules</button>
    {pending ? <p role="status">Loading monitoring schedules…</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {result ? <>
      <p>{result.enrollmentEnabled ? 'Daily enrollment is available. Saved schedules show their next due time and most recent recorded outcome.'
        : 'Daily enrollment is currently disabled. Saved schedules may still be withdrawn.'}</p>
      {result.schedules.length ? <ul aria-label="Saved monitoring schedules">{result.schedules.map((schedule) => (
        <li key={schedule.id}><strong>{schedule.symbol} · {MONITORING_LABELS[schedule.checkType] ?? schedule.checkType}</strong> · {schedule.status}.
          {schedule.status !== 'disabled' && schedule.nextRunAt ? <> Next due <time dateTime={schedule.nextRunAt}>{new Date(schedule.nextRunAt).toLocaleString()}</time>.</> : null}
          {schedule.lastOutcome ? <> Last outcome {schedule.lastOutcome.replaceAll('_', ' ').toLowerCase()}.</> : null}
          {schedule.status !== 'disabled' ? <button type="button" disabled={pending || Boolean(confirmation)} onClick={() => manage('withdraw', schedule.id)}>
            Withdraw {schedule.symbol} {MONITORING_LABELS[schedule.checkType] ?? schedule.checkType}</button> : null}
        </li>
      ))}</ul> : <p>No saved monitoring schedules.</p>}
      {result.enrollmentEnabled && types.length ? <>
        <label>Daily check for {symbol} <select value={checkType} disabled={pending || Boolean(confirmation)} onChange={(event) => setSelectedCheck(event.target.value)}>
          {types.map((type) => <option key={type} value={type}>{MONITORING_LABELS[type]}</option>)}
        </select></label>{' '}
        <button type="button" disabled={pending || alreadyEnrolled || Boolean(confirmation)} onClick={() => setConfirmation({ symbol, checkType })}>Review daily enrollment</button>
      </> : null}
    </> : null}
    {confirmation ? <div role="dialog" aria-modal="true" aria-label="Confirm daily monitoring enrollment">
      <p>Enroll {confirmation.symbol} for a daily check ({MONITORING_LABELS[confirmation.checkType]}) and in-app notification when evidence qualifies.</p>
      <button type="button" disabled={pending} onClick={() => manage('enroll', confirmation)}>Confirm daily enrollment</button>{' '}
      <button type="button" onClick={() => setConfirmation(null)}>Cancel enrollment</button>
    </div> : null}
  </details>
}

export function LongTermHoldingChecks({ holdings = [] }) {
  const supported = holdings.filter((holding) => supportsLongTermFundAllocation(holding.symbol) || getSupportedFundamentalIdentity(holding.symbol))
  const [symbol, setSymbol] = useState(supported[0]?.symbol ?? '')
  const [result, setResult] = useState(null)
  const [alerts, setAlerts] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(null)
  const inFlight = useRef(false)

  async function runCheck(loadAlerts, checkType) {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    setError(null)
    try {
      if (loadAlerts) setAlerts(await workspaceApiClient.getLongTermHoldingNotifications())
      else if (checkType) setResult(await workspaceApiClient.checkLongTermHolding(symbol, checkType))
      else setResult(await workspaceApiClient.checkLongTermHolding(symbol))
    } catch (cause) { setError(cause?.message ?? 'The requested check is unavailable.') }
    finally { inFlight.current = false; setPending(false) }
  }

  const evidence = result?.monitoring
  const allocationCheck = supportsLongTermFundAllocation(symbol)
  const valuationAssumptions = getValuationAssumptions(symbol)
  return <>
    {supported.length ? <>
      <p>Check a saved Roth IRA holding for annual filing changes, company concentration or VTI allocation. Atlas uses your in-app notification preferences.</p>
      <label>Holding <select value={symbol} disabled={pending} onChange={(event) => { setSymbol(event.target.value); setResult(null); setError(null) }}>
        {supported.map((holding) => <option key={holding.symbol} value={holding.symbol}>{holding.symbol}</option>)}
      </select></label>{' '}
      <button type="button" disabled={pending} onClick={() => runCheck(false)}>{allocationCheck ? 'Check VTI allocation' : 'Check filing changes'}</button>
      {!allocationCheck ? <>{' '}<button type="button" disabled={pending} onClick={() => runCheck(false, 'concentration')}>Check company concentration</button></> : null}
      {valuationAssumptions && !valuationAssumptions.researchOnly
        ? <>{' '}<button type="button" disabled={pending} onClick={() => runCheck(false, 'valuation')}>Check valuation</button></> : null}
    </> : <EmptyWorkspaceState>Add a supported holding to the saved Roth IRA snapshot to run a check.</EmptyWorkspaceState>}
    {' '}<button type="button" disabled={pending} onClick={() => runCheck(true)}>Load saved holding alerts</button>
    {pending ? <p role="status">Checking the requested evidence…</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {evidence ? <div aria-label={evidence.checkType === 'concentration' ? 'Concentration check result'
      : evidence.checkType === 'valuation' ? 'Valuation check result' : allocationCheck ? 'Allocation check result' : 'Fundamental check result'}>
      <p role="status">{evidence.symbol} · {evidence.status.replaceAll('_', ' ').toLowerCase()} · Notification {result.notificationStatus.replaceAll('_', ' ').toLowerCase()}.</p>
      {evidence.allocation ? <p>Direct {evidence.symbol} allocation {evidence.allocation.currentPercent.toFixed(2)}% ·{' '}
        {evidence.checkType === 'concentration' ? `single-issuer limit ${evidence.allocation.limitPercent.toFixed(2)}%`
          : `reviewed target ${evidence.allocation.targetPercent.toFixed(2)}%`}.
        {' '}Quote {evidence.price.value} USD from {evidence.price.source} at <time dateTime={evidence.price.asOf}>{evidence.price.asOf}</time>.</p> : null}
      {evidence.companion ? <p>Direct allocation includes the priced VTI holding. Indirect exposure within the fund is unavailable.</p> : null}
      {evidence.portfolioPricing?.positions?.length ? <ul aria-label="Other holdings priced in this check">
        {evidence.portfolioPricing.positions.map(({ symbol, mark }) => <li key={symbol}>{symbol} · {mark.value} USD from {mark.source}
          {' '}at <time dateTime={mark.asOf}>{mark.asOf}</time></li>)}
      </ul> : null}
      {evidence.valuationReview ? <p>Modeled base value ${evidence.valuationReview.baseUsd.toFixed(2)} per share · review limit ${evidence.valuationReview.entryLimitUsd.toFixed(2)}
        {' '}at a {evidence.valuationReview.minimumMarginOfSafetyPercent}% margin of safety.
        {' '}Quote {evidence.price.value} USD from {evidence.price.source} at <time dateTime={evidence.price.asOf}>{evidence.price.asOf}</time>.
        {' '}<a href={evidence.valuationReview.sourceUrl} target="_blank" rel="noreferrer">Open SEC filing</a></p> : null}
      {evidence.event ? <ul>{evidence.event.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
      {evidence.evidenceGap ? <p>{evidence.evidenceGap.reasons[0]} Atlas could not assess financial changes from this evidence.
        {evidence.evidenceGap.filingAgeDays != null ? <> Latest supported filing age {evidence.evidenceGap.filingAgeDays} days.</> : null}
        {' '}Checked <time dateTime={evidence.asOf}>{new Date(evidence.asOf).toLocaleString()}</time>.</p> : null}
      {evidence.event?.sourceUrl ? <a href={evidence.event.sourceUrl} target="_blank" rel="noreferrer">Open SEC filing</a> : null}
      {evidence.limitations.length ? <ul>{evidence.limitations.map((item) => <li key={item}>{item}</li>)}</ul> : null}
    </div> : null}
    {alerts?.length === 0 ? <p>No saved holding alerts.</p> : null}
    {alerts?.length ? <ul aria-label="Saved holding alerts">{alerts.map((alert) => <li key={alert.id}><strong>{alert.title}</strong> · {alert.status}<p>{alert.message}</p></li>)}</ul> : null}
    <HoldingMonitoringSchedules symbol={symbol} />
  </>
}

export default function PortfolioWorkspace() {
  const [activeDomain, setActiveDomain] = useState(INVESTMENT_DECISION_DOMAINS.LONG_TERM)
  const accountContext = useInvestmentAccountContext(activeDomain)
  const holdings = latestSnapshot(accountContext, INVESTMENT_DECISION_DOMAINS.LONG_TERM)?.holdings ?? []
  return (
    <WorkspacePage title="Portfolio" description="Separated long-term investment planning and paper-only swing-trade evaluation.">
      <InvestmentWorkflowPanel activeDomain={activeDomain} onSelect={setActiveDomain} />
      <OwnerPortfolioInputPanel key={`${activeDomain}-${accountContext.context?.latest?.id ?? 'empty'}`} decisionDomain={activeDomain} state={accountContext} />
      {activeDomain === INVESTMENT_DECISION_DOMAINS.LONG_TERM ? <>
        <WorkspacePanel id="long-term-portfolio-context" title="Long-term Portfolio" subtitle="Owner-managed Fidelity Roth IRA context">
          <LongTermHoldingChecks key={accountContext.context?.latest?.id ?? 'no-long-term-snapshot'} holdings={holdings} />
        </WorkspacePanel>
        <ContributionPlanningPanel />
      </> : <>
        <WorkspacePanel id="swing-paper-boundary" title="Swing Research & Paper Evaluation" subtitle="Fidelity Individual reference · Atlas paper simulator">
          <p><strong>PAPER ONLY.</strong> The records below belong to Atlas account `paper-portfolio`; they are not the Owner’s Fidelity Individual holdings or cash.</p>
          <p>Existing 1% per-trade risk, 6% portfolio heat, human review, candle-finality and strategy-authority restrictions remain unchanged.</p>
        </WorkspacePanel>
        <PortfolioSections overview={selectPortfolioOverview()} />
      </>}
    </WorkspacePage>
  )
}

