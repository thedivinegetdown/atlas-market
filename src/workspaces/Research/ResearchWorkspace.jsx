import { workspaceApiClient } from '../../api/workspaceApiClient.js'
import { useState } from 'react'
import { WorkspacePage, WorkspacePanel } from '../../components/workspace/WorkspacePage.jsx'
import { ResearchSections } from './researchSections.jsx'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import SymbolResearchWorkspace, { InvestmentResearchAnalysis, ResearchObservationPanel } from './SymbolResearchWorkspace.jsx'
import { useMarketSession } from '../../state/marketSessionState.js'
import { InvestmentScreenEvidence } from '../../components/InvestmentScreenEvidence.jsx'
import { useInvestmentEvidenceClock, useInvestmentOpportunityBriefing } from '../../hooks/useInvestmentOpportunityBriefing.js'
import { retainedValuationEvidence, selectScreenedResearch } from '../../../lib/discovery/investmentOpportunityBriefing.js'
import { useDurableDiscovery } from '../../hooks/useDurableDiscovery.js'
import { ComparativeInvestmentResearch } from '../../components/ComparativeInvestmentResearch.jsx'
import { getInvestmentAdvisoryIdentity } from '../../../lib/research/broadMarketUniverse.js'
import { getInvestmentResearchSuitability } from '../../../lib/research/investmentResearchSuitability.js'

function useRetainedScreening() {
  const marketSession = useMarketSession()
  const durable = useDurableDiscovery(marketSession?.identityKey)
  const progress = marketSession?.readResearchScreenProgress?.()
  const cycle = durable.server?.run?.cycle
  return durable.server?.mode === 'DURABLE' ? cycle : progress
}

function ScreeningResearchDetails({ symbol }) {
  const progress = useRetainedScreening()
  const now = useInvestmentEvidenceClock({ results: progress?.results, receivedAt: progress?.updatedAt })
  const item = selectScreenedResearch(progress?.results, now).find(({ candidate }) => candidate.symbol === symbol)
  const candidate = item?.candidate
  const freshnessStatus = item?.freshnessStatus ?? 'UNAVAILABLE'
  const current = freshnessStatus === 'CURRENT'
  const historicalValuation = item?.previouslyQualified ? retainedValuationEvidence(candidate, now) : null
  return <WorkspacePage title={candidate ? `${symbol} · ${candidate.issuer}` : symbol} description="Financial screening research · read-only">
    <Link to="/dashboard">Return to opportunity discovery</Link>
    {' · '}<Link to={`/research?compare=${symbol}`}>Compare research candidates</Link>
    <WorkspacePanel title="Screening evidence" subtitle="SEC EDGAR · research only">
      {candidate ? <>
        <p>{current ? candidate.stage.replaceAll('_', ' ') : freshnessStatus === 'PENDING_TIMESTAMP_ALIGNMENT' ? 'Awaiting timestamp alignment'
          : freshnessStatus === 'EXPIRED' ? 'Evidence expired' : 'Evidence unavailable'} · {candidate.suitability.label}</p>
        {current && Number.isFinite(candidate.score) ? <p>{candidate.score}/4 initial financial criteria met in SEC industry group {candidate.comparisonIndustry}.</p> : null}
        <p>Cash expenditure basis: {candidate.cashExpenditureBasis === 'PRODUCTIVE_ASSET_CASH_PURCHASES' ? 'productive assets, including software and intangible assets' : 'property, plant and equipment'}.</p>
        {candidate.retrievedAt ? <p>SEC evidence retrieved <time dateTime={candidate.retrievedAt}>{candidate.retrievedAt}</time>.</p> : null}
        {candidate.filingVerification ? <p>Filing {candidate.filingVerification.form} · filed {candidate.filingVerification.filed} · last verified in SEC submissions <time>{candidate.filingVerification.verifiedAt}</time>.</p>
          : !candidate.fund ? <p>Separate filing recency check time was not recorded for this result.</p> : null}
        <InvestmentScreenEvidence candidate={candidate} valuationCurrent={current} historicalValuation={historicalValuation} />
        {freshnessStatus === 'EXPIRED' ? <p>Current verification expired <time>{candidate.expiresAt}</time>. A new SEC verification is required to establish current filing recency, including any newer or amended filing.</p> : null}
        {candidate.reasons.map((reason) => <p key={reason}>{reason}</p>)}
        <a href={candidate.sourceUrl}>Open annual SEC filing</a>
      </> : <p role="status">No retained financial screening evidence is available for this issuer.</p>}
      <p>Research valuation scenarios are conditional estimates. Actionable recommendations require the existing qualified company decision workflow.</p>
      {getInvestmentAdvisoryIdentity(symbol) ? <InvestmentResearchAnalysis key={symbol} symbol={symbol}/> : null}
    </WorkspacePanel>
    <ResearchObservationPanel key={symbol} symbol={symbol} />
  </WorkspacePage>
}

