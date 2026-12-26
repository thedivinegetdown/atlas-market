import { useState } from 'react'
import { researchSourceUrl } from '../../lib/discovery/investmentOpportunityBriefing.js'
import { InvestmentScreenEvidence } from './InvestmentScreenEvidence.jsx'
import { InvestmentResearchAdvisoryEvidence, InvestmentResearchFocus } from './InvestmentResearchAdvisoryEvidence.jsx'
import { getInvestmentAdvisoryIdentity } from '../../lib/research/broadMarketUniverse.js'
import { workspaceApiClient } from '../api/workspaceApiClient.js'
import { modeledMarginOfSafetyReference } from '../../lib/intelligence/longTermActionPolicyDefinition.js'

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const LABELS = { HIGH_QUALITY_COMPOUNDER: 'High-quality compounder candidate', POTENTIAL_UNDERVALUATION: 'Potential undervaluation',
  EMERGING_GROWTH_OPPORTUNITY: 'Emerging growth research opportunity', FINANCIAL_DETERIORATION: 'Financial deterioration',
  VALUATION_CONCERN: 'Valuation concern', INSUFFICIENT_EVIDENCE: 'Insufficient evidence', SPECIALIZED_ANALYSIS_REQUIRED: 'Specialized analysis required',
  RESEARCH_QUALIFIED: 'Research-qualified', PENDING_TIMESTAMP_ALIGNMENT: 'Awaiting timestamp alignment' }
const CRITERIA = { operatingProfit: 'Positive operating margin', positiveFreeCashFlow: 'Positive free cash flow margin', revenueGrowth: 'Positive annual revenue growth', leverage: 'Debt/equity 0–2' }
const FINANCIAL_LABELS = { revenue: 'Revenue', operatingIncome: 'Operating income', netIncome: 'Net income', dilutedEps: 'Diluted EPS',
  operatingCashFlow: 'Operating cash flow', freeCashFlow: 'Free cash flow', capitalExpenditure: 'Cash expenditure',
  weightedAverageDilutedShares: 'Weighted diluted shares', shareRepurchases: 'Share repurchases', stockBasedCompensation: 'Share-based compensation',
  newFinanceLeaseAssets: 'New finance-lease assets', financeLeasePrincipal: 'Finance-lease principal payments' }
const RATIOS = { operatingMargin: 'Operating margin', netMargin: 'Net margin', freeCashFlowMargin: 'Free cash flow margin',
  operatingCashConversion: 'Operating cash flow / net income', cashExpenditureIntensity: 'Cash expenditure / revenue', stockCompensationIntensity: 'Share-based compensation / revenue' }
const BALANCE = { cash: 'Cash and equivalents', debt: 'Defined borrowings', equity: 'Shareholders’ equity', assets: 'Assets', liabilities: 'Liabilities',
  financeLeaseLiability: 'Finance lease liability', operatingLeaseLiability: 'Operating lease liability' }

function FilingLink({ sourceUrl, children }) {
  const url = researchSourceUrl(sourceUrl)
  return url ? <a href={url}>{children ?? 'Filing'}</a> : null
}

function valueText(point) {
  if (!Number.isFinite(point?.value)) return 'Unavailable'
  if (point.unit === 'percent') return number.format(point.value) + '%'
  if (point.unit === 'ratio') return number.format(point.value) + '×'
  if (point.unit === 'USD/shares') return money.format(point.value) + '/share'
  if (point.unit === 'USD') return compact.format(point.value) + ' USD'
  if (point.unit === 'shares') return compact.format(point.value) + ' shares'
  return 'Unavailable'
}

function Fact({ label, point }) {
  return <div><dt>{label}</dt><dd>{valueText(point)}{point && researchSourceUrl(point.sourceUrl) ? <small>
    {point.start ? `${point.start} to ` : 'As of '}{point.end} · <FilingLink sourceUrl={point.sourceUrl} />{point.restated ? ' · Restated' : ''}{point.amended ? ' · Amended' : ''}
    {point.formula ? <> · {point.formula}</> : null}</small> : null}</dd></div>
}

function Growth({ name, growth }) {
  return <div><dt>{name}</dt><dd>{valueText(growth)}{growth ? <small>{growth.prior.end} → {growth.latest.end} · <FilingLink sourceUrl={growth.prior.sourceUrl}>Prior</FilingLink>{' · '}<FilingLink sourceUrl={growth.latest.sourceUrl}>Latest</FilingLink></small> : null}</dd></div>
}

