import { modeledMarginOfSafetyReference } from '../../lib/intelligence/longTermActionPolicyDefinition.js'

const SCREEN_METRIC_LABELS = {
  operatingMargin: 'Operating margin', freeCashFlowMargin: 'Free cash flow margin',
  revenueGrowth: 'Revenue growth', debtToEquity: 'Debt to equity',
}
const CASH_LABELS = { operatingCashFlow: 'Operating cash flow', capitalExpenditure: 'Cash expenditure', freeCashFlow: 'Free cash flow' }
const BORROWING_LABELS = {
  currentLongTermDebt: 'Current maturities of long-term debt', noncurrentLongTermDebt: 'Noncurrent long-term debt',
  shortTermBorrowings: 'Short-term borrowing / commercial paper liability', reportedLongTermDebt: 'Reported long-term debt including current portion',
  reconciledLongTermDebt: 'Long-term debt at carrying value, including current maturities',
  financeLeaseLiability: 'Finance lease liability', operatingLeaseLiability: 'Operating lease liability', totalBorrowing: 'Aligned borrowing components',
}
const screenNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function SourceLink({ url }) {
  return typeof url === 'string' && url.startsWith('https://www.sec.gov/Archives/edgar/data/') ? <a href={url}>SEC filing</a> : null
}

function FinancialMetrics({ metrics }) {
  return <details className="financial-screen-evidence"><summary>Financial metrics and sources</summary>
    <dl>{Object.entries(SCREEN_METRIC_LABELS).map(([key, label]) => {
      const metric = metrics[key]
      const hasValue = Number.isFinite(metric?.value) && ['percent', 'ratio'].includes(metric.unit) && metric.end
      return <div key={key}><dt>{label}</dt><dd>{hasValue ? <>
        {screenNumber.format(metric.value)}{metric.unit === 'percent' ? '%' : '×'}{' · '}
        {metric.start ? <><time dateTime={metric.start}>{metric.start}</time>{' to '}</> : 'As of '}
        <time dateTime={metric.end}>{metric.end}</time>{' · '}<SourceLink url={metric.sourceUrl} />
      </> : 'Unavailable'}</dd></div>
    })}</dl>
  </details>
}

function DollarObservations({ observations, labels }) {
  return <dl>{Object.entries(observations).map(([key, observation]) => <div key={key}><dt>{labels[key]}</dt>
    <dd>{observation ? <>{usd.format(observation.value)} USD · {observation.start ? `${observation.start} to ` : 'As of '}{observation.end} · <SourceLink url={observation.sourceUrl} /> · {observation.provenance?.basis ?? observation.concept}</> : 'Unavailable for the current reporting period'}</dd>
  </div>)}</dl>
}

const percent = value => Number.isFinite(value) ? screenNumber.format(value * 100) + '%' : 'Unavailable'
const billions = value => Number.isFinite(value) ? usd.format(value / 1e9) + 'B' : 'Unavailable'
const dollars = value => Number.isFinite(value) ? usd.format(value) : 'Unavailable'

