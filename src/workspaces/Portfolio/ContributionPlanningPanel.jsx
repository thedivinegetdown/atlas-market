import { useState } from 'react'
import { WorkspacePanel } from '../../components/workspace/WorkspacePage.jsx'
import { analyzeHypotheticalAllocation, planHypotheticalAllocation, projectContributionPlan } from '../../../lib/investment/contributionPlanning.js'
import { getFundResearchEvidence } from '../../../lib/research/fundEvidenceRegistry.js'
import { getInvestmentWorkflow } from '../../../lib/investment/investmentWorkflow.js'

const workflow = getInvestmentWorkflow('LONG_TERM_INVESTMENT')
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const usd = value => Number.isFinite(value) ? money.format(value) : 'Unavailable'
const percent = value => Number.isFinite(value) ? value.toFixed(2) + '%' : '—'
const number = value => value === '' ? NaN : Number(value)
const optionalNumber = value => value === '' ? null : Number(value)
const scenarioSymbols = ['AAPL', 'MSFT', 'AMAT', 'TXN', 'KLAC', 'COST']
const allocationExamples = [
  { label: 'Broad market example', targets: { VTI: '100', QQQ: '0', Company: '0' } },
  { label: 'Broad market with growth tilt example', targets: { VTI: '70', QQQ: '20', Company: '10' } },
]
const syntheticPositions = [
  { key: 'VTI', value: '0', target: '0', price: '250', fractional: true },
  { key: 'QQQ', value: '0', target: '0', price: '500', fractional: true },
  { key: 'Company', value: '0', target: '0', price: '200', fractional: true },
]
const explanations = {
  MODELED: 'Contribution fills part or all of the target gap',
  AT_OR_ABOVE_TARGET: 'At or above target',
  CASH_RESERVED: 'Available budget reserved for cash or earlier target gaps',
  PRICE_REQUIRED: 'Illustrative price required',
  SHARE_RULES: 'Budget cannot buy a share at the selected precision',
}

function AmountInput({ label, value, onChange, ...bounds }) {
  return <label>{label}<input type="number" step="0.01" {...bounds} value={value} onChange={event => onChange(event.target.value)} /></label>
}

function FundPlanningEvidence({ now, analysis }) {
  return <details open><summary>Fund evidence and overlap</summary>
    <div className="contribution-grid">{['VTI', 'QQQ'].map(symbol => {
      const fund = getFundResearchEvidence(symbol, now)
      return <div key={symbol}>
        <h4><a href={'/research/' + symbol}>{symbol} fund research</a></h4>
        <p>{fund.characteristics} {symbol === 'VTI' ? 'A broad US equity foundation still carries market risk.'
          : 'A growth tilt can increase exposure to companies you already hold through a broad-market fund.'}</p>
        <p><a href={fund.feeSourceUrl}>Reviewed expense ratio {percent(fund.expensePercent)}</a>{' · '}{fund.reviewedOn}
          {' · '}{fund.feeFreshness.status.toLowerCase()}.</p>
        <p><a href={fund.holdings.sourceUrl}>Fund holdings as of {fund.holdings.asOfDate}</a>{' · '}{fund.holdingsFreshness.status.toLowerCase()}.
          {' '}Disclosed sample weight {percent(fund.shownWeightPercent)}.
          {fund.holdings.reportedTopTenPercent == null ? ' Full top-ten concentration is unavailable.' : ' Reported top ten ' + percent(fund.holdings.reportedTopTenPercent) + '.'}</p>
      </div>
    })}</div>
    <p>The retained snapshots do not support complete sector weights, complete fund overlap or comparable historical drawdowns. Fund holdings are dated and can change.</p>
    {analysis?.fundEvidence.length ? <>
      <p>{usd(analysis.undisclosedUsd)} of hypothetical fund exposure is outside the usable holdings disclosures.
        {analysis.disclosedExpenseUsd != null ? ' Annual expenses at the retained rates: ' + usd(analysis.disclosedExpenseUsd) +
          (analysis.expenseCoverageComplete ? ' for the modeled fund holdings.' : ' for funds with recent fee evidence.') : ''}</p>
      <ul aria-label="Known issuer concentration">{analysis.issuers.map(({ symbol, knownPercent, directUsd, throughFundsUsd, funds }) =>
        <li key={symbol}><strong>{symbol} · {percent(knownPercent)} disclosed exposure</strong> · {usd(directUsd)} direct
          {funds.length ? ' plus ' + usd(throughFundsUsd) + ' through ' + funds.join(' and ') : ''}.</li>)}</ul>
      {analysis.fundEvidence.some(({ freshness }) => !['RECENT', 'AGING'].includes(freshness)) ?
        <p>Expired or unavailable holdings were excluded from the calculation.</p> : null}
      <p>Fund weights are sample-based estimates. Cash stays in the portfolio denominator. Unlisted holdings can add further exposure.</p>
    </> : null}
  </details>
}