function FinancialHistory({ financial }) {
  const latest = financial.fiscalYears[0]
  return <>
    <p>Annual period {latest.start} to {latest.end} · filed {latest.filed} · <FilingLink sourceUrl={latest.sourceUrl}>{latest.accessionNumber}</FilingLink></p>
    <dl className="investment-briefing-metrics">
      {Object.entries(FINANCIAL_LABELS).filter(([key]) => !['newFinanceLeaseAssets', 'financeLeasePrincipal'].includes(key) || latest.facts[key]).map(([key, label]) => <Fact key={key} label={label} point={latest.facts[key]} />)}
      <Growth name="Annual revenue growth" growth={latest.growth.revenue} />
      <Growth name="Annual net income growth" growth={latest.growth.netIncome} />
      <Growth name="Annual diluted EPS growth" growth={latest.growth.dilutedEps} />
      <Growth name="Diluted share-count change" growth={latest.growth.weightedAverageDilutedShares} />
      {Object.entries(RATIOS).map(([key, label]) => <Fact key={key} label={label} point={latest.ratios[key]} />)}
    </dl>
    <details><summary>Earlier reported financial years ({financial.fiscalYears.length - 1})</summary>
      {financial.fiscalYears.slice(1).map(year => <section key={year.end}>
        <h5>{year.start} to {year.end}</h5><p>Filed {year.filed} · <FilingLink sourceUrl={year.sourceUrl}>{year.accessionNumber}</FilingLink></p>
        <dl className="investment-briefing-metrics">
          {['revenue', 'netIncome', 'freeCashFlow', 'weightedAverageDilutedShares', 'stockBasedCompensation'].map(key => <Fact key={key} label={FINANCIAL_LABELS[key]} point={year.facts[key]} />)}
          {['operatingMargin', 'freeCashFlowMargin', 'operatingCashConversion', 'cashExpenditureIntensity'].map(key => <Fact key={key} label={RATIOS[key]} point={year.ratios[key]} />)}
        </dl>
      </section>)}
    </details>
    <details><summary>Capital structure and financial health</summary><dl className="investment-briefing-metrics">
      {Object.entries(BALANCE).map(([key, label]) => <Fact key={key} label={label} point={financial.balance[key]} />)}
    </dl><p>Borrowing components and lease disclosures remain separate. Other financing commitments require filing review.</p></details>
    <p>ROIC unavailable · {financial.roicReason}</p>
  </>
}

