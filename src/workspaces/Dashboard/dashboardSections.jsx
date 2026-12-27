import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { compareFinancialChanges, summarizeDiscoveryCycle } from '../../../lib/discovery/investmentDiscoveryCycle.js'
import { DISCOVERY_CYCLE_SEC_BUDGET, DISCOVERY_CYCLE_TARGETS } from '../../../lib/discovery/researchUniverse.js'
import { WEEKLY_DISCOVERY_FREQUENCY_HOURS } from '../../../lib/discovery/recurringDiscoveryPolicy.js'
import { useDurableDiscovery } from '../../hooks/useDurableDiscovery.js'
import { Link, useInRouterContext } from 'react-router-dom'
import { DEFAULT_LONG_TERM_RESEARCH_SYMBOLS, MAX_LONG_TERM_RESEARCH_SYMBOLS } from '../../../lib/market/longTermWatchlist.js'
import { FUNDAMENTAL_ISSUERS, FUNDAMENTAL_SUPPORT_STATES } from '../../../lib/research/fundamentalIssuerRegistry.js'
import { VTI_IDENTITY } from '../../../lib/research/fundEvidenceRegistry.js'
import { getLongTermQuoteDeadline } from '../../../lib/intelligence/longTermQuoteDeadline.js'
import { AlertsPanel, DiagnosticsPanel, MarketOverviewPanel, PortfolioSummaryPanel, WatchlistPanel } from '../../components/panels.jsx'
import { MetricCard, WorkspacePanel } from '../../components/workspace/WorkspacePage.jsx'
import { useDailyBriefing } from '../../hooks/useDailyBriefing.js'
import { MarketDataStatus } from '../../components/MarketDataStatus.jsx'
import { VtiIssuerExposure } from '../../components/VtiIssuerExposure.jsx'
import { workspaceApiClient } from '../../api/workspaceApiClient.js'
import { InvestmentScreenEvidence } from '../../components/InvestmentScreenEvidence.jsx'
import { InvestmentOpportunityBriefingView } from '../../components/InvestmentOpportunityBriefing.jsx'
import { researchCandidateFreshness } from '../../../lib/discovery/investmentOpportunityBriefing.js'
import { FinancialEvidenceRefresh } from '../../components/FinancialEvidenceRefresh.jsx'
import { withFinancialRevalidation } from '../../../lib/discovery/financialRevalidationContract.js'
import { useInvestmentOpportunityBriefing } from '../../hooks/useInvestmentOpportunityBriefing.js'
import { broadScreenPageSize, nextBroadScreenOffset, useMarketSession } from '../../state/marketSessionState.js'

function display(value) { return String(value ?? 'UNKNOWN').replaceAll('_', ' ') }
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const DISCOVERY_SYMBOLS = [VTI_IDENTITY, ...FUNDAMENTAL_ISSUERS.filter(({ supportState }) => supportState === FUNDAMENTAL_SUPPORT_STATES.SUPPORTED)]

function useOpportunityClock(discovery) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!discovery) return
    const checkedAt = Math.max(Date.now(), Date.parse(discovery.generatedAt) || 0)
    const deadlines = new Set([
      ...discovery.qualified.map(({ proposedPlan }) => Date.parse(proposedPlan?.quoteExpiresAt)),
      ...discovery.qualified.map(({ proposedPlan }) => Date.parse(proposedPlan?.vtiIssuerExposure?.expiresAt)),
      ...discovery.watch.map(({ proposedPlan }) => Date.parse(proposedPlan?.quoteExpiresAt)),
      ...[...discovery.qualified, ...discovery.watch].map(({ summary }) => Date.parse(summary?.price?.expiresAt)),
      ...(discovery.holdingReviews ?? []).map(({ quoteExpiresAt }) => Date.parse(quoteExpiresAt)),
      ...(discovery.portfolioOverview?.holdings ?? []).map(({ mark }) => Date.parse(mark?.expiresAt)),
      Date.parse(discovery.portfolioOverview?.snapshotExpiresAt),
      Date.parse(discovery.portfolioOverview?.vtiLookThrough?.expiresAt),
      Date.parse(discovery.capitalAlternatives?.expiresAt),
      Date.parse(discovery.weeklyContribution?.selection?.expiresAt),
      ...(discovery.weeklyContribution?.alternatives ?? []).map(({ expiresAt }) => Date.parse(expiresAt)),
      ...(discovery.companyComparison?.companies ?? []).map(({ marginOfSafety }) => Date.parse(marginOfSafety?.expiresAt)),
      getLongTermQuoteDeadline(discovery.fundAllocationOpportunity),
    ])
    const timers = [...deadlines].filter((deadline) => Number.isFinite(deadline) && deadline - checkedAt < 2_147_483_647).map((deadline) => setTimeout(() => {
      const expiredAt = Math.max(Date.now(), deadline + 1)
      setNow((previous) => Math.max(previous, expiredAt))
    }, Math.max(0, deadline - checkedAt + 1)))
    return () => timers.forEach(clearTimeout)
  }, [discovery])
  return now
}

function OpportunitySizing({ plan, cashUsd, now }) {
  const { proposedAmountUsd, proposedShareQuantity, limitPriceUsd, quoteExpiresAt, beforeIssuerAllocationPercent, afterIssuerAllocationPercent } = plan
  const allocationAvailable = [beforeIssuerAllocationPercent, afterIssuerAllocationPercent].every((value) => Number.isFinite(value) && value >= 0 && value <= 100)
  return <>
    <p>{usd.format(proposedAmountUsd)} proposed · {proposedShareQuantity} shares · limit {usd.format(limitPriceUsd)}.
      {quoteExpiresAt ? <> Proposal expires <time dateTime={quoteExpiresAt}>{new Date(quoteExpiresAt).toLocaleTimeString()}</time>.</> : null}</p>
    {allocationAvailable ? <p>Estimated direct Roth IRA allocation goes from {beforeIssuerAllocationPercent.toFixed(2)}% to {afterIssuerAllocationPercent.toFixed(2)}% at the quoted price.</p> : null}
    <VtiIssuerExposure exposure={plan.vtiIssuerExposure} now={now} />
    {Number.isFinite(cashUsd) && cashUsd >= proposedAmountUsd
      ? <p>Reported cash remaining if this proposal is filled at its limit {usd.format(cashUsd - proposedAmountUsd)} before costs.</p> : null}
  </>
}

function hasCurrentCandidateEvidence(candidate, now) {
  const deadlines = []
  if (candidate.summary?.price) deadlines.push(Date.parse(candidate.summary.price.expiresAt))
  if (candidate.proposedPlan) deadlines.push(Date.parse(candidate.proposedPlan.quoteExpiresAt))
  return deadlines.length > 0 && deadlines.every((deadline) => deadline >= now)
}

function LongTermCandidateList({ title, candidates, now, cashUsd, blocked = false }) {
  if (!candidates?.length) return null
  return <section><h3>{title}</h3><ol>{candidates.map((candidate) => {
    const current = hasCurrentCandidateEvidence(candidate, now)
    const price = candidate.summary?.price
    const plan = current ? candidate.proposedPlan : null
    return <li key={candidate.symbol}>
      <strong>{candidate.symbol} · {blocked || current ? display(candidate.recommendation) : 'Review needs refresh'}</strong>
      {blocked ? <p>Required evidence is incomplete.</p> : current ? <p>Transparent score {candidate.rankingScore} · base-value margin of safety {candidate.scoreComponents?.marginOfSafetyPercent ?? 'unavailable'}%.</p>
        : <p>Refresh the evaluation for current proposal terms.</p>}
      {plan ? <OpportunitySizing plan={plan} cashUsd={cashUsd} now={now} /> : null}
      {current && price ? <p>Quote {usd.format(price.value)} from {price.source}
        {' '}at <time dateTime={price.asOf}>{new Date(price.asOf).toLocaleString()}</time>.</p> : null}
      {current ? candidate.summary?.reasons?.map((reason) => <p key={reason}>{reason}</p>) : null}
      {candidate.summary?.risks?.length ? <details><summary>Material risks</summary><ul>{candidate.summary.risks.map((risk) => <li key={risk}>{risk}</li>)}</ul></details> : null}
      {candidate.blockers?.length ? <ul>{candidate.blockers.map(({ stage, reason }) => <li key={stage}>{reason || display(stage)}</li>)}</ul> : null}
      <a href={`/research/${candidate.symbol}`}>Open {candidate.symbol} Research</a>
      {candidate.summary?.filingSourceUrl ? <> · <a href={candidate.summary.filingSourceUrl}>SEC filing</a></> : null}
    </li>
  })}</ol></section>
}

