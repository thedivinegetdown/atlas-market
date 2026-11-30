import { WorkspacePage } from '../../components/workspace/WorkspacePage.jsx'
import { ResearchSections } from './researchSections.jsx'
import { useParams } from 'react-router-dom'
import SymbolResearchWorkspace from './SymbolResearchWorkspace.jsx'
import { useMarketSession } from '../../state/marketSessionState.js'

export default function ResearchWorkspace() {
  const { symbol: routeSymbol } = useParams()
  const marketSession = useMarketSession()
  const symbol = String(routeSymbol ?? '').trim().toUpperCase()
  if (symbol) return <SymbolResearchWorkspace symbol={symbol} initialQuote={marketSession?.readQuote(symbol) ?? null} />

  return (
    <WorkspacePage title="Research" description="Research intelligence, context, market intelligence, decisions, multi-timeframe research, and research AI.">
      <nav aria-label="Issuer and fund research"><a href="/research/VTI">VTI fund evidence</a>{' · '}<a href="/research/QQQ">QQQ fund evidence</a>{' · '}<a href="/research/SE">Sea annual filings</a></nav>
      <ResearchSections />
    </WorkspacePage>
  )
}