function CyclicalValuationDetails({ summary }) {
  const model = summary.cyclicalModel
  const reference = modeledMarginOfSafetyReference(summary.range)
  return <details className="financial-screen-evidence"><summary>Valuation scenarios, assumptions and downside</summary>
    <p>Five-year common-equity cash-flow estimates. Research only. Market attractiveness and purchase eligibility require separate qualifying evidence.</p>
    {reference ? <p>Conditional {reference.marginPercent}% margin-of-safety reference {dollars(reference.value)} per share.</p> : null}
    {Object.entries(model.scenarios).map(([name, scenario]) => <section key={name}>
      <h4>{name[0].toUpperCase() + name.slice(1)} · {dollars(scenario.valuePerShare)} per share</h4>
      <dl>
        <div><dt>Annual revenue growth assumption</dt><dd>{percent(scenario.assumptions.explicitGrowthRate)}</dd></div>
        <div><dt>Normalized operating cash margin</dt><dd>{percent(scenario.assumptions.operatingCashMargin)}</dd></div>
        <div><dt>Capital expenditure / revenue</dt><dd>{percent(scenario.assumptions.capitalExpenditureMargin)}</dd></div>
        <div><dt>Share compensation / revenue</dt><dd>{percent(scenario.assumptions.compensationMargin)}</dd></div>
        <div><dt>Equity discount / terminal growth</dt><dd>{percent(scenario.assumptions.discountRate)} / {percent(scenario.assumptions.terminalGrowthRate)}</dd></div>
        <div><dt>Terminal value contribution</dt><dd>{screenNumber.format(scenario.terminalContributionPercent)}%</dd></div>
      </dl>
    </section>)}
    <p>Combined adverse assumptions: {dollars(model.stress.valuePerShare)} per share · revenue growth {percent(model.stress.assumptions.explicitGrowthRate)}, operating cash margin {percent(model.stress.assumptions.operatingCashMargin)}, reinvestment {percent(model.stress.assumptions.capitalExpenditureMargin)}, discount rate {percent(model.stress.assumptions.discountRate)}, terminal growth {percent(model.stress.assumptions.terminalGrowthRate)}.</p>
    <dl>{model.sensitivity.map(factor => <div key={factor.key}><dt>{factor.label}</dt><dd>{factor.cells.map(cell => percent(cell.input) + ' → ' + dollars(cell.valuePerShare)).join(' · ')}</dd></div>)}</dl>
    <h4>Filed cash-flow basis</h4>
    {model.history.map(period => <section key={period.end}><h4>{period.end} · <SourceLink url={period.sourceUrl} /></h4><dl>
      <div><dt>Revenue / net earnings</dt><dd>{billions(period.revenue)} / {billions(period.earnings)}</dd></div>
      <div><dt>Reported / adjusted operating cash flow</dt><dd>{billions(period.reportedOperatingCashFlow)} / {billions(period.adjustedOperatingCashFlow)}</dd></div>
      <div><dt>Cash capital expenditure / share compensation</dt><dd>{billions(period.capitalExpenditure)} / {billions(period.shareBasedCompensation)}</dd></div>
    </dl><p>{period.cashAdjustment?.reason}</p></section>)}
    <p>Trailing period {model.trailing.start} to {model.trailing.end}. Revenue {billions(model.trailing.revenue)}, adjusted operating cash flow {billions(model.trailing.adjustedOperatingCashFlow)}, cash expenditure {billions(model.trailing.capitalExpenditure)}.</p>
    <dl><div><dt>Cash / borrowing / short-term investments</dt><dd>{billions(model.cash?.value)} / {billions(model.debt?.value)} / {billions(model.shortTermInvestments?.value)}</dd></div>
      <div><dt>Modeled share count</dt><dd>{screenNumber.format(model.shareCount)}</dd></div></dl>
    <ul>{model.findings.map(finding => <li key={finding.section}>{finding.summary} <SourceLink url={finding.sourceUrl} /></li>)}</ul>
    <ul>{model.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}</ul>
  </details>
}

function NormalizedEarningsDetails({ summary }) {
  const model = summary.normalizedEarningsModel
  const reference = modeledMarginOfSafetyReference(summary.range)
  return <details className="financial-screen-evidence"><summary>Normalized earnings valuation and downside</summary>
    <p>Research estimates use common earnings after interest and tax, excluding separately identified nonoperating income. Reported cash conversion limits the earnings anchor.</p>
    <p>Modeled earnings anchor {dollars(model.referenceEarningsPerShare)} per share. Cash cross-check {billions(model.cashProxy)}.</p>
    {Number.isFinite(model.trailingLeasePrincipal) && Number.isFinite(model.trailingLeaseAdditions)
      ? <p>Trailing finance lease principal {dollars(model.trailingLeasePrincipal / 1e6)}M. New finance lease assets {dollars(model.trailingLeaseAdditions / 1e6)}M. The cash cross-check deducts the larger amount.</p>
      : null}
    {reference ? <p>Conditional {reference.marginPercent}% margin-of-safety reference {dollars(reference.value)} per share.</p> : null}
    <dl>{Object.entries(model.scenarios).map(([name, scenario]) => <div key={name}>
      <dt>{name[0].toUpperCase() + name.slice(1)}</dt><dd>{dollars(scenario.intrinsicValuePerShare)} per share · {scenario.assumptions.earningsMultiple}× multiple and {percent(scenario.assumptions.earningsFactor)} of normalized earnings</dd>
    </div>)}</dl>
    <p>Combined adverse assumptions give {dollars(model.stress.valuePerShare)} per share.</p>
    <dl>{model.sensitivity.map(factor => <div key={factor.key}><dt>{factor.label}</dt>
      <dd>{factor.cells.map(cell => (factor.key === 'earningsMultiple' ? cell.input + '×' : percent(cell.input)) + ' → ' + dollars(cell.valuePerShare)).join(' · ')}</dd>
    </div>)}</dl>
    <h4>Normalized earnings from reported periods</h4>
    <dl>{model.history.map(period => <div key={period.end}><dt>{period.end}</dt>
      <dd>{billions(period.value)} · <SourceLink url={period.sourceUrl} /></dd>
    </div>)}</dl>
    <ul>{model.findings.map(finding => <li key={finding.section}>{finding.summary} <SourceLink url={finding.sourceUrl} /></li>)}</ul>
    <ul>{model.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}</ul>
  </details>
}