function FundAllocationOpportunity({ decision, now, cashUsd }) {
  if (!decision) return null
  const sizing = decision.sizing
  const allocation = decision.fundAllocation
  const deadline = getLongTermQuoteDeadline(decision)
  const current = deadline != null && deadline >= now
  const needsRefresh = !current && Boolean(decision.price || sizing?.status === 'OWNER_REPORTED_CONTEXT' || allocation?.currentPercent != null)
  return <section aria-label="VTI allocation check"><h3>VTI allocation check</h3>
    <strong>{needsRefresh ? 'Review needs refresh' : display(decision.recommendation)}</strong>
    {allocation ? <p>Reviewed target {allocation.targetPercent}% · direct allocation {allocation.currentPercent == null || !current ? 'unavailable' : `${allocation.currentPercent.toFixed(2)}%`}.</p> : null}
    {current && sizing?.status === 'OWNER_REPORTED_CONTEXT'
      ? <OpportunitySizing plan={{ ...sizing, quoteExpiresAt: new Date(deadline).toISOString() }} cashUsd={cashUsd} now={now} /> : null}
    {needsRefresh ? <p>Refresh the evaluation for current proposal terms.</p> : null}
    {decision.missingEvidence?.length ? <ul>{decision.missingEvidence.map(({ key, reason }) => <li key={key}>{reason}</li>)}</ul>
      : !needsRefresh && decision.actionReasons?.length ? <p>{decision.actionReasons[0]}</p> : null}
    <a href="/research/VTI">Open VTI Research</a>
  </section>
}

function LongTermCapitalAlternatives({ comparison, now }) {
  if (!comparison || !(Date.parse(comparison.expiresAt) >= now)) return null
  return <section aria-label="Compare uses of reported cash">
    <h3>Compare uses of reported cash</h3>
    <p>Each option starts with the same {usd.format(comparison.availableCashUsd)} of reported cash. Compare them one at a time and re-evaluate after cash or holdings change.</p>
    <ul>
      <li><strong>Keep cash</strong> · {usd.format(comparison.availableCashUsd)} remaining.</li>
      {comparison.alternatives.map(({ symbol, recommendation, proposedAmountUsd, proposedShareQuantity, limitPriceUsd, cashRemainingUsd }) => <li key={symbol}>
        <a href={`/research/${symbol}`}>{symbol} · {display(recommendation)}</a>
        {' · '}{usd.format(proposedAmountUsd)} at the limit · {proposedShareQuantity} shares · {usd.format(limitPriceUsd)} limit
        {' · '}{usd.format(cashRemainingUsd)} remaining before costs.
      </li>)}
    </ul>
  </section>
}

function WeeklyContributionReview({ review, now }) {
  if (!review) return null
  const { selection, alternatives, exclusions, risks } = review
  const current = selection && Date.parse(selection.expiresAt) >= now
  const competing = alternatives.filter(({ expiresAt }) => Date.parse(expiresAt) >= now)
  return <section id="weekly-contribution-review" aria-label="Weekly contribution review">
    <h3>Weekly contribution review</h3>
    <p>{current ? review.reason : selection ? 'Keep cash while the previous proposal is refreshed.' : review.reason}</p>
    {current ? <>
      <p><strong><a href={'/research/' + selection.symbol}>{selection.symbol} for human review</a></strong> · {usd.format(selection.proposedAmountUsd)} at the limit,{' '}
        {selection.proposedShareQuantity} shares, {usd.format(selection.limitPriceUsd)} per share · {usd.format(selection.cashRemainingUsd)} remaining before costs.</p>
      {Number.isFinite(selection.beforePercent) && Number.isFinite(selection.afterPercent) ? <p>Estimated direct allocation at the reference quote{' '}
        {selection.beforePercent.toFixed(2)}% → {selection.afterPercent.toFixed(2)}%.</p> : null}
      {risks.map(risk => <p key={risk}>{risk}</p>)}
    </> : null}
    {competing.length || exclusions.length ? <details><summary>Compare candidates and evidence gaps</summary><ul>
      {competing.map(item => <li key={item.symbol}><a href={'/research/' + item.symbol}>{item.symbol}</a> meets the existing review criteria.
        {' '}No reviewed company allocation target ranks it. Independent proposal {usd.format(item.proposedAmountUsd)} · {item.proposedShareQuantity} shares
        {' '}at {usd.format(item.limitPriceUsd)} · {usd.format(item.cashRemainingUsd)} remaining before costs.
        {Number.isFinite(item.beforePercent) && Number.isFinite(item.afterPercent) ? <> Direct allocation {item.beforePercent.toFixed(2)}% → {item.afterPercent.toFixed(2)}%.</> : null}
        {item.reason ? <> {item.reason}</> : null}{item.risk ? <> Risk: {item.risk}</> : null}</li>)}
      {exclusions.map(({ symbol, reason }) => <li key={symbol}><strong>{symbol}</strong> · {reason}</li>)}
    </ul></details> : null}
  </section>
}

function LongTermHoldingReviews({ reviews, now }) {
  if (!reviews?.length) return null
  return <section><h3>Review existing holdings</h3><ul>{reviews.map(({ symbol, recommendation, price, quoteExpiresAt, plannedSale, reasons, sizingLimitation }) => {
    const current = Date.parse(quoteExpiresAt) >= now
    return <li key={symbol}>
      <strong>{symbol} · {current ? display(recommendation) : 'Review needs refresh'}</strong>
      {current && reasons[0] ? <p>{reasons[0]}</p> : null}
      {current && plannedSale ? <p>{plannedSale.proposedShareQuantity} shares · estimated gross proceeds {usd.format(plannedSale.estimatedGrossProceedsUsd)} at the quoted price.
        {plannedSale.minimumPriceUsd ? <> Minimum price {usd.format(plannedSale.minimumPriceUsd)}.</> : null}
        {plannedSale.afterIssuerAllocationPercent != null ? <> Estimated direct allocation {plannedSale.afterIssuerAllocationPercent}% after the proposed reduction.</> : null}
      </p> : current && sizingLimitation ? <p>{sizingLimitation}</p> : null}
      {current ? <p>Quote {usd.format(price.value)} from {price.source} on {price.mic} at <time dateTime={price.asOf}>{new Date(price.asOf).toLocaleString()}</time>.
        {' '}Review terms expire <time dateTime={quoteExpiresAt}>{new Date(quoteExpiresAt).toLocaleTimeString()}</time>.</p>
        : <p>Refresh the evaluation for current proposal terms.</p>}
      <a href={`/research/${symbol}`}>Open {symbol} Research</a>
    </li>
  })}</ul></section>
}