function ComparisonCard({ item, rank, ResearchLink }) {
  const { candidate, current, freshnessStatus, specialized, financial, valuation, margin, classifications, deterioration, disclosures, score, criteria } = item
  const reference = modeledMarginOfSafetyReference(valuation?.range)
  const route = candidate.researchRoute ?? (candidate.suitability?.financialResearch ? `/research/${candidate.symbol}` : `/research/${candidate.symbol}?view=financial-screen`)
  return <article className="investment-briefing-card">
    <h4>{candidate.symbol} · {candidate.issuer}</h4>
    <p>{classifications.map(key => LABELS[key]).join(' · ')}</p>
    {current && classifications.includes('INSUFFICIENT_EVIDENCE') ? <p>{candidate.reasons?.[0] ?? 'Complete aligned annual and balance-sheet comparison evidence is required.'}</p> : null}
    {current ? <p>Reported period {candidate.asOf ?? 'Unavailable'} · retrieved {candidate.retrievedAt ?? 'Unavailable'} · <FilingLink sourceUrl={candidate.sourceUrl}>Source evidence</FilingLink></p>
      : freshnessStatus === 'PENDING_TIMESTAMP_ALIGNMENT' ? <p>Source timestamps are awaiting alignment with the session clock. Evidence will be checked automatically.</p>
        : <p>Current evidence has expired or is unavailable. Refresh through the existing screening workflow.</p>}
    {rank ? <p><strong>Peer research priority {rank.priority}</strong> · {rank.score}/4 criteria · SEC SIC {candidate.comparisonSic} · {candidate.cashExpenditureBasis.replaceAll('_', ' ').toLowerCase()}. Equal scores share the same priority.</p>
      : score != null ? <p>{score}/4 initial criteria · comparable peer priority unavailable.</p> : <p>Comparable financial priority unavailable.</p>}
    {criteria && score != null ? <ul>{Object.entries(criteria).map(([key, passed]) => <li key={key}>{CRITERIA[key]} · {passed ? 'Met' : 'Not met'}</li>)}</ul> : null}
    {classifications.includes('HIGH_QUALITY_COMPOUNDER') ? <p>Three consecutive reported years of positive earnings, operating profit and free cash flow, with two positive revenue, earnings and EPS growth intervals and nonincreasing diluted share counts. Competitive durability needs separate review.</p> : null}
    {classifications.includes('EMERGING_GROWTH_OPPORTUNITY') ? <p>Reported revenue is growing while profitability or free cash flow misses an initial criterion. Funding and reinvestment require further research.</p> : null}
    {current && candidate.fund ? <p>{candidate.fund.index} · {number.format(candidate.fund.expensePercent)}% expense ratio · <FilingLink sourceUrl={candidate.fund.feeSourceUrl}>Fees</FilingLink> · <FilingLink sourceUrl={candidate.fund.holdingsSourceUrl}>Holdings</FilingLink></p>
      : current && financial && item.operatingEvidence ? <>{specialized ? <p>Descriptive operating evidence only. Specialized capital structure and reinvestment require separate analysis.</p> : null}<FinancialHistory financial={financial} /></> : current && !specialized ? <>
        <p>Expanded annual comparisons require the current financial evidence contract.</p><InvestmentScreenEvidence candidate={candidate} valuationCurrent={Boolean(valuation)} />
      </> : specialized ? <p>{candidate.suitability?.evidence ?? 'Use the applicable issuer-specific financial methodology.'} Industrial profitability and leverage priority is withheld.</p> : null}
    {valuation ? <><p><strong>Modeled bear/base/bull USD/share</strong> {money.format(valuation.range.low)} / {money.format(valuation.range.base)} / {money.format(valuation.range.high)} · <FilingLink sourceUrl={valuation.sourceUrl}>Financial inputs</FilingLink></p>
      {reference ? <p>Conditional {reference.marginPercent}% base-value margin reference {money.format(reference.value)} per share · research only.</p> : null}
      <p>{valuation.assumptionProfileVersion} · model assumptions are available in Research.</p>
      {margin ? <p>Base-model margin of safety {number.format(margin.value)}% · quote {money.format(margin.price.value)} from {margin.price.source} at {margin.price.asOf} · expires {margin.expiresAt}.</p>
        : <p>Price-relative conclusions withheld pending a qualifying current quote.</p>}</> : <><p>Qualified valuation range unavailable for this comparison.</p>
        {current && candidate.valuationIssues?.length ? <details><summary>Valuation qualification limitations</summary><ul>{candidate.valuationIssues.map(reason => <li key={reason}>{reason.replaceAll('_', ' ')}</li>)}</ul></details> : null}</>}
    {deterioration.length ? <><h5>Material financial deterioration</h5><ul>{deterioration.map(change => <li key={change.metric}>{change.metric}: {number.format(change.previous.value)} → {number.format(change.current.value)} {change.current.unit} · <FilingLink sourceUrl={change.previous.sourceUrl}>Earlier</FilingLink> · <FilingLink sourceUrl={change.current.sourceUrl}>Current</FilingLink></li>)}</ul></> : null}
    {item.growthDeceleration ? <p>Positive revenue growth slowed from {number.format(item.growthDeceleration.previous.value)}% to {number.format(item.growthDeceleration.current.value)}%. <FilingLink sourceUrl={item.growthDeceleration.previous.sourceUrl}>Earlier</FilingLink>{' · '}<FilingLink sourceUrl={item.growthDeceleration.current.sourceUrl}>Current</FilingLink></p> : null}
    <details><summary>Business quality, risks and counterarguments</summary>
      {disclosures.length ? <>{disclosures.map(section => <div key={section.key}><strong>{section.title} · issuer-reported disclosure</strong><blockquote>{section.excerpt}</blockquote><FilingLink sourceUrl={section.sourceUrl}>Source filing</FilingLink></div>)}
        <p>Review the disclosed competitive position, growth drivers and risks against the financial results. Cited excerpts require human interpretation.</p></> : <p>Competitive advantages and long-term growth opportunities remain unassessed until matching filing disclosures are available. Open company Research to acquire or review filing evidence through the existing workflow.</p>}
      {candidate.reasons?.length ? <ul>{[...new Set(candidate.reasons)].map(reason => <li key={reason}>{reason}</li>)}</ul> : null}
      <p>Reassess this priority if a filing is revised, annual profitability or cash flow deteriorates, financing obligations change, or valuation assumptions cease to qualify.</p>
    </details>
    <ResearchLink to={route}>Open {candidate.symbol} Research</ResearchLink>
  </article>
}

