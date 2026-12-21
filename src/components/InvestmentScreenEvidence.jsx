const SCREEN_METRIC_LABELS = {
  operatingMargin: 'Operating margin', freeCashFlowMargin: 'Free cash flow margin',
  revenueGrowth: 'Revenue growth', debtToEquity: 'Debt to equity',
}
const CASH_LABELS = { operatingCashFlow: 'Operating cash flow', capitalExpenditure: 'Cash expenditure', freeCashFlow: 'Free cash flow' }
const BORROWING_LABELS = {
  currentLongTermDebt: 'Current maturities of long-term debt', noncurrentLongTermDebt: 'Noncurrent long-term debt',
  shortTermBorrowings: 'Short-term borrowing / commercial paper liability', reportedLongTermDebt: 'Reported long-term debt including current portion',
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
    <dd>{observation ? <>{usd.format(observation.value)} USD · {observation.start ? `${observation.start} to ` : 'As of '}{observation.end} · <SourceLink url={observation.sourceUrl} /> · {observation.concept}</> : 'Unavailable for the current reporting period'}</dd>
  </div>)}</dl>
}

export function InvestmentScreenEvidence({ candidate }) {
  return <>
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