function InvestmentResearchScreen({ result }) {
  const broad = result.universe === 'top100'
  const inRouter = useInRouterContext()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const checkedAt = Date.now()
    const timers = result.candidates.map(({ expiresAt }) => Date.parse(expiresAt)).filter((deadline) => deadline > checkedAt)
      .map((deadline) => setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, deadline - checkedAt + 1)))
    return () => timers.forEach(clearTimeout)
  }, [broad, result])
  const status = candidate => researchCandidateFreshness(candidate, result, Math.max(now, Date.parse(result.generatedAt) || 0))
  const current = candidate => status(candidate) === 'CURRENT'
  const ranked = (candidate) => current(candidate) && Number.isFinite(candidate.score)
  const comparisonGroup = (candidate) => `${candidate.comparisonIndustry ?? ''}:${candidate.cashExpenditureBasis ?? ''}`
  const candidates = broad ? [...result.candidates].sort((a, b) => Number(ranked(b)) - Number(ranked(a))
    || (ranked(a) && ranked(b) ? comparisonGroup(a).localeCompare(comparisonGroup(b)) || b.score - a.score : 0) || a.sourceRank - b.sourceRank) : result.candidates
  const qualified = candidates.filter((candidate) => current(candidate) && candidate.stage === 'RESEARCH_QUALIFIED').length
  const expired = candidates.filter(candidate => status(candidate) === 'EXPIRED').length
  const unavailable = candidates.filter(candidate => status(candidate) === 'UNAVAILABLE').length
  const pending = candidates.filter(candidate => status(candidate) === 'PENDING_TIMESTAMP_ALIGNMENT').length
  return <section aria-label="Investment research screening">
    {broad ? <><p>Market-cap membership as of <time dateTime={result.snapshot.asOf}>{result.snapshot.asOf}</time> · <a href={result.snapshot.sourceUrl}>Ranking source</a> · <a href={result.snapshot.identitySourceUrl}>SEC identity source</a>.</p>
      <p>{result.snapshot.coverage}</p><p>Financial ranking within the same SEC industry group and cash-expenditure definition. Four equal criteria: positive operating margin, positive free cash flow margin, positive annual revenue growth, and debt/equity between 0 and 2. These are initial research criteria.</p>
      <p>{result.snapshot.status === 'REFRESH_REQUIRED' ? 'Universe snapshot requires refresh. Screening is paused.' : 'No quote requests or actionable recommendations are generated during screening.'}</p></> : null}
    <p role="status">{candidates.length} of {result.universeSize} {broad ? 'snapshot candidates' : 'registered securities'} screened · {qualified} research-qualified at screening.
      {result.status === 'PROVIDER_PAUSED' ? ' SEC requests paused after a rate limit or timeout.' : ''}
      {result.pausedSymbol ? ` Resume at ${result.pausedSymbol}.` : ''}</p>
    {broad ? <><p>{candidates.filter(({ retrievedAt }) => retrievedAt).length} with identity-bound SEC evidence · {candidates.length - qualified - expired - unavailable - pending} unqualified · {expired} expired · {unavailable} unavailable{pending ? ` · ${pending} awaiting timestamp alignment` : ''} · {Math.max(0, result.universeSize - candidates.length)} remaining.</p>
      {result.providerBudget ? <p>Latest page: {result.providerBudget.cacheHits} cached results · up to {result.providerBudget.maxSecRequests} SEC requests · {result.providerBudget.quoteRequests} quote requests.</p> : null}</> : null}
    <ul>{candidates.map((candidate) => {
      const { symbol, issuer, stage, quality, reasons, asOf, sourceUrl, fund, suitability, sourceRank, riskSignals, researchRoute } = candidate
      const route = researchRoute ?? (!broad ? `/research/${symbol}` : null)
      return <li key={symbol}>
      <strong>{symbol} · {issuer}</strong>
      <p>{current(candidate) ? display(stage) : status(candidate) === 'EXPIRED' ? 'Evidence expired' : status(candidate) === 'PENDING_TIMESTAMP_ALIGNMENT' ? 'Awaiting timestamp alignment' : 'Evidence unavailable'} · {suitability.label}{asOf ? <> · evidence as of <time dateTime={asOf}>{asOf}</time></> : null}.</p>
      {broad ? <p>Snapshot size rank {sourceRank} · {ranked(candidate) ? `${candidate.score}/4 financial criteria met` : 'Financial ranking unavailable'}.</p> : null}
      {broad && candidate.comparisonIndustry && candidate.cashExpenditureBasis ? <p>SEC industry group {candidate.comparisonIndustry} · Cash expenditure basis: {candidate.cashExpenditureBasis === 'PRODUCTIVE_ASSET_CASH_PURCHASES' ? 'productive assets, including software and intangible assets' : 'property, plant and equipment'}.</p> : null}
      {broad && ranked(candidate) && riskSignals.length ? <p>Financial concerns: {riskSignals.map(display).join(', ')}.</p> : null}
      {suitability.companyDecisionModel ? <p>{current(candidate) && candidate.valuationStatus === 'VALUATION_QUALIFIED' ? 'Existing valuation model qualified for research.' : 'Valuation model available in Research.'}</p> : null}
      {quality !== 'NOT_ASSESSED' ? <p>{!current(candidate) ? 'At screening: ' : ''}{display(quality)} for profitability, cash flow, revenue growth and leverage.</p> : null}
      {broad && candidate.retrievedAt ? <p>SEC evidence retrieved <time dateTime={candidate.retrievedAt}>{candidate.retrievedAt}</time> · {display(candidate.freshness)}.</p> : null}
      {!broad && candidate.expiresAt !== undefined ? <p>{Date.parse(candidate.expiresAt) > now ? <>Source evidence current through <time>{candidate.expiresAt}</time>.</> : 'Filed-period research remains visible. Current source evidence is unavailable or expired.'}</p> : null}
      <InvestmentScreenEvidence candidate={candidate} valuationCurrent={current(candidate)} />
      {fund ? <p>{fund.index} · {fund.expensePercent}% expense ratio · {fund.disclosedWeightPercent}% weight in the disclosed holdings.</p> : null}
      {reasons.map((reason) => <p key={reason}>{reason}</p>)}
      <p>{route ? <>{inRouter ? <Link to={route}>Open {symbol} Research</Link> : <a href={route}>Open {symbol} Research</a>}{' · '}</> : null}<a href={sourceUrl}>Source evidence</a></p>
    </li>})}</ul>
  </section>
}

function LongTermPortfolioOverview({ portfolio, now }) {
  if (!portfolio) return null
  if (portfolio.status === 'UNAVAILABLE') return <section aria-label="Roth IRA portfolio overview">
    <p>A current Owner-reported Roth IRA snapshot is required. <a href="/portfolio">Open Portfolio</a></p>
  </section>
  const snapshotCurrent = !portfolio.snapshotExpiresAt || Date.parse(portfolio.snapshotExpiresAt) >= now
  const marksCurrent = snapshotCurrent && portfolio.holdings.every(({ mark }) => mark && Date.parse(mark.expiresAt) >= now)
  const exposure = portfolio.vtiLookThrough
  const exposureCurrent = exposure && (!exposure.expiresAt || Date.parse(exposure.expiresAt) >= now)
  return <section aria-label="Roth IRA portfolio overview"><h3>Roth IRA capital and holdings</h3>
    <p>Owner-reported cash {portfolio.cashUsd == null ? 'unavailable' : usd.format(portfolio.cashUsd)} · snapshot {portfolio.asOfDate}.</p>
    {Number.isFinite(portfolio.totalContributionsUsd) ? <p>Owner-reported total contributions {usd.format(portfolio.totalContributionsUsd)}.</p> : null}
    {!snapshotCurrent ? <p>Update the Owner-reported snapshot to evaluate portfolio allocations.</p> : null}
    {snapshotCurrent && portfolio.cashTrancheCapUsd != null ? <p>Cash-based ceiling per proposal {usd.format(portfolio.cashTrancheCapUsd)} before allocation and entry limits.</p> : null}
    {portfolio.totalMarkedValueUsd != null && marksCurrent ? <p>Estimated marked value with cash {usd.format(portfolio.totalMarkedValueUsd)}.</p>
      : <p>Current prices for all positions are required to estimate account value and allocation.</p>}
    {portfolio.holdings.length ? <ul>{portfolio.holdings.map(({ symbol, quantity, mark, valueUsd, directAllocationPercent }) => <li key={symbol}>
      {symbol} · {quantity} {quantity === 1 ? 'share' : 'shares'}
      {snapshotCurrent && mark && Date.parse(mark.expiresAt) >= now && valueUsd != null ? <> · {usd.format(valueUsd)} from {mark.source}
        {marksCurrent && directAllocationPercent != null ? ` · ${directAllocationPercent.toFixed(2)}% direct allocation` : ''}</> : ' · current value unavailable'}
    </li>)}</ul> : null}
    {marksCurrent && portfolio.cashPercent != null ? <p>Reported cash is {portfolio.cashPercent.toFixed(2)}% of the marked total.</p> : null}
    {marksCurrent && portfolio.concentratedCompanyHoldings?.length ? <p>{portfolio.concentratedCompanyHoldings.join(', ')} above the {portfolio.directCompanyLimitPercent}% direct company allocation limit.</p> : null}
    {marksCurrent && portfolio.downsideScenarios?.length ? <details><summary>Hypothetical portfolio downside</summary>
      <p>Each scenario assumes that every holding falls by the same percentage and reported cash stays steady.</p>
      <ul>{portfolio.downsideScenarios.map(({ holdingsDeclinePercent, lossUsd, accountDeclinePercent, scenarioValueUsd }) => <li key={holdingsDeclinePercent}>
        Holdings down {holdingsDeclinePercent}% · account down {usd.format(lossUsd)} ({accountDeclinePercent.toFixed(2)}%) · estimated value {usd.format(scenarioValueUsd)}
      </li>)}</ul>
    </details> : null}
    {marksCurrent && exposureCurrent ? <details><summary>Disclosed VTI exposure</summary>
      <p>Exposure implied by the partial holdings snapshot dated <time dateTime={exposure.asOfDate}>{exposure.asOfDate}</time>. Weights may have changed since that date.</p>
      <ul>{exposure.exposure.map(({ symbol, throughVtiPercent, minimumCombinedPercent, directHoldingPresent }) => <li key={symbol}>
        {symbol} · {throughVtiPercent.toFixed(2)}% through disclosed VTI holdings
        {directHoldingPresent === false ? ' · no direct holding reported' : ` · ${minimumCombinedPercent.toFixed(2)}% including the direct holding`}
      </li>)}</ul>
      <a href={exposure.sourceUrl}>VTI holdings source</a>
    </details> : null}
  </section>
}