function ProjectionPanel() {
  const [initial, setInitial] = useState(String(workflow.planningAssumptions.initialCapitalApproxUsd))
  const [weekly, setWeekly] = useState('25')
  const [returns, setReturns] = useState(['-3', '4', '7'])
  const [expense, setExpense] = useState('0.10')
  const [inflation, setInflation] = useState('2.50')
  const [changes, setChanges] = useState([])
  const updateChange = (weekIndex, field, value) => setChanges(current => current.map((row, index) => index === weekIndex ? { ...row, [field]: value } : row))
  const results = returns.map(rate => projectContributionPlan({ initialUsd: number(initial), weeklyUsd: number(weekly),
    annualReturnPercent: number(rate), annualExpensePercent: number(expense), inflationPercent: number(inflation),
    changes: changes.map(({ week, mode, usd }) => ({ week: number(week), mode, usd: number(usd) })) }))
  const error = results.find(result => result.error)?.error
  const depositComparison = error ? [] : [20, 25, 30].map(weeklyUsd => {
    const { projections } = projectContributionPlan({ initialUsd: number(initial), weeklyUsd, annualReturnPercent: number(returns[1]),
      annualExpensePercent: number(expense), inflationPercent: number(inflation) })
    return { weeklyUsd, ...projections.find(({ years }) => years === 10) }
  })
  return <section aria-labelledby="contribution-projections">
    <h3 id="contribution-projections">Long-term projections</h3>
    <div className="contribution-grid">
      <AmountInput label="Starting projection capital (USD)" value={initial} onChange={setInitial} min="0" />
      <AmountInput label="Regular weekly deposit (USD)" value={weekly} onChange={setWeekly} min="0" />
      {returns.map((rate, index) => <AmountInput key={index} label={['Unfavorable return (%)', 'Middle return (%)', 'Higher return (%)'][index]} value={rate}
        min="-99.99" max="100" onChange={value => setReturns(current => current.map((old, i) => index === i ? value : old))} />)}
      <AmountInput label="Annual expense (%)" value={expense} onChange={setExpense} min="0" max="20" />
      <AmountInput label="Annual inflation (%)" value={inflation} onChange={setInflation} min="-20" max="100" />
    </div>
    <div className="contribution-actions" aria-label="Weekly deposit examples">{['20', '25', '30'].map(value =>
      <button key={value} type="button" onClick={() => setWeekly(value)}>{usd(Number(value))} per week</button>)}</div>
    <details><summary>Change or skip individual deposits</summary>
      <p>Set a week’s total to zero to skip it, or enter an extra deposit for that week. Each week may appear once.</p>
      {changes.map(({ week, mode, usd: deposit }, index) => <fieldset key={index}>
        <legend>Deposit change {index + 1}</legend>
        <div className="contribution-grid">
          <AmountInput label="Week number" value={week} onChange={value => updateChange(index, 'week', value)} min="1" max="1300" step="1" />
          <label>Change type<select value={mode} onChange={event => updateChange(index, 'mode', event.target.value)}>
            <option value="replace">Set this week’s total</option><option value="extra">Add an extra deposit</option>
          </select></label>
          <AmountInput label="Change amount (USD)" min="0" value={deposit} onChange={value => updateChange(index, 'usd', value)} />
          <button type="button" onClick={() => setChanges(current => current.filter((_row, i) => i !== index))}>Remove change {index + 1}</button>
        </div>
      </fieldset>)}
      <button type="button" onClick={() => setChanges(current => [...current, { week: '', mode: 'replace', usd: '0' }])}>Add deposit change</button>
    </details>
    <p>Illustrations assume all projection capital stays invested, with 52 equal periods per year and deposits at each week’s end.
      Enter total returns before fees with dividends already included. The model applies the annual expense to invested value and discounts ending value for inflation.
      The projections use smooth returns and omit taxes, contribution limits and trading costs.</p>
    {error ? <p role="alert">{error}</p> : <div className="contribution-grid">
      {results.map(({ projections }, index) => <section key={index} aria-label={'Return scenario ' + (index + 1)}>
        <h4>{['Unfavorable', 'Middle', 'Higher'][index]} · {returns[index]}% annual gross return</h4>
        {projections.map(row => <details key={row.years}><summary>{row.years} years · <strong>{usd(row.valueUsd)}</strong></summary>
          <dl className="contribution-metrics">
            <div><dt>Capital and deposits</dt><dd>{usd(row.contributionsUsd)}</dd></div>
            <div><dt>Investment gain or loss</dt><dd>{usd(row.growthUsd)}</dd></div>
            <div><dt>Value in today’s dollars</dt><dd>{usd(row.realValueUsd)}</dd></div>
            <div><dt>Value lost to expenses</dt><dd>{usd(row.expenseImpactUsd)}</dd></div>
            <div><dt>Change from regular deposits</dt><dd>{usd(row.regularDepositValueDifferenceUsd)} ({usd(row.depositDifferenceUsd)} deposits)</dd></div>
          </dl>
        </details>)}
      </section>)}
    </div>}
    {depositComparison.length ? <details><summary>Compare weekly deposits over 10 years</summary>
      <p>Uses the middle return, entered expenses and uninterrupted deposits.</p>
      <dl className="contribution-metrics">{depositComparison.map(({ weeklyUsd, valueUsd, contributionsUsd }) => <div key={weeklyUsd}>
        <dt>{usd(weeklyUsd)} weekly · {usd(contributionsUsd)} capital and deposits</dt><dd>{usd(valueUsd)} ending value</dd>
      </div>)}</dl>
    </details> : null}
  </section>
}