function ResearchObservationIndex() {
  const [records, setRecords] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  async function load() {
    setLoading(true)
    setError(null)
    try { setRecords(await workspaceApiClient.getResearchObservationRecords()) }
    catch (failure) { setError(failure?.message ?? 'Research observations unavailable.') }
    finally { setLoading(false) }
  }
  return <WorkspacePanel title="Investment research observations" subtitle="Forward research history">
    <p>Review saved baselines independently of current holdings or discovery eligibility. These selected observations cannot establish market-wide investment effectiveness.</p>
    <button type="button" onClick={load} disabled={loading}>Load tracked research</button>
    {error ? <p role="alert">{error}</p> : null}
    {records?.length === 0 ? <p>No research baselines saved.</p> : null}
    {records?.length ? <ul>{records.map(record => <li key={record.id}>
      <Link to={`/research/${record.payload.symbol}?view=financial-screen`}>{record.payload.symbol}</Link>
      {' · Original observation '}{new Date(record.payload.reviewedAt).toLocaleString()}
    </li>)}</ul> : null}
  </WorkspacePanel>
}

function ComparativeResearchPanel({ initialSymbol }) {
  const progress = useRetainedScreening()
  const briefing = useInvestmentOpportunityBriefing({ results: progress?.results, changes: progress?.changes, receivedAt: progress?.updatedAt })
  return <WorkspacePanel title="Comparative investment research" subtitle="Research evidence · no account inputs">
    <ComparativeInvestmentResearch key={initialSymbol} comparison={briefing.comparison} ResearchLink={Link} initialSymbol={initialSymbol} />
  </WorkspacePanel>
}

export default function ResearchWorkspace() {
  const { symbol: routeSymbol } = useParams()
  const [query] = useSearchParams()
  const marketSession = useMarketSession()
  const symbol = String(routeSymbol ?? '').trim().toUpperCase()
  if (symbol && query.get('view') === 'financial-screen') return <ScreeningResearchDetails key={symbol} symbol={symbol} />
  if (symbol) {
    const technical = query.get('view') === 'technical' || !getInvestmentResearchSuitability(symbol).financialResearch
    return <SymbolResearchWorkspace key={`${symbol}:${technical}`} symbol={symbol} includeMarketResearch={technical}
      initialQuote={marketSession?.readQuote(symbol) ?? null} />
  }

  return (
    <WorkspacePage title="Research" description="Research intelligence, context, market intelligence, decisions, multi-timeframe research, and research AI.">
      <nav aria-label="Issuer and fund research"><a href="/research/VTI">VTI fund evidence</a>{' · '}<a href="/research/QQQ">QQQ fund evidence</a>{' · '}<a href="/research/SE">Sea annual filings</a></nav>
      <ComparativeResearchPanel initialSymbol={query.get('compare')} />
      <ResearchObservationIndex />
      <ResearchSections />
    </WorkspacePage>
  )
}