function LongTermCompanyComparison({ comparison, now }) {
  if (!comparison) return null
  const currentModels = comparison.companies.every(({ marginOfSafety }) => marginOfSafety && Date.parse(marginOfSafety.expiresAt) >= now)
  return <details><summary>Compare company research</summary>
    <p>Annual US GAAP figures. Fiscal year ends, business mix and valuation assumptions differ by company.</p>
    <div className="analytics-columns">{comparison.companies.map((company) => <section key={company.symbol}>
      <h3>{company.symbol} · {company.company}</h3>
      <p>Fiscal year ended <time dateTime={company.periodEnd}>{company.periodEnd}</time> · <a href={company.sourceUrl}>Annual SEC filing</a></p>
      <dl>{comparison.metrics.map((metric) => <div key={metric}>
        <dt>{company.metrics[metric].label}</dt><dd>{company.metrics[metric].value.toFixed(2)}% <a href={company.metrics[metric].sourceUrl}>Source</a></dd>
      </div>)}</dl>
      {currentModels ? <p>Base-model margin of safety {company.marginOfSafety.value.toFixed(2)}%. <a href={`/research/${company.symbol}`}>Review assumptions</a></p> : null}
      {company.disclosures.map((disclosure) => <details key={disclosure.key}><summary>{disclosure.title}</summary>
        <blockquote>{disclosure.excerpt}</blockquote><a href={disclosure.sourceUrl}>Filing disclosure</a>
      </details>)}
    </section>)}</div>
  </details>
}

const EMPTY_CYCLE = Object.freeze({ status: 'IDLE', checked: [], results: {}, changes: [], reservedSec: 0, reportedSecCeiling: 0, pages: 0, inFlight: false })
const emptyCycleSnapshot = () => EMPTY_CYCLE
const emptyCycleSubscribe = () => () => {}

function DiscoveryChangeNotifications({ durable, identityKey }) {
  const [loaded, setLoaded] = useState(null)
  const monitoring = durable.server.notificationMonitoring
  const available = durable.server.notificationMonitoringAvailable
  const completedAt = monitoring?.lastCompletedAt
  const runId = durable.server.run?.runId
  const running = durable.server.run?.status === 'running'
  useEffect(() => {
    if (!available || !identityKey) return
    let disposed = false
    workspaceApiClient.getDiscoveryChangeNotifications().then(items => {
      if (!disposed) setLoaded({ identityKey, items })
    }).catch(() => { if (!disposed) setLoaded({ identityKey, error: true }) })
    return () => { disposed = true }
  }, [available, identityKey, completedAt, runId])
  if (!available) return null
  const items = loaded?.identityKey === identityKey ? loaded.items ?? [] : []
  const evidence = (value, name) => <span>{name}: {value.value ?? 'Unavailable'} {value.unit !== 'classification' ? value.unit : ''}{value.period ? ` (${value.period})` : ''}{value.sourceUrl ? <> · <a href={value.sourceUrl}>{name} filing</a></> : null}</span>
  return <section className="financial-screen-evidence" aria-label="Investment research notifications">
    <h4>Investment research notifications</h4>
    <p>{monitoring?.enabled ? 'Enabled for the current weekly discovery authorization.' : 'Disabled. Confirm monitoring to receive in-app research changes after completed weekly discovery.'} The initial scan establishes a baseline. No additional provider requests or automatic trades.</p>
    {runId ? <button type="button" disabled={durable.busy || (!monitoring?.enabled && (!durable.server.runnerAuthorized || running))}
      onClick={() => durable.control(monitoring?.enabled ? 'disable-notifications' : 'enable-notifications', { runId, confirmed: true })}>{monitoring?.enabled ? 'Disable investment notifications' : 'Enable investment notifications'}</button> : null}
    {completedAt ? <p>Last completed comparison <time>{completedAt}</time> · {monitoring.lastDelivered} new notifications.</p> : null}
    {loaded?.identityKey === identityKey && loaded.error ? <p role="alert">Saved notifications are temporarily unavailable.</p> : null}
    {items.length ? items.map(item => <details key={item.id} style={{ overflowWrap: 'anywhere' }}><summary>{item.researchChange.symbol} · {item.researchChange.issuer || item.title} · {display(item.severity)}</summary>
      <p>{item.message} <time>{item.createdAt}</time></p>
      <ul>{item.researchChange.events.map((event,index) => <li key={`${event.kind}-${index}`}><strong>{event.label}</strong><p>{evidence(event.previous,'Previous')}<br />{evidence(event.current,'Current')}</p><p>{event.why}</p></li>)}</ul>
      <LinkOrAnchor to={item.researchChange.route}>Review company research and risks</LinkOrAnchor>
    </details>) : <p>No saved material research changes to review.</p>}
  </section>
}

