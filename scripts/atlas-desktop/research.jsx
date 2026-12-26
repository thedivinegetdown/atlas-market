import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/index.css'
import '../../src/App.css'
import { IdentityAuthBoundary, IdentityAuthProvider } from '../../src/auth/IdentityAuth.jsx'
import { useIdentityAuth } from '../../src/auth/identityAuthContext.js'
import { InvestmentResearchAnalysis } from '../../src/workspaces/Research/SymbolResearchWorkspace.jsx'
import { ComparativeInvestmentResearch, ComparativeResearchAdvisory } from '../../src/components/ComparativeInvestmentResearch.jsx'

const companies = ['AAPL', 'AMAT', 'TXN', 'GOOGL']

export function Research() {
  const { logout } = useIdentityAuth()
  const [symbol, setSymbol] = useState('AAPL')
  const [comparison, setComparison] = useState(null)
  const [error, setError] = useState(false)

  async function loadComparison() {
    try {
      const response = await fetch('/desktop-research')
      if (!response.ok) throw Error('Desktop research unavailable')
      setComparison(await response.json())
    } catch { setError(true) }
  }

  return <main className="investment-briefing" style={{padding:'16px',maxWidth:1200,margin:'auto'}}>
    <h1>Atlas Market Research</h1>
    <p>Desktop research uses retained filings. Current prices and personalized recommendations are unavailable in this session.</p>
    <button type="button" onClick={logout}>Sign out</button>
    <section className="investment-briefing-card">
      <h2>Company research</h2>
      <label>Company <select value={symbol} onChange={event=>setSymbol(event.target.value)}>
        {companies.map(company=><option key={company}>{company}</option>)}
      </select></label>
      <InvestmentResearchAnalysis key={symbol} symbol={symbol} dossierOnly/>
    </section>
    <section className="investment-briefing-card">
      <h2>Compare companies</h2>
      {!comparison && <button type="button" onClick={loadComparison}>Open retained comparison</button>}
      {error && <p role="status">Retained comparison is unavailable.</p>}
      {comparison && <ComparativeInvestmentResearch comparison={comparison} initialSymbol="AMAT" dossierOnly
        ResearchLink={({to,children})=><a href={to} onClick={event=>{
          const company=to.split('/').at(-1)?.split('?')[0]
          if(companies.includes(company)){event.preventDefault();setSymbol(company);window.scrollTo(0,0)}
        }}>{children}</a>}/>}
      <section aria-label="Apple and Alphabet comparison">
        <h3>Apple and Alphabet</h3>
        <p>Compare the retained fiscal periods and valuation evidence without assigning a relative ranking.</p>
        <ComparativeResearchAdvisory symbols={['AAPL','GOOGL']} dossierOnly/>
      </section>
    </section>
  </main>
}

createRoot(document.getElementById('root')).render(<IdentityAuthProvider><IdentityAuthBoundary><Research/></IdentityAuthBoundary></IdentityAuthProvider>)