export function InvestmentScreenEvidence({ candidate, valuationCurrent = false, historicalValuation = null }) {
  return <>
    {historicalValuation ? <section aria-label="Historical valuation"><h4>Historical modeled valuation</h4>
      <p>Bear {usd.format(historicalValuation.range.low)} · Base {usd.format(historicalValuation.range.base)} · Bull {usd.format(historicalValuation.range.high)} per share.</p>
      <p>Fiscal period {historicalValuation.periodEnd} · accession {historicalValuation.filing.accession} · model {historicalValuation.assumptionProfileVersion} · calculated {historicalValuation.calculatedAt ?? 'date unavailable'}.</p>
      <p>Current price comparison and personalized eligibility require fresh financial verification.</p>
    </section> : null}
    {(valuationCurrent || historicalValuation) && candidate.valuationStatus === 'VALUATION_QUALIFIED' && candidate.valuationSummary?.cyclicalModel ? <CyclicalValuationDetails summary={candidate.valuationSummary} /> : null}
    {(valuationCurrent || historicalValuation) && candidate.valuationStatus === 'VALUATION_QUALIFIED' && candidate.valuationSummary?.normalizedEarningsModel ? <NormalizedEarningsDetails summary={candidate.valuationSummary} /> : null}
    {candidate.metrics ? <FinancialMetrics metrics={candidate.metrics} /> : null}
    {candidate.cashFlowEvidence ? <details className="financial-screen-evidence"><summary>Cash-flow evidence by reporting period</summary>
      {Object.entries(candidate.cashFlowEvidence).map(([period, observations]) => <section key={period}>
        <h4>{period === 'yearToDate' ? 'Fiscal year to date' : period === 'quarterly' ? 'Discrete quarter' : 'Annual'}</h4>
        <DollarObservations observations={observations} labels={CASH_LABELS} />
      </section>)}
    </details> : null}
    {candidate.borrowingEvidence ? <details className="financial-screen-evidence"><summary>Borrowing and lease evidence</summary>
      <p>Reported long-term debt is a cross-check on the current and noncurrent amounts. Lease liabilities are shown separately. Missing borrowing components remain unavailable.</p>
      <DollarObservations observations={candidate.borrowingEvidence} labels={BORROWING_LABELS} />
    </details> : null}
    {candidate.valuationIssues?.length ? <details className="financial-screen-evidence"><summary>Valuation eligibility · {candidate.valuationStatus?.replaceAll('_', ' ').toLowerCase()}</summary>
      <ul>{candidate.valuationIssues.map(issue => <li key={issue}>{issue.replaceAll('_', ' ')}</li>)}</ul>
      <dl>{Object.entries({ ...candidate.valuationCapitalClaims, ...candidate.valuationObligations }).map(([key, point]) => <div key={key}>
        <dt>{key.replace(/([a-z])([A-Z])/g, '$1 $2')}</dt><dd>{point && Number.isFinite(point.value) ? <>{screenNumber.format(point.value)} {point.unit} · {point.end} · <SourceLink url={point.sourceUrl} /></> : 'Unavailable'}</dd>
      </div>)}</dl>
    </details> : null}
  </>
}