function DiscoveryCyclePanel({ controller, cycle, progress, disabled, durable, identityKey, briefing }) {
  const [now, setNow] = useState(Date.now)
  const [budget, setBudget] = useState(DISCOVERY_CYCLE_SEC_BUDGET)
  const [frequency, setFrequency] = useState('')
  useEffect(() => {
    const deadlines = [cycle.retryAt, ...Object.values(cycle.results).flatMap(result => (result?.candidates ?? []).map(candidate => Date.parse(candidate.expiresAt)))].filter(deadline => deadline > Date.now())
    const timer = deadlines.length ? setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, Math.max(1, Math.min(...deadlines) - Date.now() + 1))) : null
    return () => clearTimeout(timer)
  }, [cycle, now])
  const summary = summarizeDiscoveryCycle(cycle, Math.max(now, cycle.updatedAt ?? 0))
  const running = ['RUNNING', 'QUEUED'].includes(cycle.status)
  const paused = cycle.status === 'PAUSED'
  const cooling = (cycle.retryAt ?? 0) > Math.max(now, cycle.updatedAt ?? 0)
  return <section className="financial-screen-evidence" aria-label="Complete investment discovery cycle">
    <h3>Full investment discovery</h3>
    <p>Screen the 100-company snapshot and additional registered companies and funds in consecutive read-only batches. No portfolio information or market quotes are required.</p>
    {durable ? <p>Server discovery continues from the saved job when the approved private worker runs. {durable.server.schemaReady === false ? 'The durable discovery schema is not ready.' : durable.server.enabled ? 'Owner enrollment is enabled.' : 'Owner enrollment is disabled or approval expired.'}</p> : null}
    {durable && !running && !paused && durable.server.weeklyRecurring ? <p>Weekly discovery · Monday at 6:00 AM Eastern · maximum {DISCOVERY_CYCLE_SEC_BUDGET} SEC requests, zero quotes, two-hour hosted limit.</p> : null}
    {durable && !running && !paused && !durable.server.weeklyRecurring ? <fieldset disabled={!durable.server.enabled || durable.busy}><legend>Server cycle settings</legend>
      <label>Maximum SEC requests per cycle <input type="number" min="2" max={DISCOVERY_CYCLE_SEC_BUDGET} value={budget} onChange={event => setBudget(event.target.value)} /></label>
      <label>Repeat discovery <select value={frequency} onChange={event => setFrequency(event.target.value)}><option value="">One cycle</option><option value="6">Every 6 hours</option><option value="24">Daily</option><option value="168">Weekly</option></select></label>
    </fieldset> : null}
    {!running && !paused ? <button type="button" disabled={disabled || cycle.workerActive || cycle.inFlight || cooling || (durable && (!durable.server.enabled || !Number.isInteger(Number(budget)) || Number(budget)<2 || Number(budget)>DISCOVERY_CYCLE_SEC_BUDGET))} onClick={() => durable ? durable.control('start', { runId: crypto.randomUUID(), expectedRunId: durable.server.run?.runId ?? null, confirmed: true, maxSecRequests: durable.server.weeklyRecurring ? DISCOVERY_CYCLE_SEC_BUDGET : Number(budget), frequencyHours: durable.server.weeklyRecurring ? WEEKLY_DISCOVERY_FREQUENCY_HOURS : frequency ? Number(frequency) : null }) : controller.start(progress())}>{durable?.server.weeklyRecurring ? 'Confirm weekly discovery' : cycle.status === 'IDLE' ? 'Run full discovery' : 'Start new discovery cycle'}</button> : null}
    {running || (durable?.server.run?.schedule?.enabled && cycle.status === 'COMPLETED') ? <button type="button" disabled={durable?.busy} onClick={controller.pause}>Pause discovery</button> : null}
    {paused ? <button type="button" disabled={cycle.workerActive || cycle.inFlight || cooling || (durable && (!durable.server.enabled || durable.busy))} onClick={controller.resume}>Resume discovery</button> : null}
    {running || paused ? <button type="button" disabled={durable?.busy} onClick={controller.cancel}>Cancel discovery</button> : null}
    <p role="status">{display(cycle.status)} · {summary.screened} of {DISCOVERY_CYCLE_TARGETS.length} securities screened · {summary.broadScreened} of 100 broad-market companies.</p>
    <progress value={summary.screened} max={DISCOVERY_CYCLE_TARGETS.length} aria-label="Discovery progress" />
    <p>{briefing.qualified} research-qualified · {briefing.valuationQualified} valuation-qualified · {briefing.needsEvidence} requiring further evidence · {briefing.expired} expired · {briefing.unavailable} unavailable.</p>
    <p>SEC request allowance reserved: {cycle.reservedSec}/{durable?.server.run?.maxSecRequests ?? DISCOVERY_CYCLE_SEC_BUDGET}. Reported acquisition ceiling: {cycle.reportedSecCeiling}. Quote requests: 0.</p>
    {cycle.notice ? <p>{cycle.notice}</p> : null}
    {cooling ? <p>Resume after <time>{new Date(cycle.retryAt).toISOString()}</time>.</p> : null}
    {briefing.leaders.length ? <details><summary>Highest-ranked research candidates within comparable groups</summary><ul>
      {briefing.leaders.map(({ candidate }) => <li key={candidate.symbol}>{candidate.symbol} · {candidate.score}/4 · industry {candidate.comparisonIndustry} · <LinkOrAnchor to={candidate.researchRoute}>Research</LinkOrAnchor></li>)}
    </ul><p>Ranking compares financial screening criteria within an industry and expenditure basis. A research ranking does not imply attractive valuation or purchase eligibility.</p></details> : null}
    {summary.changes.length ? <details open><summary>Material financial changes in newer reporting periods</summary><ul>{summary.changes.map(change => <li key={`${change.symbol}:${change.metric}:${change.current.end}`}>
      {change.symbol} · {change.metric} changed from {change.previous.value.toFixed(2)} to {change.current.value.toFixed(2)} {change.current.unit} · <a href={change.previous.sourceUrl}>Earlier filing</a> · <a href={change.current.sourceUrl}>Newer filing</a>
    </li>)}</ul></details> : <p>No material changes confirmed against retained comparable prior screening evidence.</p>}
    {summary.qualificationChanges.length ? <details open><summary>Research and valuation qualification changes</summary><ul>{summary.qualificationChanges.map(change => <li key={`${change.symbol}:${change.field}:${change.current.asOf}`}>
      {change.symbol} · {display(change.field)}: {display(change.previous.value)} → {display(change.current.value)} · <a href={change.previous.sourceUrl}>Earlier filing</a> · <a href={change.current.sourceUrl}>Newer filing</a>.
      {change.reasons.length ? <small> {change.reasons.join(' ')}</small> : null}
    </li>)}</ul><p>These are dated research classifications. Review the cited evidence before drawing investment conclusions.</p></details> : null}
    {durable ? <><p>Next eligible worker time: {durable.server.run?.dueAt ?? 'Not queued'}. Repeat: {durable.server.run?.schedule?.enabled ? durable.server.weeklyRecurring ? 'Monday at 6:00 AM Eastern' : `every ${durable.server.run.schedule.frequencyHours} hours` : 'disabled'}.</p>
      {durable.server.weeklyRecurring ? <p>Restricted runner {durable.server.runnerAuthorized ? 'authorized' : 'not authorized'}. Next expected scheduled start: {durable.server.run?.schedule?.enabled && durable.server.nextExpectedExecution ? <time>{durable.server.nextExpectedExecution}</time> : 'Unavailable'}. Owner approval expires {durable.server.authorizationExpiresAt ?? 'unavailable'}.</p> : null}
      {durable.server.secBudgetAdjustmentAvailable && durable.server.run?.runId ? <div>
        <p>Confirm a shared daily SEC research limit of {DISCOVERY_CYCLE_SEC_BUDGET} requests. Earlier requests and reservations count against this limit. Market quote allowances and provider pacing stay unchanged.</p>
        <button type="button" disabled={durable.busy} onClick={() => durable.control('authorize-sec-budget', {runId:durable.server.run.runId,confirmed:true,maxSecRequests:DISCOVERY_CYCLE_SEC_BUDGET})}>Authorize today's SEC research limit</button>
        {durable.server.secBudgetAdjustment ? <p role="status">{durable.server.secBudgetAdjustment.status === 'INCREASED' ? 'Daily SEC research limit increased.' : 'The approved daily SEC limit is already compatible.'}</p> : null}
      </div> : null}
      {durable.server.run?.schedule?.enabled ? <button type="button" disabled={durable.busy} onClick={() => durable.control('disable', { runId: durable.server.run.runId })}>{durable.server.weeklyRecurring ? 'Disable and withdraw weekly authorization' : 'Disable recurring discovery'}</button> : null}
      <DiscoveryChangeNotifications durable={durable} identityKey={identityKey} />
      {durable.error ? <p role="alert">{durable.error}</p> : null}</> : <p>Discovery runs while the authenticated Atlas session is open. Progress is retained across workspace navigation and can be resumed after an interruption when browser session storage is available. No unattended monitoring is enabled.</p>}
  </section>
}

function LinkOrAnchor({ to, children }) {
  const inRouter = useInRouterContext()
  return to ? inRouter ? <Link to={to}>{children}</Link> : <a href={to}>{children}</a> : null
}

