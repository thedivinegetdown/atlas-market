import { useEffect, useState } from 'react'
import { WorkspacePage, WorkspacePanel } from '../../components/workspace/WorkspacePage.jsx'
import { ResearchSections } from './researchSections.jsx'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import SymbolResearchWorkspace from './SymbolResearchWorkspace.jsx'
import { useMarketSession } from '../../state/marketSessionState.js'
import { InvestmentScreenEvidence } from '../../components/InvestmentScreenEvidence.jsx'

function ScreeningResearchDetails({ symbol, result }) {
  const candidate = result?.candidates.find((item) => item.symbol === symbol && item.researchRoute === `/research/${symbol}?view=financial-screen`)
  const [now, setNow] = useState(Date.now)
  const deadline = Date.parse(candidate?.expiresAt)
  useEffect(() => {
    if (!(deadline > Date.now())) return undefined
    const timer = setTimeout(() => setNow(Date.now()), deadline - Date.now() + 1)
    return () => clearTimeout(timer)
  }, [deadline])
  const current = candidate && result.snapshot?.status === 'DATED' && deadline > now
  return <WorkspacePage title={candidate ? `${symbol} · ${candidate.issuer}` : symbol} description="Financial screening research · read-only">
    <Link to="/dashboard">Return to opportunity discovery</Link>
    <WorkspacePanel title="Screening evidence" subtitle="SEC EDGAR · research only">
      {candidate ? <>
        <p>{current ? candidate.stage.replaceAll('_', ' ') : 'Evidence expired'} · {candidate.suitability.label}</p>
        {current && Number.isFinite(candidate.score) ? <p>{candidate.score}/4 initial financial criteria met in SEC industry group {candidate.comparisonIndustry}.</p> : null}
        <p>Cash expenditure basis: {candidate.cashExpenditureBasis === 'PRODUCTIVE_ASSET_CASH_PURCHASES' ? 'productive assets, including software and intangible assets' : 'property, plant and equipment'}.</p>
        {candidate.retrievedAt ? <p>SEC evidence retrieved <time dateTime={candidate.retrievedAt}>{candidate.retrievedAt}</time>.</p> : null}
        <InvestmentScreenEvidence candidate={candidate} />
        {candidate.reasons.map((reason) => <p key={reason}>{reason}</p>)}
        <a href={candidate.sourceUrl}>Open annual SEC filing</a>
      </> : <p role="status">Financial screening evidence is unavailable in this signed-in session. Screen the issuer from the Dashboard to view its financial research.</p>}
      <p>Valuation and actionable recommendations require the existing qualified company decision workflow.</p>
    </WorkspacePanel>
  </WorkspacePage>
}

export default function ResearchWorkspace() {
  const { symbol: routeSymbol } = useParams()
  const [query] = useSearchParams()
  const marketSession = useMarketSession()
  const symbol = String(routeSymbol ?? '').trim().toUpperCase()
  if (symbol && query.get('view') === 'financial-screen') return <ScreeningResearchDetails key={symbol} symbol={symbol} result={marketSession?.readResearchScreenProgress?.()?.results.top100} />
  if (symbol) return <SymbolResearchWorkspace symbol={symbol} initialQuote={marketSession?.readQuote(symbol) ?? null} />

  return (
    <WorkspacePage title="Research" description="Research intelligence, context, market intelligence, decisions, multi-timeframe research, and research AI.">
      <nav aria-label="Issuer and fund research"><a href="/research/VTI">VTI fund evidence</a>{' · '}<a href="/research/QQQ">QQQ fund evidence</a>{' · '}<a href="/research/SE">Sea annual filings</a></nav>
      <ResearchSections />
    </WorkspacePage>
  )
}

