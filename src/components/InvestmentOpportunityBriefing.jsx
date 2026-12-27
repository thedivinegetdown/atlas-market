import { researchSourceUrl } from '../../lib/discovery/investmentOpportunityBriefing.js'
import { InvestmentScreenEvidence } from './InvestmentScreenEvidence.jsx'
import { ComparativeInvestmentResearch } from './ComparativeInvestmentResearch.jsx'
import { InvestmentOpportunityShortlist } from './InvestmentOpportunityShortlist.jsx'
import { useInvestmentOpportunityBriefing } from '../hooks/useInvestmentOpportunityBriefing.js'
import { modeledMarginOfSafetyReference } from '../../lib/intelligence/longTermActionPolicyDefinition.js'

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const labels = { revenueGrowth: 'Annual revenue growth', operatingMargin: 'Operating margin', freeCashFlowMargin: 'Free cash flow margin', debtToEquity: 'Debt/equity' }
const display = value => String(value ?? '').replaceAll('_', ' ').toLowerCase()

function Source({ url, children }) {
  const href = researchSourceUrl(url)
  return href ? <a href={href}>{children}</a> : null
}

function Observation({ name, metric }) {
  const available = Number.isFinite(metric?.value) && ['percent', 'ratio'].includes(metric.unit) && researchSourceUrl(metric.sourceUrl) && metric.end
  return <div><dt>{labels[name]}</dt><dd>{available ? <>
    {number.format(metric.value)}{metric.unit === 'ratio' ? '×' : '%'} · <Source url={metric.sourceUrl}>filing</Source>
    <small> {metric.start ? metric.start + ' to ' : 'As of '}{metric.end}</small>
  </> : 'Unavailable'}</dd></div>
}

function ResearchOpportunity({ item, ResearchLink }) {
  const { candidate, valuation, margin, changes, filingRisks } = item
  const reference = modeledMarginOfSafetyReference(valuation?.range)
  const { symbol, issuer, score, comparisonIndustry, cashExpenditureBasis, fund, metrics, reasons } = candidate
  const route = candidate.researchRoute ?? (candidate.suitability?.financialResearch ? '/research/' + symbol : null)
  const concerns = (candidate.riskSignals ?? []).map(display)
  const negativeCashFlow = ['quarterly', 'yearToDate'].filter(period => candidate.cashFlowEvidence?.[period]?.freeCashFlow?.value < 0)
  return <article className="investment-briefing-card">
    <h4>{symbol} · {issuer}</h4>
    <p><strong>Research-qualified</strong>{Number.isInteger(score) ? ' · ' + score + '/4 financial criteria' : ' · comparable ranking unavailable'}</p>
    {comparisonIndustry ? <p>SEC industry {comparisonIndustry} · {display(cashExpenditureBasis)}</p> : null}
    {fund ? <p>{fund.index} · {number.format(fund.expensePercent)}% expense ratio · <Source url={fund.feeSourceUrl}>Fee source</Source> · <Source url={fund.holdingsSourceUrl}>Holdings</Source></p>
      : <dl className="investment-briefing-metrics">{Object.keys(labels).map(name => <Observation key={name} name={name} metric={metrics?.[name]} />)}</dl>}
    {valuation ? <div><strong>Valuation-qualified · modeled USD/share</strong><p>Bear {money.format(valuation.range.low)} · Base {money.format(valuation.range.base)} · Bull {money.format(valuation.range.high)}</p>
      {reference ? <p>Conditional {reference.marginPercent}% base-value margin reference: {money.format(reference.value)} per share. Research comparison only; a qualifying quote and Owner review are required for purchase terms.</p> : null}
      <p>{display(valuation.method)} · <Source url={valuation.sourceUrl}>Financial inputs</Source>. Review model assumptions in Research.</p>
      {valuation.sources?.length > 1 ? <p>{valuation.sources.map((source, index) => <span key={source}><Source url={source}>Input filing {index + 1}</Source>{' '}</span>)}</p> : null}
      {margin ? <p>Base-model margin of safety {number.format(margin.value)}% · quote {money.format(margin.price.value)} from {margin.price.source} at <time>{margin.price.asOf}</time>; expires <time>{margin.expiresAt}</time>.</p> : <p>Price-relative margin of safety unavailable without matching current price evidence.</p>}</div>
      : <p>{candidate.valuationStatus === 'VALUATION_QUALIFIED' ? 'Saved qualification cannot support a current valuation. Review the model and evidence in Research.' : 'Valuation evidence unavailable or specialized methodology required.'}</p>}
    {concerns.length ? <p><strong>Financial weaknesses</strong> · {concerns.join(', ')}.</p> : Number.isInteger(score) && score === 4 ? <p>All four initial financial criteria met.</p> : null}
    {negativeCashFlow.map(period => <p key={period}><strong>Counterargument</strong> · negative {period === 'yearToDate' ? 'year-to-date' : 'discrete-quarter'} free cash flow · <Source url={candidate.cashFlowEvidence[period].freeCashFlow.sourceUrl}>filing</Source>.</p>)}
    {changes.length ? <div><strong>Material changes</strong>{changes.map(change => <p key={change.metric}>{labels[change.metric]} {number.format(change.previous.value)} → {number.format(change.current.value)}{change.current.unit === 'ratio' ? '×' : '%'} · <Source url={change.previous.sourceUrl}>Earlier {change.previous.end}</Source> · <Source url={change.current.sourceUrl}>Current {change.current.end}</Source></p>)}</div> : <p>No material change confirmed from retained comparable reporting periods.</p>}
    <details><summary>Evidence, risks and counterarguments</summary>
      <p>Initial financial criteria do not establish business quality, liquidity, fair value or investment eligibility. Review the full filing and thesis before deciding.</p>
      {filingRisks.map(risk => <blockquote key={risk.key}>{risk.excerpt} · <Source url={risk.sourceUrl}>Filing risk disclosure</Source></blockquote>)}
      {reasons?.length ? <ul>{[...new Set(reasons)].map(reason => <li key={reason}>{reason}</li>)}</ul> : null}
      <InvestmentScreenEvidence candidate={candidate} valuationCurrent={Boolean(valuation)} />
    </details>
    <p>Reported period {candidate.asOf ?? 'unavailable'} · {candidate.retrievedAt ? <>retrieved <time dateTime={candidate.retrievedAt}>{candidate.retrievedAt}</time> · </> : null}current through <time dateTime={candidate.expiresAt}>{candidate.expiresAt}</time> · <Source url={candidate.sourceUrl}>Source evidence</Source>.</p>
    <p><strong>Next research action</strong> · {fund ? 'Review fund costs, holdings and concentration.' : valuation ? 'Review scenario assumptions and obtain a qualifying price before assessing entry.' : 'Review financial gaps and applicable valuation methodology.'}
      {route ? <> <ResearchLink to={route}>Review {symbol} Research</ResearchLink></> : null}</p>
  </article>
}