export function LongTermOpportunityPanel({ state } = {}) {
  const marketSession = useMarketSession()
  const controller = marketSession?.discoveryCycle
  const durable = useDurableDiscovery(!state ? marketSession?.identityKey : null)
  const durableMode = durable.server?.mode === 'DURABLE'
  const durableRun = durable.server?.run
  const cycle = useSyncExternalStore(controller?.subscribe ?? emptyCycleSubscribe, controller?.getSnapshot ?? emptyCycleSnapshot, emptyCycleSnapshot)
  const cycleActive = cycle.status === 'RUNNING' || cycle.status === 'PAUSED' || cycle.workerActive || cycle.inFlight
  const [restored] = useState(() => marketSession?.readResearchScreenProgress?.() ?? { universe: 'registered', results: {}, retryAt: null })
  const resultsRef = useRef(restored.results)
  const [briefingResults, setBriefingResults] = useState(restored.results)
  const [liveState, setLiveState] = useState({ isLoading: false, discovery: null, error: null })
  const [screen, setScreen] = useState({ loading: false, result: restored.results[restored.universe] ?? null, error: null, retryAt: restored.retryAt, changes: restored.changes ?? [], receivedAt: Date.now() })
  const [screenUniverse, setScreenUniverse] = useState(restored.universe)
  const [symbols, setSymbols] = useState(DEFAULT_LONG_TERM_RESEARCH_SYMBOLS)
  const researchInFlight = useRef(false)
  const [quoteReview, setQuoteReview] = useState(null)
  const activeQuoteReview = quoteReview?.identityKey === marketSession?.identityKey ? quoteReview : null
  const resolved = state ?? liveState
  const { retryAt } = screen
  useEffect(() => {
    if (!durableMode) return
    controller?.cancel()
    if (durableRun?.cycle?.results) {
      resultsRef.current = durableRun.cycle.results
      setScreen(previous => ({ ...previous, result: resultsRef.current[screenUniverse] ?? null, retryAt: null, receivedAt: Date.now() }))
    }
  }, [durableMode, durableRun, controller, screenUniverse])
  useEffect(() => {
    if (durableMode || cycle.status === 'IDLE' || !cycle.updatedAt) return
    resultsRef.current = { ...resultsRef.current, ...cycle.results }
    setScreen(previous => ({ ...previous, result: resultsRef.current[screenUniverse] ?? null, retryAt: cycle.retryAt }))
  }, [cycle, screenUniverse, durableMode])
  useEffect(() => {
    resultsRef.current = { ...resultsRef.current, [screenUniverse]: screen.result }
    setBriefingResults(resultsRef.current)
    marketSession?.writeResearchScreenProgress?.({ universe: screenUniverse, results: resultsRef.current, retryAt, changes: screen.changes })
  }, [marketSession, screen.result, screen.changes, screenUniverse, retryAt])
  useEffect(() => {
    if (retryAt == null) return
    let timer
    function checkCooldown() {
      const remaining = retryAt - Date.now()
      if (remaining > 0) {
        timer = setTimeout(checkCooldown, Math.min(remaining, 2_147_483_647))
      } else {
        setScreen((previous) => previous.retryAt === retryAt ? { ...previous, retryAt: null } : previous)
      }
    }
    timer = setTimeout(checkCooldown, Math.min(Math.max(0, retryAt - Date.now()), 2_147_483_647))
    return () => clearTimeout(timer)
  }, [retryAt])
  function changeSymbol(symbol, selected) {
    setSymbols((current) => selected ? [...current, symbol] : current.filter((entry) => entry !== symbol))
    setLiveState({ isLoading: false, discovery: null, error: null })
  }
  async function evaluatePrices() {
    if (researchInFlight.current || !durableRun?.cycle?.results || !briefing.eligibleCount) return
    researchInFlight.current = true
    const identityKey = marketSession?.identityKey
    setQuoteReview(previous => ({ ...(previous?.identityKey === identityKey ? previous : null), identityKey, loading: true, error: null }))
    try {
      const evaluation = await workspaceApiClient.evaluateOpportunityQuotes()
      setQuoteReview(previous => ({ ...evaluation, identityKey, receivedAt: Date.now(), quotes: Array.from(new Map([
        ...(previous?.identityKey === identityKey ? previous.quotes ?? [] : []).map(quote => [quote.symbol, quote]),
        ...evaluation.quotes.map(quote => [quote.symbol, quote]),
      ]).values()) }))
    } catch (error) {
      setQuoteReview(previous => ({ ...previous, identityKey, loading: false, error: error.message }))
    } finally { researchInFlight.current = false }
  }
  async function discover() {
    if (cycleActive || researchInFlight.current || resolved.isLoading || screen.loading || retryAt != null || !symbols.length || symbols.length > MAX_LONG_TERM_RESEARCH_SYMBOLS) return
    researchInFlight.current = true
    setLiveState({ isLoading: true, discovery: null, error: null })
    try {
      const discovery = await workspaceApiClient.getLongTermOpportunityDiscovery(symbols)
      setLiveState({ isLoading: false, discovery, error: null, receivedAt: Date.now() })
    } catch (error) {
      setLiveState({ isLoading: false, discovery: null, error: error instanceof Error ? error.message : 'Long-term opportunity research is unavailable' })
    } finally {
      researchInFlight.current = false
    }
  }
  async function researchScreen(offset) {
    if (durableMode || cycleActive || researchInFlight.current || screen.loading || resolved.isLoading || retryAt != null) return
    if (offset == null) {
      setScreen((previous) => ({ ...previous, notice: previous.result?.status === 'REFRESH_REQUIRED'
        ? 'The dated universe needs a refresh before more screening.' : 'All screened candidates retain reusable evidence. Refresh after their evidence expires.' }))
      return
    }
    researchInFlight.current = true
    setScreen((previous) => ({ ...previous, loading: true, error: null, notice: null }))
    try {
      const singleCandidate = screenUniverse === 'top100' && broadScreenPageSize(screen.result, offset, Date.now()) === 1
      const result = screenUniverse === 'top100' ? (singleCandidate ? await workspaceApiClient.screenInvestmentResearch(offset, screenUniverse, 1)
        : await workspaceApiClient.screenInvestmentResearch(offset, screenUniverse)) : await workspaceApiClient.screenInvestmentResearch(offset)
      if (result.offset !== offset) throw new Error('Screening returned a different page. Try again.')
      if (screenUniverse === 'top100' && result.universe !== 'top100') throw new Error('Screening returned a different universe. Try again.')
      const receivedAt = Date.now()
      const nextRetryAt = result.status === 'PROVIDER_PAUSED' && Number.isSafeInteger(result.retryAfterSeconds) && result.retryAfterSeconds > 0
        ? receivedAt + result.retryAfterSeconds * 1_000 : null
      setScreen((previous) => {
        const sameSnapshot = screenUniverse === 'top100' && previous.result?.snapshot?.asOf === result.snapshot?.asOf
        const earlier = sameSnapshot || (screenUniverse !== 'top100' && offset !== 0) ? previous.result?.candidates ?? [] : []
        const bySymbol = new Map([...earlier, ...result.candidates].map((candidate) => [candidate.symbol, candidate]))
        const prior = new Map((previous.result?.candidates ?? []).map(candidate => [candidate.symbol, candidate]))
        const newChanges = result.candidates.flatMap(candidate => compareFinancialChanges(prior.get(candidate.symbol), candidate, receivedAt))
        const changeKey = change => change.symbol + ':' + change.metric + ':' + change.current.end
        const changes = [...new Map([...previous.changes, ...newChanges].map(change => [changeKey(change), change])).values()]
        return { loading: false, error: null, retryAt: nextRetryAt, result: { ...result, candidates: [...bySymbol.values()] }, changes, receivedAt }
      })
    } catch (error) {
      setScreen((previous) => ({ ...previous, loading: false, error: error instanceof Error ? error.message : 'Investment research screening is unavailable' }))
    } finally {
      researchInFlight.current = false
    }
  }
  const discovery = resolved.discovery
  const now = Math.max(useOpportunityClock(discovery), resolved.receivedAt ?? 0)
  const currentResults = durableMode ? withFinancialRevalidation(durableRun?.cycle?.results, durable.server.financialRevalidation) : briefingResults
  const briefing = useInvestmentOpportunityBriefing({
    results: currentResults,
    changes: durableMode ? durableRun?.cycle?.changes ?? [] : [...screen.changes, ...cycle.changes],
    discovery, evaluatedQuotes: activeQuoteReview?.quotes,
    receivedAt: Math.max(screen.receivedAt, durableRun?.cycle?.updatedAt ?? cycle.updatedAt ?? 0, resolved.receivedAt ?? 0, activeQuoteReview?.receivedAt ?? 0),
  })
  const quoteAccounting = activeQuoteReview?.accounting
  return <WorkspacePanel id="long-term-opportunity-research" title="Long-term Opportunity Research" subtitle="Owner-triggered · server-owned evidence · read-only">
    {!state && durableMode ? <>
      <button type="button" onClick={evaluatePrices} disabled={!briefing.eligibleCount || activeQuoteReview?.loading || resolved.isLoading || screen.loading}>
        {activeQuoteReview?.loading ? 'Evaluating current prices…' : 'Evaluate long-term opportunities'}
      </button>
      <p>{briefing.eligibleCount} eligible for current price comparison. {briefing.eligibleCount ? 'Evaluates up to five companies using at most five quote credits.' : 'Review retained Research. Current financial verification and a supported valuation are required before evaluating prices.'}</p>
      {activeQuoteReview?.error ? <p role="alert">{activeQuoteReview.error}</p> : null}
      {activeQuoteReview?.evaluated ? <p role="status">{activeQuoteReview.evaluated.length === 0 ? 'No current qualified valuation evidence is available.'
        : `${activeQuoteReview.evaluated.join(', ')} selected for evaluation.`}
        {quoteAccounting ? ` ${quoteAccounting.plannedSymbols.length} symbols planned · ${quoteAccounting.reservedCredits} credits reserved · ${quoteAccounting.submittedRequests} provider requests submitted · actual credits ${quoteAccounting.confirmedCredits ?? 'unconfirmed'}.` : null}
        {activeQuoteReview.issue === 'PROVIDER_PAUSED' ? ' The quote provider is rate-limiting requests.' : null}
        {activeQuoteReview.issue === 'SHARED_BUDGET_UNAVAILABLE' ? ' Shared quote capacity is unavailable or an evaluation is already in progress.' : null}
        {activeQuoteReview.issue === 'QUOTES_UNAVAILABLE' ? ' The quote provider could not supply current prices.' : null}</p> : null}
    </> : null}
    {!state && durableMode && durable.server.weeklyRecurring ? <FinancialEvidenceRefresh durable={durable} results={currentResults} /> : null}
    <InvestmentOpportunityBriefingView briefing={briefing} discovery={discovery} ResearchLink={LinkOrAnchor} />
    {!state ? <details open><summary>Screen companies and ETFs</summary>
      <p>Review filings and fund disclosures without entering account details.</p>
      <label>Research universe <select value={screenUniverse} disabled={screen.loading || resolved.isLoading || retryAt != null} onChange={(event) => {
        const universe = event.target.value
        resultsRef.current = { ...resultsRef.current, [screenUniverse]: screen.result }
        setScreenUniverse(universe)
        setScreen((previous) => ({ ...previous, result: resultsRef.current[universe] ?? null, error: null, notice: null }))
      }}><option value="registered">Registered companies and ETFs</option><option value="top100">Top 100 US-listed snapshot</option></select></label>
      {!durableMode ? <button type="button" disabled={cycleActive || screen.loading || resolved.isLoading || retryAt != null} onClick={() => researchScreen(screenUniverse === 'top100'
        ? nextBroadScreenOffset(screen.result, Date.now()) : screen.result?.nextOffset ?? 0)}>
        {screen.loading ? 'Screening research…' : retryAt != null ? 'Waiting for SEC…'
          : screen.result?.pausedSymbol ? `Resume screening at ${screen.result.pausedSymbol}`
            : screenUniverse === 'top100' && screen.result?.candidates.length === screen.result?.universeSize && screen.result ? 'Refresh expired or unavailable evidence'
              : screen.result?.nextOffset != null ? 'Screen next securities' : screen.result ? 'Start research screening again' : 'Screen research candidates'}
      </button> : null}
      {screen.error ? <p role="alert">{screen.error}</p> : null}
      {screen.notice ? <p role="status">{screen.notice}</p> : null}
      {screen.result ? <InvestmentResearchScreen result={screen.result} /> : null}
    </details> : null}
    {!state && controller ? durableMode ? <DiscoveryCyclePanel briefing={briefing} durable={durable} identityKey={marketSession?.identityKey} cycle={durableRun ? { ...durableRun.cycle, status: durableRun.status.toUpperCase(), workerActive: false, inFlight: false } : EMPTY_CYCLE}
      controller={{ pause: () => durable.control('pause', { runId: durableRun.runId }), resume: () => durable.control('resume', { runId: durableRun.runId }), cancel: () => durable.control('cancel', { runId: durableRun.runId }) }} disabled={durable.busy} />
      : <DiscoveryCyclePanel briefing={briefing} controller={controller} cycle={cycle} progress={() => marketSession.readResearchScreenProgress()} disabled={screen.loading || resolved.isLoading || retryAt != null} /> : null}
    <p>Portfolio evaluation uses current market evidence and requires a current account snapshot for personalized proposals. <a href="/portfolio#contribution-planner">Explore hypothetical contributions</a>.</p>
    {!state ? <details><summary>Choose research symbols ({symbols.length} of {MAX_LONG_TERM_RESEARCH_SYMBOLS})</summary>
      <fieldset disabled={resolved.isLoading}><legend>Choose up to {MAX_LONG_TERM_RESEARCH_SYMBOLS} verified symbols</legend><ul>
        {DISCOVERY_SYMBOLS.map(({ symbol, issuer }) => <li key={symbol}><label>
          <input type="checkbox" value={symbol} checked={symbols.includes(symbol)}
            disabled={!symbols.includes(symbol) && symbols.length >= MAX_LONG_TERM_RESEARCH_SYMBOLS}
            onChange={(event) => changeSymbol(symbol, event.target.checked)} /> {symbol} · {issuer}
        </label></li>)}
      </ul></fieldset>
    </details> : null}
    <button type="button" onClick={state ? state.discover : discover} disabled={cycleActive || resolved.isLoading || activeQuoteReview?.loading || screen.loading || retryAt != null || !symbols.length}>{resolved.isLoading ? 'Evaluating long-term evidence…' : durableMode ? 'Evaluate portfolio and contribution proposals' : 'Evaluate long-term opportunities'}</button>
    {resolved.error ? <p role="alert">UNAVAILABLE — {resolved.error}</p> : null}
    {discovery ? <>
      {!discovery.capitalAlternatives && discovery.qualified.length + Number(discovery.fundAllocationOpportunity?.sizing?.status === 'OWNER_REPORTED_CONTEXT') > 1
        ? <p>Each proposal uses the same reported cash independently. Re-evaluate after any change to holdings or cash.</p> : null}
      <LongTermPortfolioOverview portfolio={discovery.portfolioOverview} now={now} />
      <WeeklyContributionReview review={discovery.weeklyContribution} now={now} />
      {!discovery.weeklyContribution ? <LongTermCapitalAlternatives comparison={discovery.capitalAlternatives} now={now} /> : null}
      <FundAllocationOpportunity decision={discovery.fundAllocationOpportunity} now={now} cashUsd={discovery.portfolioOverview?.cashUsd} />
      <LongTermHoldingReviews reviews={discovery.holdingReviews} now={now} />
      <p role="status"><strong>{discovery.qualified.length} qualified · {discovery.watch.length} watch · {discovery.blocked.length} blocked
        {discovery.holdingReviews?.length ? ` · ${discovery.holdingReviews.length} holding reviews` : ''}</strong> at evaluation, from {discovery.evaluatedCount} company candidates.</p>
      <div className="analytics-columns">
        <LongTermCandidateList title="Qualified at evaluation" candidates={discovery.qualified} now={now} cashUsd={discovery.portfolioOverview?.cashUsd} />
        <LongTermCandidateList title="Watch" candidates={discovery.watch} now={now} />
        <LongTermCandidateList title="Blocked evidence" candidates={discovery.blocked} now={now} blocked />
      </div>
      <LongTermCompanyComparison comparison={discovery.companyComparison} now={now} />
    </> : <p>Long-term discovery has not been run from this Dashboard session.</p>}
    <p>Review proposals in Research before deciding whether to act manually in Fidelity. Atlas keeps live broker execution disabled.</p>
  </WorkspacePanel>
}