function AllocationPanel({ initial, setInitial, now }) {
  const [company, setCompany] = useState('AAPL')
  const [positions, setPositions] = useState(syntheticPositions)
  const [contribution, setContribution] = useState('0')
  const [sectorExposure, setSectorExposure] = useState('')
  const update = (index, field, value) => setPositions(current => current.map((row, i) => i === index ? { ...row, [field]: value } : row))
  const applyExample = ({ targets }) => setPositions(current => current.map(row => ({ ...row, target: targets[row.key] })))
  const allocation = planHypotheticalAllocation({ cashUsd: number(initial), contributionUsd: number(contribution),
    positions: positions.map(row => ({ symbol: row.key === 'Company' ? company : row.key, valueUsd: number(row.value),
      priceUsd: optionalNumber(row.price), targetPercent: number(row.target), fractional: row.fractional })) })
  const analysis = allocation.error ? null : analyzeHypotheticalAllocation(allocation, { company, sectorExposurePercent: optionalNumber(sectorExposure), now })
  return <>
    <section aria-labelledby="contribution-allocation"><h3 id="contribution-allocation">Compare allocations</h3>
      <div className="contribution-grid">
        <AmountInput label="Starting cash (USD)" value={initial} onChange={setInitial} min="0" />
        <AmountInput label="This week’s deposit (USD)" value={contribution} onChange={setContribution} min="0" />
        <label>Individual company<select value={company} onChange={event => { setCompany(event.target.value); update(2, 'value', '0'); update(2, 'price', '') }}>
          {scenarioSymbols.map(symbol => <option key={symbol}>{symbol}</option>)}
        </select></label>
      </div>
      <p>All cash is retained until you set targets. Targets below 100% leave a cash target. These examples set targets only.</p>
      <div className="contribution-actions">{allocationExamples.map(example => <button type="button" key={example.label} onClick={() => applyExample(example)}>
        {example.label}
      </button>)}</div>
      <p>The planner uses contributions and cash to fill the largest dollar shortfall first, without selling holdings. Prices are editable synthetic examples.
        Fractional sizing rounds shares down to three decimal places and uses a $1 minimum for fractional positions.</p>
      <div className="contribution-grid">{positions.map(({ key, value, target, price, fractional }, index) => {
        const symbol = key === 'Company' ? company : key
        const row = allocation.positions?.find(item => item.symbol === symbol)
        return <fieldset key={key}><legend><a href={'/research/' + symbol}>{symbol}</a></legend>
          <AmountInput label={symbol + ' starting holding value (USD)'} value={value} onChange={next => update(index, 'value', next)} min="0" />
          <AmountInput label={symbol + ' target (%)'} value={target} onChange={next => update(index, 'target', next)} min="0" max="100" />
          <AmountInput label={symbol + ' illustrative share price (USD)'} value={price} onChange={next => update(index, 'price', next)} min="0.01" />
          <label><input type="checkbox" checked={fractional} onChange={event => update(index, 'fractional', event.target.checked)} /> Assume fractional shares for {symbol}</label>
          {row ? <p>{percent(row.beforePercent)} → {percent(row.afterPercent)} · {usd(row.spentUsd)} modeled · {row.quantity} shares. {explanations[row.status]}.</p> : null}
        </fieldset>
      })}</div>
      {allocation.error ? <p role="alert">{allocation.error}</p> : <p><strong>{usd(allocation.remainingCashUsd)} cash remaining</strong> of {usd(allocation.availableCashUsd)} available.
        {' '}Cash weight {percent(allocation.startingCashPercent)} → {percent(allocation.endingCashPercent)} · cash target {percent(allocation.targetCashPercent)}.</p>}
    </section>
    <FundPlanningEvidence now={now} analysis={analysis} />
    {analysis ? <details><summary>Portfolio downside tests</summary>
      <AmountInput label="Assumed sector share of invested assets (%)" value={sectorExposure} onChange={setSectorExposure} min="0" max="100" />
      <p>Each shock is applied separately to the modeled ending allocation. Cash is flat.
        {' '}{company} losses use direct and disclosed fund exposure, so the full effect may be larger. Sector exposure uses your assumption.
        {' '}These simple shocks omit correlations, changes in fund weights and recovery paths.</p>
      <div className="contribution-grid">{analysis.declines.map(row => <div key={row.percent}>
        <h4>{row.percent}% decline</h4><dl className="contribution-metrics">
          <div><dt>All invested assets</dt><dd>{usd(row.marketValueUsd)}</dd></div>
          <div><dt>{company} exposure</dt><dd>{usd(row.companyValueUsd)}</dd></div>
          <div><dt>Assumed sector exposure</dt><dd>{usd(row.sectorValueUsd)}</dd></div>
        </dl>
      </div>)}</div>
    </details> : null}
  </>
}

export function ContributionPlanningPanel({ now }) {
  const [initial, setInitial] = useState(String(workflow.planningAssumptions.initialCapitalApproxUsd))
  const [openedAt] = useState(() => now ?? new Date().toISOString())
  return <WorkspacePanel id="contribution-planner" title="Long-term contribution planner" className="contribution-planner">
    <p><strong>Hypothetical only.</strong> Inputs are temporary and separate from your Fidelity Roth IRA snapshot. Share estimates use illustrative prices and do not change recommendation eligibility.</p>
    <AllocationPanel initial={initial} setInitial={setInitial} now={openedAt} />
    <ProjectionPanel />
    <p>To review actual reported cash, use <a href="/dashboard#long-term-opportunity-research">Evaluate long-term opportunities on Dashboard</a>.</p>
  </WorkspacePanel>
}