export function ComparativeResearchAdvisory({ symbols, dossierOnly = false }) {
  const [focus,setFocus] = useState(dossierOnly ? 'dossier' : '')
  const [state, setState] = useState({ loading: false, result: null, error: null })
  async function analyze() {
    setState({ loading: true, result: null, error: null })
    try { setState({ loading: false, result: await (focus ? workspaceApiClient.analyzeInvestmentResearch(symbols, focus) : workspaceApiClient.analyzeInvestmentResearch(symbols)), error: null }) }
    catch { setState({ loading: false, result: null, error: 'Comparative AI research unavailable.' }) }
  }
  return <details><summary>AI-assisted comparative research</summary>
    {dossierOnly ? null : <InvestmentResearchFocus value={focus} comparative disabled={state.loading} onChange={value=>{setFocus(value);setState({loading:false,result:null,error:null})}}/>}
    <p>Requires approved model access and a fresh server filing review for both issuers. Model selection prioritizes cited research questions without changing the deterministic ranking.</p>
    <button type="button" disabled={state.loading} onClick={analyze}>{state.loading ? 'Reviewing…' : 'Review selected pair with AI'}</button>
    {state.error ? <p role="alert">{state.error}</p> : null}
    {state.result?.status === 'AVAILABLE' ? <InvestmentResearchAdvisoryEvidence result={state.result}/> : state.result ? <>
      <p role="status">AI unavailable · {state.result.reason ?? 'Evidence insufficient'}</p>
      {state.result.missing?.length ? <p>Missing evidence: {state.result.missing.join(', ')}</p> : null}</> : null}
  </details>
}

export function ComparativeInvestmentResearch({ comparison, ResearchLink, initialSymbol, dossierOnly = false }) {
  const [left, setLeft] = useState(initialSymbol ?? '')
  const [right, setRight] = useState('')
  const items = comparison?.candidates ?? []
  const groups = comparison?.rankedGroups ?? []
  const defaultPair = groups[0]?.peers.map(peer => peer.symbol) ?? items.filter(item => item.current).map(item => item.candidate.symbol)
  const first = items.find(item => item.candidate.symbol === left) ?? items.find(item => item.candidate.symbol === defaultPair[0]) ?? items[0]
  const second = items.find(item => item.candidate.symbol === right && item !== first) ?? items.find(item => item !== first && defaultPair.includes(item.candidate.symbol)) ?? items.find(item => item !== first)
  if (!first) return <p>Run or continue the existing discovery to compare available research evidence. No additional acquisition is triggered here.</p>
  const selected = [first, second].filter(Boolean)
  const match = selected.length === 2 ? groups.find(group => selected.every(item => group.peers.some(peer => peer.symbol === item.candidate.symbol))) : null
  const ranks = match?.peers.filter(peer => selected.some(item => item.candidate.symbol === peer.symbol)) ?? []
  const best = ranks.find(peer => peer.priority < ranks.find(other => other.symbol !== peer.symbol)?.priority)
  const choose = (label, value, callback, exclude) => <label>{label}<select value={value} onChange={event => callback(event.target.value)}>
    {items.filter(item => item !== exclude).map(item => <option value={item.candidate.symbol} key={item.candidate.symbol}>{item.candidate.symbol} · {item.candidate.issuer}</option>)}
  </select></label>
  return <section className="investment-briefing comparative-research" aria-label="Comparative investment research">
    <p>Compare retained financial evidence for a 5–10+ year research horizon. Ranking uses the existing four initial criteria within exact SEC industry, cash-expenditure basis and comparable fiscal periods. Deterministic research · human review required.</p>
    <div className="comparative-research-controls">
      {choose('First company', first.candidate.symbol, setLeft, second)}
      {second ? choose('Second company', second.candidate.symbol, setRight, first) : null}
    </div>
    {match ? <p>{best ? `${best.symbol} has a higher initial financial research priority in this peer group. Check which criteria differ and review the source evidence and counterarguments below.` : 'The selected peers have equal initial financial priority. Review their individual evidence and valuation limitations.'}</p>
      : <p>Relative financial priority withheld. Two issuers need complete current comparable measures, matching precise SEC industry and cash-expenditure definition, and annual and balance periods within 120 days.</p>}
    <div className="investment-briefing-grid">{selected.map(item => <ComparisonCard key={item.candidate.symbol} item={item} rank={groups.flatMap(group => group.peers).find(peer => peer.symbol === item.candidate.symbol)} ResearchLink={ResearchLink} />)}</div>
    {selected.length === 2 && selected.every(item => item.current && item.candidate.stage === 'RESEARCH_QUALIFIED' && getInvestmentAdvisoryIdentity(item.candidate.symbol))
      ? <ComparativeResearchAdvisory key={selected.map(item => item.candidate.symbol).join(':')} symbols={selected.map(item => item.candidate.symbol)} dossierOnly={dossierOnly} /> : null}
    {groups.length ? <details><summary>Ranked research priorities ({groups.length} comparable peer groups)</summary>{groups.map(group => <section key={group.key}><h5>{group.key.replace(':', ' · ').replaceAll('_', ' ')}</h5>
      <ol>{group.peers.map(peer => <li key={peer.symbol}>{peer.symbol} · priority {peer.priority} · {peer.score}/4 criteria</li>)}</ol></section>)}</details> : null}
    <p>Research classifications carry no recommendation or execution authority. AI-assisted review requires an approved runtime and remains separate from deterministic comparisons.</p>
  </section>
}