export function DailyBriefingPanel({ state } = {}) {
  const liveState = useDailyBriefing({ enabled: !state })
  const resolved = state ?? liveState
  const briefing = resolved.briefing
  if (resolved.isLoading && !briefing) return <WorkspacePanel id="daily-briefing" title="Atlas Daily Briefing" subtitle="Command Center intelligence"><p role="status">Loading daily briefing…</p></WorkspacePanel>
  if (resolved.error && !briefing) return <WorkspacePanel id="daily-briefing" title="Atlas Daily Briefing" subtitle="Command Center intelligence"><p role="alert">Daily briefing is unavailable.</p></WorkspacePanel>
  if (!briefing) return <WorkspacePanel id="daily-briefing" title="Atlas Daily Briefing" subtitle="Command Center intelligence">
    <button type="button" onClick={resolved.refresh}>Load SPY Daily Briefing</button>
    <p>Loads a market quote and daily history on request.</p>
  </WorkspacePanel>
  return <WorkspacePanel id="daily-briefing" title="Atlas Daily Briefing" subtitle={`${display(briefing.status)} · ${briefing.asOf ? new Date(briefing.asOf).toLocaleString() : 'As-of time unavailable'}`}>
    <MarketDataStatus provenance={briefing.market?.marketData} />
    <div className="metric-grid">
      <MetricCard label="Briefing Status" value={display(briefing.status)} />
      <MetricCard label="Trend Regime" value={display(briefing.market?.trendRegime)} />
      <MetricCard label="Risk Regime" value={display(briefing.market?.riskRegime)} />
      <MetricCard label="Regime Confidence" value={`${briefing.market?.confidence ?? 0}%`} />
      <MetricCard label="Freshness" value={display(briefing.market?.freshness)} />
      <MetricCard label="Enabled Strategies" value={briefing.strategies?.enabled ?? 0} />
      <MetricCard label="Conditional Strategies" value={briefing.strategies?.conditional ?? 0} />
      <MetricCard label="Open Risk" value={briefing.portfolioRisk?.openRisk == null ? 'Unavailable' : `$${briefing.portfolioRisk.openRisk.toLocaleString()}`} />
      <MetricCard label="Max Drawdown" value={briefing.portfolioRisk?.drawdown == null ? 'Unavailable' : `${briefing.portfolioRisk.drawdown}%`} />
      <MetricCard label="Critical Alerts" value={briefing.operations?.criticalAlerts ?? 0} />
    </div>
    <div className="analytics-columns">
      <section><h3>Priority review</h3><ol>{briefing.priorities?.map((item) => <li key={item.id}><strong>{display(item.level)}: {item.title}</strong><p>{item.reason}</p></li>)}</ol></section>
      <section><h3>Opportunity review</h3>{briefing.opportunities?.length ? <ul>{briefing.opportunities.map((item) => <li key={item.opportunityId ?? `${item.symbol}-${item.strategyId}`}><strong>{item.symbol}: {item.score ?? 'Not scored'} · {display(item.band)}</strong><p>{item.strategyId} · {item.confidence}% confidence · {display(item.freshness)} · {display(item.reviewState)}</p><p>Paper Evaluation: {display(item.paperEvaluation?.status ?? 'NOT EVALUATED')} · Human review required</p><p>{item.reasons?.[0] ?? 'No deterministic reason available.'}{item.blockers?.length ? ` · ${item.blockers.length} blocker(s)` : ''}</p></li>)}</ul> : <p>No bounded reviewed opportunities are available.</p>}</section>
    </div>
    {briefing.warnings?.length ? <details><summary>Coverage and warnings</summary>{briefing.warnings.map((warning) => <p key={warning}>{warning}</p>)}</details> : null}
    <p>Advisory only. Paper trading remains mandatory; the briefing cannot change scanner order, strategy lifecycle, portfolios, or risk controls.</p>
  </WorkspacePanel>
}