export function InvestmentOpportunityBriefing({ results, changes, discovery, evaluatedQuotes, receivedAt = 0, ResearchLink }) {
  const briefing = useInvestmentOpportunityBriefing({ results, changes, discovery, evaluatedQuotes, receivedAt })
  return <InvestmentOpportunityBriefingView briefing={briefing} discovery={discovery} ResearchLink={ResearchLink} />
}

export function InvestmentOpportunityBriefingView({ briefing, discovery, ResearchLink }) {
  return <section className="investment-briefing" aria-label="Investment opportunity briefing">
    <h3>Investment opportunity briefing</h3>
    <p>Two-minute research review · deterministic financial evidence · no portfolio information or additional acquisition required.</p>
    <p role="status"><strong>{briefing.screened}/{briefing.total} securities screened</strong>{briefing.screened ? <> · {briefing.qualified} research-qualified · {briefing.valuationQualified} valuation-qualified · {briefing.needsEvidence} requiring current or additional evidence ({briefing.pending ? `${briefing.pending} awaiting timestamp alignment · ` : ''}{briefing.expired} expired · {briefing.unavailable} unavailable).</> : ' · no screening evidence available yet.'}</p>
    <InvestmentOpportunityShortlist shortlist={briefing.shortlist} hasContributionReview={Boolean(discovery?.weeklyContribution)} ResearchLink={ResearchLink} />
    {briefing.leaders.length ? <>
      <h4>Research leaders by comparable group</h4><p>Showing {briefing.leaders.length} of {briefing.peerGroupCount} industry and cash-expenditure group leaders, ordered by snapshot size rank.</p>
      <div className="investment-briefing-grid">{briefing.leaders.map(item => <ResearchOpportunity key={item.candidate.symbol} item={item} ResearchLink={ResearchLink} />)}</div>
    </> : <p>{briefing.pending ? 'Waiting for newly retrieved evidence timestamps to align with the session clock.' : 'No current comparable research leaders. Run or continue the existing discovery below.'}</p>}
    {briefing.otherValuations.length ? <details><summary>Additional valuation-qualified research</summary><div className="investment-briefing-grid">{briefing.otherValuations.map(item => <ResearchOpportunity key={item.candidate.symbol} item={item} ResearchLink={ResearchLink} />)}</div></details> : null}
    {briefing.unranked.length ? <details><summary>Other research-qualified securities</summary><div className="investment-briefing-grid">{briefing.unranked.map(item => <ResearchOpportunity key={item.candidate.symbol} item={item} ResearchLink={ResearchLink} />)}</div></details> : null}
    {briefing.previousResearch.length ? <details open={briefing.qualified===0}><summary>Previously qualified research ({briefing.previousResearchCount}) · current evidence expired</summary>
      <p>Retained research from the last available screening remains useful between weekly discovery cycles. Current ranks, price-relative comparisons and purchase terms require renewed qualifying evidence. Saved valuation ranges are shown first when their original filing can be verified.</p>
      <ul>{briefing.previousResearch.map(({ candidate, valuation }) => <li key={candidate.symbol}><strong>{candidate.symbol} · {candidate.issuer}</strong> · reported period {candidate.asOf ?? 'unavailable'} · evidence retrieved {candidate.retrievedAt ?? 'unavailable'}. Last recency check {candidate.filingVerification?.verifiedAt ?? 'unavailable'}.
        {valuation ? <p>Historical model · bear {money.format(valuation.range.low)} · base {money.format(valuation.range.base)} · bull {money.format(valuation.range.high)} per share · {valuation.assumptionProfileVersion} · calculated {valuation.calculatedAt ?? 'date unavailable'}.</p> : null}
        {Number.isInteger(candidate.score)?` Previously met ${candidate.score}/4 financial criteria.`:''} <Source url={candidate.sourceUrl}>Original source</Source>{' · '}
        {candidate.researchRoute?<ResearchLink to={candidate.fund ? candidate.researchRoute : `/research/${candidate.symbol}?view=financial-screen`}>Review {candidate.symbol} Research</ResearchLink>:null}</li>)}</ul>
    </details>:null}
    {briefing.gaps.length ? <details><summary>Evidence requiring attention ({briefing.needsEvidence})</summary><ul>{briefing.gaps.map(({ candidate, current, freshnessStatus }) => <li key={candidate.symbol}>
      <strong>{candidate.symbol}</strong> · {current ? candidate.reasons?.[0] ?? candidate.suitability?.evidence ?? 'Further evidence required.' : freshnessStatus === 'PENDING_TIMESTAMP_ALIGNMENT' ? 'Awaiting timestamp alignment.' : freshnessStatus === 'EXPIRED' ? `Source verification expired ${candidate.expiresAt}. Retained filing research remains available.` : 'Current evidence could not be verified.'} · <Source url={candidate.sourceUrl}>Source</Source>
    </li>)}</ul><p>See screening results for remaining gaps.</p></details> : null}
    <details><summary>Compare long-term research candidates</summary><ComparativeInvestmentResearch comparison={briefing.comparison} ResearchLink={ResearchLink} /></details>
    <h4>Personalized proposals for human review</h4>
    {briefing.recommendations.length ? <>
      <p>{briefing.recommendationCount} existing portfolio proposals eligible for human review. Review the complete evaluation below.</p>
      <ul>{briefing.recommendations.map(candidate => <li key={candidate.symbol}>
        <strong>{candidate.symbol} · {candidate.recommendation}</strong> · {money.format(candidate.proposedPlan.proposedAmountUsd)} proposed · {candidate.proposedPlan.proposedShareQuantity} shares · limit {money.format(candidate.proposedPlan.limitPriceUsd)}.
        {Number.isFinite(candidate.scoreComponents?.marginOfSafetyPercent) ? <> Base-model margin of safety {number.format(candidate.scoreComponents.marginOfSafetyPercent)}%.</> : null}
        {' '}Quote {money.format(candidate.summary.price.value)} from {candidate.summary.price.source} at <time>{candidate.summary.price.asOf}</time> · expires <time>{candidate.proposedPlan.quoteExpiresAt}</time>. <Source url={candidate.summary.filingSourceUrl}>Filing</Source> · <ResearchLink to={'/research/' + candidate.symbol}>Full review</ResearchLink>.
      </li>)}</ul>
    </> : <p>No current actionable proposals in this briefing. Price-relative margin of safety and investment terms require an eligible current evaluation.</p>}
    <p>Human decision and manual Fidelity execution only.</p>
  </section>
}