export function GovernedObservationPanel({ state } = {}) {
  const [liveState, setLiveState] = useState({ isLoading: false, result: null, error: null })
  const resolved = state ?? liveState

  async function run() {
    setLiveState({ isLoading: true, result: null, error: null })
    try {
      const result = await workspaceApiClient.runForwardObservation()
      setLiveState({ isLoading: false, result, error: null })
    } catch (error) {
      setLiveState({ isLoading: false, result: null, error: error instanceof Error ? error.message : 'Unable to run governed forward observation' })
    }
  }

  return <WorkspacePanel id="governed-observation" title="Governed Forward Observation" subtitle="Server-authoritative paper evidence only">
    <button type="button" onClick={state ? state.run : run} disabled={resolved.isLoading}>{resolved.isLoading ? 'Running observation…' : 'Run governed observation'}</button>
    {resolved.error ? <p role="alert">{resolved.error}</p> : null}
    {resolved.result ? <>
      <p role="status"><strong>{display(resolved.result.result)}</strong></p>
      <ul>{resolved.result.experiments?.map((experiment) => <li key={experiment.experimentId}><strong>{experiment.experimentId}: {display(experiment.statusBefore)} → {display(experiment.statusAfter)}</strong><p>{experiment.validSessions}/{experiment.requiredSessions} sessions · {experiment.completedOutcomes}/{experiment.requiredOutcomes} outcomes · {display(experiment.reason)}</p></li>)}</ul>
    </> : <p>No observation has been run from this Dashboard session.</p>}
    <p>PAPER ONLY · Live execution disabled · Client-supplied scientific state is prohibited.</p>
  </WorkspacePanel>
}

export function GovernedDiscoveryPanel({ state } = {}) {
  const [liveState, setLiveState] = useState({ isLoading: false, matches: null, error: null })
  const resolved = state ?? liveState

  async function discover() {
    setLiveState({ isLoading: true, matches: null, error: null })
    try {
      const response = await workspaceApiClient.evaluateScanners()
      setLiveState({ isLoading: false, matches: response.matches ?? [], error: null })
    } catch (error) {
      setLiveState({ isLoading: false, matches: null, error: error instanceof Error ? error.message : 'Unable to discover governed opportunities' })
    }
  }

  return <WorkspacePanel id="governed-discovery" title="Governed Opportunity Discovery" subtitle="Bounded scanner evidence for human review">
    <button type="button" onClick={state ? state.discover : discover} disabled={resolved.isLoading}>{resolved.isLoading ? 'Discovering opportunities…' : 'Discover opportunities'}</button>
    {resolved.error ? <p role="alert">{resolved.error}</p> : null}
    {Array.isArray(resolved.matches) ? (resolved.matches.length ? <>
      <p role="status">{resolved.matches.length} bounded candidate{resolved.matches.length === 1 ? '' : 's'} found. Trade Quality and paper evaluation remain human-gated.</p>
      <ul>{resolved.matches.map((match) => <li key={`${match.scannerId}-${match.symbol}`}><strong>{match.symbol}</strong> · {match.scannerName} · {display(match.marketData?.dataStatus ?? 'UNKNOWN')} · {match.marketData?.provider ?? 'unknown'}</li>)}</ul>
      <a href="/scanner">Open Scanner to review candidates</a>
    </> : <p role="status">No bounded scanner candidates found under the existing criteria.</p>) : <p>Discovery has not been run from this Dashboard session.</p>}
    <p>Advisory only. No orders, strategy changes, or automatic paper execution occur.</p>
  </WorkspacePanel>
}

export function DashboardSections({ summary }) {
  const dailyBriefingState = useDailyBriefing({ autoLoad: false })
  const marketOverview = dailyBriefingState.marketOverview
  return (
    <>
      <LongTermOpportunityPanel />
      <DailyBriefingPanel state={dailyBriefingState} />
      <GovernedDiscoveryPanel />
      <GovernedObservationPanel />
      <WorkspacePanel id="dashboard-summary" title="Dashboard Summary" subtitle="Executive overview">
        <div className="metric-grid">
          <MetricCard label="Account Value" value={summary.accountValue} />
          <MetricCard label="Risk Score" value={summary.riskScore} />
          <MetricCard label="Market Overview" value={summary.marketStatus} />
          <MetricCard label="System Health" value={summary.systemStatus} />
        </div>
      </WorkspacePanel>
      <WorkspacePanel id="portfolio-summary" title="Paper Portfolio Summary" subtitle="Paper account snapshot">
        <PortfolioSummaryPanel />
      </WorkspacePanel>
      <WorkspacePanel id="market-overview" title="Market Overview" subtitle="Selected market context">
        <MarketOverviewPanel
          symbol="SPY"
          quote={marketOverview?.quote}
          regime={marketOverview?.regime}
          loading={dailyBriefingState.isLoading}
          error={dailyBriefingState.error}
          onRefresh={dailyBriefingState.refresh}
          enabled={false}
        />
      </WorkspacePanel>
      <WorkspacePanel id="top-watchlist" title="Top Watchlist" subtitle="Tracked instruments">
        <WatchlistPanel autoLoad={false} />
      </WorkspacePanel>
      <WorkspacePanel id="open-alerts" title="Open Alerts" subtitle="Paper alert review">
        <AlertsPanel activeSymbol="SPY" />
      </WorkspacePanel>
      <WorkspacePanel id="system-health" title="System Health" subtitle="Runtime diagnostics">
        <DiagnosticsPanel />
      </WorkspacePanel>
    </>
  )
}
