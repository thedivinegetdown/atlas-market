import { InvestmentScreenEvidence } from '../../components/InvestmentScreenEvidence.jsx'
import { InvestmentResearchAdvisoryEvidence, InvestmentResearchFocus } from '../../components/InvestmentResearchAdvisoryEvidence.jsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getLongTermQuoteDeadline } from '../../../lib/intelligence/longTermQuoteDeadline.js'
import { toLongTermCompanyPriceEvidence } from '../../../lib/intelligence/longTermCompanyQuoteEvidence.js'
import { LONG_TERM_QUOTE_AGE_MS } from '../../../lib/intelligence/longTermPortfolioPricing.js'
import { MarketDataStatus } from '../../components/MarketDataStatus.jsx'
import { VtiIssuerExposure } from '../../components/VtiIssuerExposure.jsx'
import { WorkspacePage, WorkspacePanel } from '../../components/workspace/WorkspacePage.jsx'
import { useSymbolResearch } from '../../hooks/useSymbolResearch.js'
import { calculateTechnicalLevels } from '../../../lib/market/technicalLevels.js'
import { buildStructuredInvestmentThesis, getInvestmentThesisReviewSchedule, readComparativeFilingDisclosures } from '../../../lib/research/investmentThesisEngine.js'
import { useMarketSession } from '../../state/marketSessionState.js'
import { buildValuationAnalysis } from '../../../lib/research/valuationEngine.js'
import { getFundResearchEvidence, supportsLongTermFundAllocation } from '../../../lib/research/fundEvidenceRegistry.js'
import { FUNDAMENTAL_SUPPORT_STATES, getFundamentalIssuerRecord } from '../../../lib/research/fundamentalIssuerRegistry.js'
import { getValuationAssumptions } from '../../../lib/research/valuationAssumptions.js'
import { modeledMarginOfSafetyReference } from '../../../lib/intelligence/longTermActionPolicyDefinition.js'
import { getInvestmentResearchSuitability } from '../../../lib/research/investmentResearchSuitability.js'
import { DISCOVERY_CYCLE_TARGETS } from '../../../lib/discovery/researchUniverse.js'
import { summarizeResearchHorizons, summarizeLongTermForwardPrices } from '../../../lib/intelligence/longTermRecommendationBenchmark.js'
import { normalizeLongTermExecutionCosts } from '../../../lib/intelligence/longTermTotalReturn.js'
import { workspaceApiClient } from '../../api/workspaceApiClient.js'
import './SymbolResearchWorkspace.css'

const TIMEFRAMES = Object.freeze([
  { id: '1M', label: '1 month', candles: 22 },
  { id: '3M', label: '3 months', candles: 66 },
  { id: '1Y', label: '1 year', candles: 260 },
])

const STRATEGY_LABELS = Object.freeze({
  'breakout-momentum-v1': 'BREAKOUT.1',
  'range-mean-reversion-v1': 'RANGE.1',
  'volatility-expansion-v1': 'VOL.1',
})

function currency(value) {
  return value !== null && value !== undefined && Number.isFinite(Number(value))
    ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(Number(value))
    : 'Unavailable'
}

function percent(value) {
  return value !== null && value !== undefined && Number.isFinite(Number(value)) ? `${Number(value).toFixed(2)}%` : 'Unavailable'
}

function timestamp(value) {
  if (!value || Number.isNaN(Date.parse(value))) return 'Unavailable'
  return new Date(value).toLocaleString()
}

function dailySessionDate(value) {
  if (!value || Number.isNaN(Date.parse(value))) return 'Unavailable'
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(value))
}

function chartPath(values, width, top, height, minimum, maximum) {
  const span = Math.max(maximum - minimum, 0.0001)
  return values.map((value, index) => {
    const x = values.length === 1 ? width / 2 : (index / (values.length - 1)) * width
    const y = top + height - ((value - minimum) / span) * height
    return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`
  }).join(' ')
}

export function PriceVolumeChart({ candles = [], timeframe }) {
  if (candles.length < 2) {
    return <p className="research-insufficient" role="status">INSUFFICIENT — at least two valid historical candles are required for a price and volume chart.</p>
  }
  const width = 640
  const priceTop = 12
  const priceHeight = 190
  const volumeTop = 226
  const volumeHeight = 62
  const closes = candles.map((candle) => Number(candle.close))
  const lows = candles.map((candle) => Number(candle.low))
  const highs = candles.map((candle) => Number(candle.high))
  const volumes = candles.map((candle) => Number(candle.volume))
  const minimum = Math.min(...lows)
  const maximum = Math.max(...highs)
  const maxVolume = Math.max(...volumes, 1)
  const barWidth = Math.max(1, (width / candles.length) * 0.68)
  const firstDate = candles[0]?.timestamp?.slice(0, 10)
  const lastDate = candles.at(-1)?.timestamp?.slice(0, 10)
  return (
    <figure className="research-chart" aria-label={`${timeframe} historical price and volume chart`}>
      <svg viewBox={`0 0 ${width} 305`} role="img" aria-labelledby="research-chart-title research-chart-description" preserveAspectRatio="none">
        <title id="research-chart-title">{timeframe} close price and daily volume</title>
        <desc id="research-chart-description">{candles.length} supplied daily candles from {firstDate} through {lastDate}</desc>
        <line className="research-chart__divider" x1="0" x2={width} y1="214" y2="214" />
        <path className="research-chart__price" d={chartPath(closes, width, priceTop, priceHeight, minimum, maximum)} />
        {volumes.map((volume, index) => {
          const x = (index / candles.length) * width
          const height = (volume / maxVolume) * volumeHeight
          return <rect className="research-chart__volume" key={`${candles[index].timestamp}-${index}`} x={x} y={volumeTop + volumeHeight - height} width={barWidth} height={height} />
        })}
      </svg>
      <figcaption>
        <span>{firstDate}</span><strong>{currency(closes.at(-1))} close</strong><span>{lastDate}</span>
      </figcaption>
    </figure>
  )
}

function EvidenceMetric({ label, value, requirement }) {
  const available = value !== null && value !== undefined && Number.isFinite(Number(value))
  return <article className={`research-metric ${available ? '' : 'is-insufficient'}`}>
    <span>{label}</span>
    <strong>{available ? currency(value) : 'INSUFFICIENT'}</strong>
    {!available ? <small>Requires {requirement}</small> : null}
  </article>
}

function ScannerContext({ scanner, error, symbol }) {
  if (error) return <p className="research-insufficient" role="status">UNAVAILABLE — {error}</p>
  const checks = scanner?.observationCoverage?.checks?.filter((check) => check.symbol === symbol) ?? []
  if (!checks.length) {
    const prepared = scanner?.createdAt ? ` Latest preparation ${scanner.preparationId ?? 'identity unavailable'} was created ${timestamp(scanner.createdAt)}.` : ''
    return <p className="research-insufficient" role="status">UNAVAILABLE — no tenant-scoped stored Scanner dispositions were found for {symbol}.{prepared}</p>
  }
  return <div className="scanner-context-list">
    <p className="research-boundary">HISTORICAL stored results from preparation {scanner.preparationId ?? 'identity unavailable'} · prepared {timestamp(scanner.createdAt)}</p>
    {checks.map((check) => <article className="scanner-context-card" key={`${check.experimentId}-${check.symbol}`}>
      <div><strong>{check.experimentId ?? STRATEGY_LABELS[check.strategyId] ?? check.strategyId}</strong><span>{STRATEGY_LABELS[check.strategyId] ? check.strategyId : 'Governed strategy'}</span></div>
      <div><strong>{check.status ?? 'UNKNOWN'}</strong><span>{check.reason ?? 'Reason unavailable'}</span></div>
      <time dateTime={check.evaluatedAt ?? undefined}>{check.evaluatedAt ? `Evaluated ${timestamp(check.evaluatedAt)}` : 'HISTORICAL — evaluation timestamp unavailable'}</time>
    </article>)}
  </div>
}

function financialValue(observation) {
  if (!observation || !Number.isFinite(Number(observation.value))) return 'Unavailable'
  if (observation.unit === 'USD/shares') return currency(observation.value)
  if (observation.unit === 'USD') return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 }).format(Number(observation.value))
  if (observation.unit === 'shares') return `${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(Number(observation.value))} shares`
  if (observation.unit === 'percent') return `${Number(observation.value).toFixed(2)}%`
  if (observation.unit === 'ratio') return `${Number(observation.value).toFixed(2)}×`
  return `${Number(observation.value).toLocaleString()} ${observation.unit ?? ''}`.trim()
}

function periodDescription(observation) {
  if (!observation) return 'No compatible SEC fact'
  const period = observation.start ? `${observation.start}–${observation.end}` : `At ${observation.end}`
  return `${period} · ${observation.form} filed ${observation.filed}`
}

function FundamentalObservation({ observation }) {
  if (!observation) return <span className="fundamental-missing">Unavailable</span>
  return <div className="fundamental-observation">
    <strong>{financialValue(observation)}</strong>
    <span>{periodDescription(observation)}</span>
    <span>{observation.taxonomy}:{observation.concept} · {observation.unit}</span>
    {observation.derivation ? <span>Derived: {observation.derivation.formula}</span> : null}
    {observation.restated || observation.amended ? <span>{observation.amended ? 'Amended filing' : 'Restated evidence'} · {observation.supersededObservationCount ?? 0} superseded</span> : null}
    {observation.sourceUrl ? <a href={observation.sourceUrl} target="_blank" rel="noreferrer">SEC filing source</a> : null}
  </div>
}

function FundamentalEvidencePanel({ evidence, error, loading, symbol }) {
  if (error) return <WorkspacePanel id="fundamental-evidence" className="symbol-research-panel" title="Fundamental evidence" subtitle="SEC EDGAR · read-only"><p className="research-insufficient" role="alert">UNAVAILABLE — {error}</p></WorkspacePanel>
  if (!evidence) return <WorkspacePanel id="fundamental-evidence" className="symbol-research-panel" title="Fundamental evidence" subtitle="SEC EDGAR · read-only"><p className="research-insufficient" role="status">{loading ? 'Loading SEC fundamental evidence…' : `UNAVAILABLE — no fundamental evidence loaded for ${symbol}.`}</p></WorkspacePanel>
  const annualOnly = evidence.reportingBasis?.financialPeriods === 'ANNUAL_20F_AND_INSTANT'
  const filingEntries = annualOnly ? [['Latest supported 20-F', evidence.filings?.latest20F], ['Latest 6-K metadata', evidence.filings?.latest6K]]
    : [['Latest supported 10-K', evidence.filings?.latest10K], ['Latest supported 10-Q', evidence.filings?.latest10Q]]
  const durationMetrics = ['revenue', 'operatingIncome', 'netIncome', 'dilutedEps', 'weightedAverageDilutedShares', 'operatingCashFlow', 'capitalExpenditure', 'freeCashFlow', 'shareRepurchases']
    .map((key) => evidence.metrics?.[key]).filter(Boolean)
  const instantMetrics = ['cashAndCashEquivalents', 'debt', 'assets', 'liabilities', 'shareholdersEquity', 'sharesOutstanding']
    .map((key) => evidence.metrics?.[key]).filter(Boolean)
  const ratios = Object.values(evidence.ratios ?? {}).filter(Boolean)
  const growth = Object.values(evidence.growth ?? {}).filter(Boolean)
  const annualHistory = ['revenue', 'operatingIncome', 'netIncome', 'dilutedEps', 'weightedAverageDilutedShares', 'operatingCashFlow', 'freeCashFlow']
    .map((key) => evidence.metrics?.[key]).filter((metric) => metric?.history?.annual?.length)
  return <WorkspacePanel id="fundamental-evidence" className="symbol-research-panel fundamental-panel" title="Fundamental evidence" subtitle="SEC EDGAR · read-only">
    <section className={`fundamental-status fundamental-status--${String(evidence.status).toLowerCase()}`} aria-label={`Fundamental evidence ${evidence.status}`}>
      <div><strong>{evidence.issuer?.name ?? symbol}</strong><span>{evidence.issuer?.symbol ?? symbol} · SEC CIK {evidence.issuer?.cik ?? 'Unavailable'}</span></div>
      <div><strong>{evidence.status}</strong><span>{evidence.freshness?.status ?? 'UNKNOWN'} · completeness {Math.round(Number(evidence.completeness?.ratio ?? 0) * 100)}%</span></div>
    </section>
    <p className="research-evidence-note">Retrieved {timestamp(evidence.retrievedAt)}. Missing facts remain unavailable and are never replaced with zero. Fundamental research is separate from provisional technical and governed trading evidence.</p>
    {annualOnly ? <p className="research-evidence-note">This profile covers USD U.S. GAAP annual and balance-sheet facts. {evidence.reportingBasis.listedSecurityRatio}. Diluted shares and EPS use the company reporting basis. Share-class totals, valuation and recommendations are unavailable. The 6-K link supplies disclosure metadata only.</p> : null}
    <div className="fundamental-filings">
      {filingEntries.map(([label, filing]) => <article key={label}>
        <span>{label}</span><strong>{filing ? `${filing.form} · ${filing.reportDate ?? 'period unavailable'}` : 'Unavailable'}</strong>
        <small>{filing ? `Filed ${filing.filed} · ${filing.accessionNumber}` : 'No supported filing metadata'}</small>
        {filing?.sourceUrl ? <a href={filing.sourceUrl} target="_blank" rel="noreferrer">Open SEC filing</a> : null}
      </article>)}
    </div>
    {durationMetrics.length ? <div className="fundamental-table-wrap"><table className="fundamental-table">
      <caption>Latest compatible duration facts by reporting-period type</caption>
      <thead><tr><th>Metric</th><th>Annual</th>{!annualOnly ? <><th>Quarterly</th><th>Year to date</th></> : null}</tr></thead>
      <tbody>{durationMetrics.map((metric) => <tr key={metric.key}><th>{metric.label}</th><td><FundamentalObservation observation={metric.periods?.annual} /></td>
        {!annualOnly ? <><td><FundamentalObservation observation={metric.periods?.quarterly} /></td><td><FundamentalObservation observation={metric.periods?.yearToDate} /></td></> : null}</tr>)}</tbody>
    </table></div> : <p className="research-insufficient" role="status">No compatible duration facts are available.</p>}
    {instantMetrics.length ? <div className="fundamental-instant-grid">{instantMetrics.map((metric) => <article key={metric.key}><span>{metric.label}</span><FundamentalObservation observation={metric.periods?.instant} />{metric.definition ? <small>{metric.definition}</small> : null}</article>)}</div> : null}
    {ratios.length ? <div className="fundamental-instant-grid" aria-label={annualOnly ? 'Annual consolidated margins from Form 20-F' : 'Derived financial ratios'}>{ratios.map((ratio) => <article key={ratio.key}>
      <span>{ratio.label}</span><FundamentalObservation observation={ratio} />
    </article>)}</div> : null}
    {growth.length ? <div className="fundamental-instant-grid" aria-label="Annual financial growth">{growth.map((item) => <article key={item.key}><span>{item.label}</span><strong>{financialValue(item)}</strong><small>{item.priorEnd} to {item.latestEnd} · Derived: {item.derivation.formula}</small></article>)}</div> : null}
    {annualHistory.length ? <details><summary>Annual SEC evidence history</summary><div className="fundamental-table-wrap"><table className="fundamental-table">
      <thead><tr><th>Metric</th><th>Filed annual observations</th></tr></thead>
      <tbody>{annualHistory.map((metric) => <tr key={metric.key}><th>{metric.label}</th><td>{metric.history.annual.map((observation) => <div key={`${observation.end}-${observation.accessionNumber}`}><strong>{financialValue(observation)}</strong> · {observation.end} · {observation.form} filed {observation.filed}</div>)}</td></tr>)}</tbody>
    </table></div></details> : null}
    {evidence.issues?.length ? <details><summary>Evidence cautions ({evidence.issues.length})</summary><ul>{evidence.issues.map((issue) => <li key={issue}>{issue.replaceAll('_', ' ')}</li>)}</ul></details> : null}
    <p className="research-boundary"><strong>Authority boundary:</strong> read-only Owner research; governed trading authority disabled; paper-decision authority disabled; live broker execution NEVER.</p>
  </WorkspacePanel>
}

const INVESTMENT_ANALYSIS_MESSAGES = Object.freeze({
  APPROVED_RUNTIME_REQUIRED: 'AI research is unavailable until an approved model is configured.',
  INSUFFICIENT_FRESH_EVIDENCE: 'Fresh, verified financial evidence is required before AI research can run.',
  UNSUPPORTED_ISSUER: 'This issuer is outside the supported AI research coverage.',
  USAGE_NOT_AUTHORIZED: 'AI research usage is currently unavailable.',
})

export function InvestmentResearchAnalysis({ symbol, dossierOnly = false }) {
  const [focus, setFocus] = useState(dossierOnly ? 'dossier' : '')
  const [analysis, setAnalysis] = useState({ loading: false, result: null, error: null })
  async function analyze() {
    if (analysis.loading) return
    setAnalysis({ loading: true, result: null, error: null })
    try {
      const result = await (focus ? workspaceApiClient.analyzeInvestmentResearch(symbol, focus) : workspaceApiClient.analyzeInvestmentResearch(symbol))
      setAnalysis({ loading: false, result: result?.symbol === symbol ? result : null, error: null })
    } catch {
      setAnalysis({ loading: false, result: null, error: 'Unable to load investment research analysis.' })
    }
  }
  const { result } = analysis
  return <details><summary>AI research review</summary>
    {dossierOnly ? null : <InvestmentResearchFocus value={focus} disabled={analysis.loading} onChange={value=>{setFocus(value);setAnalysis({loading:false,result:null,error:null})}}/>}
    <button type="button" disabled={analysis.loading} onClick={analyze}>{analysis.loading ? 'Reviewing evidence…' : 'Review filing and financial evidence'}</button>
    {analysis.error ? <p role="alert">{analysis.error}</p> : null}
    {result?.status === 'AVAILABLE' ? <InvestmentResearchAdvisoryEvidence result={result}/> : result ? <p role="status">{INVESTMENT_ANALYSIS_MESSAGES[result.reason] ?? 'AI research is unavailable. Filing evidence remains available for manual review.'}</p> : null}
    {result?.status !== 'AVAILABLE' && result?.missing?.length ? <p>Missing evidence · {result.missing.join(', ')}</p> : null}
  </details>
}

function FilingDocumentEvidencePanel({ evidence, loading, symbol, quarterly = false }) {
  const id = quarterly ? 'quarterly-filing-evidence' : 'business-quality-evidence'
  const title = quarterly ? 'Quarterly filing disclosures' : 'Business quality evidence'
  if (!evidence) return <WorkspacePanel id={id} className="symbol-research-panel" title={title} subtitle="SEC filing text · untrusted source data">
    <p className="research-insufficient" role="status">{loading ? 'Loading bounded SEC filing evidence…' : `UNAVAILABLE — no filing-document evidence loaded for ${symbol}.`}</p>
  </WorkspacePanel>
  return <WorkspacePanel id={id} className="symbol-research-panel" title={title} subtitle="SEC filing text · untrusted source data">
    <section className={`fundamental-status fundamental-status--${String(evidence.status).toLowerCase()}`} aria-label={`Filing document evidence ${evidence.status}`}>
      <div><strong>{evidence.issuer?.name ?? symbol}</strong><span>{evidence.filing?.form ?? 'Filing unavailable'} · {evidence.filing?.reportDate ?? 'period unavailable'}</span></div>
      <div><strong>{evidence.status}</strong><span>{evidence.sections?.length ?? 0} cited sections · retrieved {timestamp(evidence.retrievedAt)}</span></div>
    </section>
    <p className="research-evidence-note">Filing text is external, untrusted evidence. It is displayed as escaped plain text and cannot provide application instructions, recommendation authority, or trading authority.</p>
    {evidence.sections?.length ? <div className="filing-evidence-list">{evidence.sections.map((section) => <article key={section.key}>
      <div><strong>{section.title}</strong><span>{section.classification.replaceAll('_', ' ')} · {section.coverage ?? 'Coverage unverified'} · {Number(section.characterCount ?? 0).toLocaleString()}{section.sourceCharacterCount ? ` of ${section.sourceCharacterCount.toLocaleString()}` : ''} characters{section.truncated ? ' · bounded excerpt' : ''}</span></div>
      <p>{section.text.slice(0, 700)}{section.text.length > 700 ? '…' : ''}</p>
      <a href={section.evidence.sourceUrl} target="_blank" rel="noreferrer">Open cited SEC filing</a>
    </article>)}</div> : <p className="research-insufficient" role="status">No supported filing sections were extracted.</p>}
    {evidence.issues?.length ? <p className="research-insufficient" role="status">Evidence limitations: {evidence.issues.map((issue) => issue.replaceAll('_', ' ')).join(' · ')}</p> : null}
    {!quarterly && getInvestmentResearchSuitability(symbol).financialResearch ? <InvestmentResearchAnalysis key={symbol} symbol={symbol} /> : null}
    <p className="research-boundary"><strong>Authority boundary:</strong> research source only; AI instruction authority disabled; recommendation authority disabled; governed trading authority disabled; live broker execution NEVER.</p>
  </WorkspacePanel>
}

function ValuationPanel({ valuation, symbol }) {
  if (!valuation || valuation.status !== 'AVAILABLE') {
    const suitability = getInvestmentResearchSuitability(symbol)
    if (!suitability.valuationProfileVersion) return <WorkspacePanel id="valuation-evidence" className="symbol-research-panel" title="Valuation" subtitle={suitability.label}>
      <p className="research-insufficient" role="status">A valuation model is unavailable for this profile. Required evidence includes {suitability.evidence.toLowerCase()}.</p>
      {suitability.sourceUrl ? <a href={suitability.sourceUrl} target="_blank" rel="noreferrer">Profile source</a> : null}
    </WorkspacePanel>
    const required = getValuationAssumptions(symbol)?.method === 'HISTORICAL_EARNINGS_MULTIPLE'
      ? 'two aligned positive annual diluted EPS observations from current issuer-verified filings'
      : 'aligned positive annual cash flow and diluted EPS from the latest annual filing, plus a current reported share count'
    return <WorkspacePanel id="valuation-evidence" className="symbol-research-panel" title="Valuation" subtitle="Deterministic · assumption-transparent">
      <p className="research-insufficient" role="status">INSUFFICIENT EVIDENCE — {symbol} requires {required}.</p>
    </WorkspacePanel>
  }
  const usesLeaseModel = valuation.method === 'EARNINGS_AND_LEASE_ADJUSTED_CASH_FLOW'
  if (valuation.method === 'HISTORICAL_EARNINGS_MULTIPLE' || usesLeaseModel) {
    return <WorkspacePanel id="valuation-evidence" className="symbol-research-panel" title="Valuation" subtitle={usesLeaseModel ? 'Earnings and finance leases' : 'Historical earnings · research only'}>
      <p>Indicative equity-value range <strong>{currency(valuation.intrinsicValueRange.low)}–{currency(valuation.intrinsicValueRange.high)}</strong> per share.
        The reference is {currency(valuation.basis.referenceEps)} of diluted GAAP EPS.</p>
      <ul>{[valuation.basis.currentEps, valuation.basis.priorEps].map((observation) => <li key={observation.end}>
        Fiscal year ended {observation.end} · {currency(observation.value)} · <a href={observation.sourceUrl} target="_blank" rel="noreferrer">{observation.form} evidence</a>
      </li>)}</ul>
      {valuation.basis.operatingCashConversion?.length ? <div className="fundamental-table-wrap"><table className="fundamental-table">
        <caption>Annual operating cash conversion</caption>
        <thead><tr><th>Fiscal year ended</th><th>Operating cash flow</th><th>Net income</th><th>Operating cash flow ÷ net income</th></tr></thead>
        <tbody>{valuation.basis.operatingCashConversion.map((period) => <tr key={period.end}>
          <th><a href={period.sourceUrl} target="_blank" rel="noreferrer">{period.end}</a></th>
          <td>{financialValue(period.operatingCashFlow)}</td><td>{financialValue(period.netIncome)}</td><td>{percent(period.percent)}</td>
        </tr>)}</tbody>
      </table></div> : null}
      {valuation.basis.operatingCashConversion && valuation.basis.operatingCashConversion.length < 2
        ? <p className="research-evidence-note">Operating cash conversion is unavailable for {valuation.basis.operatingCashConversion.length ? 'one of the two fiscal years' : 'both fiscal years'}.</p> : null}
      {valuation.basis.leasePeriods.length ? <div className="fundamental-table-wrap"><table className="fundamental-table">
        <caption>Annual cash spending and finance leases</caption>
        <thead><tr><th>Fiscal year ended</th><th>After cash capital spending</th><th>After lease principal</th><th>After new leased assets</th><th>Filing</th></tr></thead>
        <tbody>{valuation.basis.leasePeriods.map((period) => <tr key={period.end}>
          <th>{period.end}</th><td>{financialValue({ value: period.cashAfterCapexUsd, unit: period.unit })}</td>
          <td>{financialValue({ value: period.cashAfterPrincipalUsd, unit: period.unit })}</td>
          <td>{financialValue({ value: period.leaseInvestmentProxyUsd, unit: period.unit })}</td>
          <td><a href={period.sourceUrl} target="_blank" rel="noreferrer">10-K cash flows and leases</a></td>
        </tr>)}</tbody>
      </table></div> : null}
      <div className="fundamental-table-wrap"><table className="fundamental-table">
        <caption>{usesLeaseModel ? 'Bear, base and bull earnings and cash-flow scenarios' : 'Bear, base and bull historical earnings scenarios'}</caption>
        <thead><tr><th>Scenario</th><th>Earnings multiple</th>{usesLeaseModel ? <th>Cash-flow multiple</th> : null}<th>Indicative share value</th></tr></thead>
        <tbody>{Object.entries(valuation.scenarios).map(([name, scenario]) => <tr key={name}>
          <th>{name.toUpperCase()}</th><td>{scenario.assumptions.earningsMultiple}×</td>
          {usesLeaseModel ? <td>{scenario.assumptions.leaseAdjustedCashFlowMultiple}×</td> : null}
          <td>{currency(scenario.intrinsicValuePerShare)}</td>
        </tr>)}</tbody>
      </table></div>
      <p>Formula: lower of the two annual diluted GAAP EPS values multiplied by the scenario multiple.</p>
      {usesLeaseModel ? <p>The cash-flow method multiplies the lower annual lease investment proxy per diluted share ({currency(valuation.basis.referenceCashProxy)}) by the assumed cash-flow multiple. The lower of the earnings and cash-flow values sets each scenario.</p> : null}
      <ul>{valuation.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}</ul>
      <a href={valuation.contextSourceUrl} target="_blank" rel="noreferrer">Model context in the SEC annual filing</a>
      <p className="research-boundary">{valuation.boundaries.decisionEligible
        ? 'This model can inform a recommendation when the other price, thesis and account evidence gates pass.'
        : <><strong>Research only.</strong> A recommendation requires complete, aligned financial and valuation evidence.</>}</p>
    </WorkspacePanel>
  }
  const conditionalReference = getInvestmentResearchSuitability(symbol).companyDecisionModel ? modeledMarginOfSafetyReference(valuation.intrinsicValueRange) : null
  return <WorkspacePanel id="valuation-evidence" className="symbol-research-panel" title="Valuation" subtitle="Deterministic · assumption-transparent">
    <p className="research-boundary"><strong>Model boundary:</strong> analyst assumptions are not market facts. Values are research estimates, not BUY/SELL recommendations.</p>
    {valuation.evidenceAsOf ? <p className="research-evidence-note">Financial evidence retrieved <time>{valuation.evidenceAsOf}</time>. Current price comparison requires qualifying unexpired financial and market evidence.</p> : null}
    <div className="fundamental-instant-grid">
      <article><span>Intrinsic-value range</span><strong>{currency(valuation.intrinsicValueRange.low)}–{currency(valuation.intrinsicValueRange.high)}</strong><small>Base synthesis {currency(valuation.intrinsicValueRange.base)} per share</small></article>
      <article><span>Evidence basis</span><strong>{financialValue(valuation.basis.freeCashFlow)} FCF</strong><small>{financialValue(valuation.basis.sharesOutstanding)} · {valuation.assumptionProfileVersion}</small></article>
    </div>
    {conditionalReference ? <p>Conditional {conditionalReference.marginPercent}% base-value margin reference: {currency(conditionalReference.value)} per share. Research comparison only. Purchase terms require current quote and Owner review.</p> : null}
    <div className="fundamental-table-wrap"><table className="fundamental-table">
      <caption>Bear, base and bull equity-value scenarios</caption>
      <thead><tr><th>Scenario</th><th>DCF</th><th>Earnings multiple</th><th>FCF multiple</th><th>Synthesized value</th><th>Price comparison</th></tr></thead>
      <tbody>{['bear', 'base', 'bull'].map((name) => {
        const scenario = valuation.scenarios[name]
        return <tr key={name}><th>{name.toUpperCase()}</th>
          <td>{currency(scenario.methods.equityFreeCashFlowDcf.valuePerShare)}<br /><small>{(scenario.assumptions.explicitGrowthRate * 100).toFixed(1)}% growth · {(scenario.assumptions.discountRate * 100).toFixed(1)}% discount</small></td>
          <td>{currency(scenario.methods.earningsMultiple.valuePerShare)}<br /><small>{scenario.assumptions.earningsMultiple}× diluted EPS</small></td>
          <td>{currency(scenario.methods.freeCashFlowMultiple.valuePerShare)}<br /><small>{scenario.assumptions.freeCashFlowMultiple}× FCF/share</small></td>
          <td><strong>{currency(scenario.intrinsicValuePerShare)}</strong><br /><small>Median synthesis</small></td>
          <td>{scenario.priceAssessment.available ? <><strong>{scenario.priceAssessment.impliedUpsidePercent.toFixed(1)}% implied</strong><br /><small>{scenario.priceAssessment.marginOfSafetyPercent.toFixed(1)}% margin of safety · {scenario.priceAssessment.source}</small></> : <span className="fundamental-missing">Unavailable — verified current price required</span>}</td>
        </tr>
      })}</tbody>
    </table></div>
    <details><summary>Base-scenario DCF sensitivity</summary><div className="fundamental-table-wrap"><table className="fundamental-table">
      <thead><tr><th>Discount \ Growth</th>{valuation.sensitivity.growthRates.map((growthRate) => <th key={growthRate}>{(growthRate * 100).toFixed(1)}%</th>)}</tr></thead>
      <tbody>{valuation.sensitivity.discountRates.map((discountRate) => <tr key={discountRate}><th>{(discountRate * 100).toFixed(1)}%</th>{valuation.sensitivity.growthRates.map((growthRate) => {
        const cell = valuation.sensitivity.cells.find((item) => item.discountRate === discountRate && item.explicitGrowthRate === growthRate)
        return <td key={growthRate}>{currency(cell?.valuePerShare)}</td>
      })}</tr>)}</tbody>
    </table></div><p className="research-evidence-note">{valuation.sensitivity.boundary}</p></details>
    {valuation.diagnostics ? <details><summary>Valuation stress and implied expectations</summary>
      <p>Base DCF terminal value contribution: {percent(valuation.scenarios.base.methods.equityFreeCashFlowDcf.terminalContributionPercent)}. A high contribution increases sensitivity to long-run assumptions.</p>
      <p>Downside stress DCF: {currency(valuation.diagnostics.stress.valuePerShare)} per share with 3 percentage points less explicit growth, 2 percentage points higher discount rate and 1 percentage point less terminal growth.</p>
      <p>Reported annual FCF yield: {valuation.diagnostics.reportedFcfYieldPercent == null ? 'Unavailable — verified current quote required' : percent(valuation.diagnostics.reportedFcfYieldPercent)}.</p>
      <p>Reverse DCF implied annual FCF growth: {valuation.diagnostics.reverseDcf.impliedAnnualFcfGrowthPercent == null
        ? valuation.diagnostics.reverseDcf.status === 'OUTSIDE_MODELED_GROWTH_RANGE' ? 'Outside the modeled −50% to +50% range' : 'Unavailable — verified current quote required'
        : percent(valuation.diagnostics.reverseDcf.impliedAnnualFcfGrowthPercent)}.</p>
      <p className="research-evidence-note">{valuation.diagnostics.boundary}</p>
    </details> : null}
    <details><summary>Model formulas and assumptions</summary><p className="research-evidence-note">Equity FCF DCF uses operating cash flow minus capital expenditure on a per-share basis. It does not subtract debt again. Each scenario exposes growth, dilution, discount rate, terminal growth and valuation multiples.</p></details>
    <p className="research-boundary"><strong>Authority boundary:</strong> recommendation authority disabled; governed trading authority disabled; live broker execution NEVER; Owner review required.</p>
  </WorkspacePanel>
}

function FundEvidencePanel({ fund }) {
  return <WorkspacePanel id="fund-evidence" className="symbol-research-panel" title="Fund evidence" subtitle="Issuer and SEC reference snapshots">
    <div className="fundamental-status">
      <div><strong>{fund.identity.issuer}</strong><span>{fund.exchange} · {fund.identity.mic} · {fund.identity.currency}</span></div>
      <div><strong>Annual expense ratio {percent(fund.expensePercent)}</strong><span>{fund.feeFreshness.status.toLowerCase()} · verified {fund.reviewedOn}</span></div>
    </div>
    <p>SEC CIK {fund.identity.secCik} · Series {fund.secSeries} · Class {fund.secClass} · CUSIP {fund.identity.cusip}.</p>
    <p><strong>{fund.indexName}.</strong> {fund.characteristics}</p>
    <p><a href={fund.identity.filingSource} target="_blank" rel="noreferrer">SEC fund identity</a>{' · '}
      <a href={fund.feeSourceUrl} target="_blank" rel="noreferrer">Issuer fees</a>{' · '}
      <a href={fund.indexSourceUrl} target="_blank" rel="noreferrer">Index source</a></p>
    <div className="fundamental-table-wrap"><table className="fundamental-table">
      <caption>Disclosed holdings as of {fund.holdings.asOfDate} · {fund.holdingsFreshness.status.toLowerCase()}</caption>
      <thead><tr><th>Security</th><th>Fund weight</th></tr></thead>
      <tbody>{fund.holdings.holdings.map((holding) => <tr key={holding.symbol}><th>{holding.symbol} · {holding.name}</th><td>{percent(holding.weightPercent)}</td></tr>)}</tbody>
    </table></div>
    <p>Holdings shown represent {percent(fund.shownWeightPercent)} of the fund.
      {fund.holdings.reportedTopTenPercent != null ? ` The issuer reported ${percent(fund.holdings.reportedTopTenPercent)} in its top ten.` : ''}
      {' '}<a href={fund.holdings.sourceUrl} target="_blank" rel="noreferrer">Issuer holdings</a></p>
    <p><strong>Shared disclosed holdings with <a href={`/research/${fund.overlap.otherSymbol}`}>{fund.overlap.otherSymbol}</a>.</strong>{' '}
      Full portfolio overlap is unavailable. The disclosures cover part of each fund and have different reporting dates.</p>
    <div className="fundamental-table-wrap"><table className="fundamental-table">
      <caption>Weights of shared disclosed holdings</caption>
      <thead><tr><th scope="col">Security</th><th scope="col">{fund.identity.symbol} · {fund.holdings.asOfDate}</th>
        <th scope="col">{fund.overlap.otherSymbol} · {fund.overlap.otherAsOfDate}</th></tr></thead>
      <tbody>{fund.overlap.sharedHoldings.map(({ symbol, weightPercent, otherWeightPercent }) =>
        <tr key={symbol}><th scope="row">{symbol}</th><td>{percent(weightPercent)}</td><td>{percent(otherWeightPercent)}</td></tr>)}</tbody>
    </table></div>
    <p><a href={fund.overlap.otherSourceUrl} target="_blank" rel="noreferrer">{fund.overlap.otherSymbol} disclosed holdings source</a></p>
    <p><a href="/portfolio#contribution-planner">Compare hypothetical VTI, QQQ and direct stock exposure</a>.</p>
    <p className="research-boundary">Fund research evidence only. Portfolio exposure and expenses can change.</p>
  </WorkspacePanel>
}

function versionTimestamp(version) {
  return version?.payload?.reviewedAt ?? version?.created_at ?? version?.createdAt ?? null
}

function SavedThesisReview({ version, now, showSavedCriteria = false }) {
  if (!version) return null
  const schedule = getInvestmentThesisReviewSchedule(version, now)
  const criteria = version.payload?.thesis?.invalidationCriteria ?? []
  return <>
    <p>Latest reviewed version <time dateTime={versionTimestamp(version) ?? undefined}>{timestamp(versionTimestamp(version))}</time>.</p>
    {schedule ? <p>{schedule.due ? 'Review due since' : 'Review by'} <time dateTime={schedule.dueAt}>{timestamp(schedule.dueAt)}</time>
      {' '}under the {schedule.intervalDays}-day planning cadence.</p> : null}
    {showSavedCriteria && Array.isArray(criteria) && criteria.length ? <details><summary>Saved thesis invalidation criteria</summary>
      <ul>{criteria.map(({ key, condition }) => <li key={key ?? condition}>{condition}</li>)}</ul>
    </details> : null}
  </>
}

function ThesisResearchAssessment({ assessment }) {
  if (!assessment) return null
  const groups = [['SUPPORTING', 'Why the business deserves consideration'], ['COUNTERARGUMENT', 'What could go wrong'], ['REVIEW', 'Developments to monitor']]
  return <section aria-label="Evidence-backed thesis assessment" className="filing-evidence-list">
    <p>Deterministic financial analysis and issuer-reported filing disclosures. Competitive durability and future returns remain uncertain.</p>
    {groups.map(([tone, title]) => <section key={tone}><h3>{title}</h3>
      {assessment.financialSignals.filter(signal => signal.tone === tone).map(signal => <article key={signal.key}>
        <strong>{signal.label} · {financialValue(signal.calculation)}</strong><p>{signal.statement}</p>
        {signal.calculation ? <small>{signal.calculation.formula}</small> : null}
        {signal.evidence.map((point, index) => <div key={index}><span>{point.label} · {financialValue(point)} · {point.periodStart ? `${point.periodStart}–` : 'As of '}{point.periodEnd}</span>
          <a href={point.sourceUrl} target="_blank" rel="noreferrer">{point.form} · {point.accessionNumber}</a></div>)}
      </article>)}
      {!assessment.financialSignals.some(signal => signal.tone === tone) ? <p>Insufficient aligned evidence for this conclusion.</p> : null}
    </section>)}
    <details><summary>Business, competition, growth and risk disclosures</summary>
      {assessment.filingTopics.map(topic => <article key={topic.key}><strong>{topic.label}</strong>
        {topic.status === 'ISSUER_REPORTED_CONTEXT' ? <><span>Issuer-reported disclosure · {topic.evidence.section}{topic.bounded ? ' · bounded excerpt' : ''}</span>
          <p>{topic.excerpt}</p><a href={topic.evidence.sourceUrl} target="_blank" rel="noreferrer">{topic.evidence.form} · {topic.evidence.accessionNumber} · {topic.evidence.reportDate}</a></>
          : <p>Insufficient evidence for this topic.</p>}
      </article>)}
    </details>
    <details><summary>Unresolved evidence and assumptions ({assessment.unresolved.length})</summary><ul>{assessment.unresolved.map(item => <li key={item}>{item}</li>)}</ul></details>
  </section>
}

function InvestmentThesisPanel({ thesis, symbol, history = [], historyError, saveError, saveResult, saving, onSaveReview }) {
  const [confirming, setConfirming] = useState(false)
  const [now] = useState(Date.now)
  const latestReviewed = history[0]
  if (!thesis || thesis.status !== 'DRAFT_EVIDENCE_ONLY') {
    return <WorkspacePanel id="investment-thesis" className="symbol-research-panel" title="Investment thesis" subtitle="Long-term · evidence-only draft">
      <p className="research-insufficient" role="status">INSUFFICIENT EVIDENCE — an identity-bound fundamental packet and suitable valuation are required for {symbol}.</p>
      <ThesisResearchAssessment assessment={thesis?.researchAssessment} />
      {latestReviewed ? <section aria-label="Saved thesis"><h3>Saved thesis</h3>
        <p>The following review reflects previously saved evidence.</p>
        <SavedThesisReview version={latestReviewed} now={now} showSavedCriteria />
      </section> : null}
      {historyError ? <p className="research-insufficient" role="alert">Reviewed-version history unavailable — {historyError}</p> : null}
    </WorkspacePanel>
  }
  return <WorkspacePanel id="investment-thesis" className="symbol-research-panel" title="Investment thesis" subtitle="Long-term · evidence-only draft">
    <section className="fundamental-status" aria-label={`Investment thesis ${thesis.status}`}>
      <div><strong>{thesis.issuer.name}</strong><span>{thesis.thesisType.replaceAll('_', ' ')} · created {timestamp(thesis.createdAt)}</span></div>
      <div><strong>{thesis.status.replaceAll('_', ' ')}</strong><span>Owner review required · {history.length ? `${history.length} immutable reviewed version${history.length === 1 ? '' : 's'}` : 'not persisted'}</span></div>
    </section>
    <p className="research-evidence-note">Verified financial facts, deterministic model interpretations and Owner assumptions are labeled separately. Missing qualitative research is not inferred.</p>
    <ThesisResearchAssessment assessment={thesis.researchAssessment} />
    <div className="fundamental-instant-grid" aria-label="Thesis financial facts">{thesis.facts.map((item) => <article key={item.key}>
      <span>{item.label}</span><strong>{financialValue(item)}</strong>
      <small>{item.classification.replaceAll('_', ' ')} · {item.evidence.form} filed {item.evidence.filed}</small>
      <a href={item.evidence.sourceUrl} target="_blank" rel="noreferrer">SEC evidence source</a>
    </article>)}</div>
    <div className="fundamental-table-wrap"><table className="fundamental-table">
      <caption>Interpretations, assumptions and material risks</caption>
      <thead><tr><th>Classification</th><th>Evidence-aware statement</th></tr></thead>
      <tbody>{[...thesis.interpretations, ...thesis.risks].map((item) => <tr key={item.key}><th>{item.classification.replaceAll('_', ' ')}</th><td>{item.statement}</td></tr>)}</tbody>
    </table></div>
    <div className="fundamental-table-wrap"><table className="fundamental-table">
      <caption>Thesis invalidation criteria</caption>
      <thead><tr><th>Condition</th><th>Required response</th></tr></thead>
      <tbody>{thesis.invalidationCriteria.map((item) => <tr key={item.key}><td>{item.condition}</td><td>{item.action}</td></tr>)}</tbody>
    </table></div>
    <details><summary>Missing research ({thesis.missingResearch.length})</summary><ul>{thesis.missingResearch.map((item) => <li key={item}>{item}</li>)}</ul></details>
    <section className="thesis-review" aria-label="Human Save Review">
      <div>
        <strong>Human Save Review</strong>
        <p>Saving records an immutable, tenant-scoped evidence snapshot. It does not approve an investment, create a recommendation, or authorize a trade.</p>
        <SavedThesisReview version={latestReviewed} now={now} />
      </div>
      <button type="button" disabled={saving} onClick={() => setConfirming(true)}>Save Review</button>
    </section>
    {historyError ? <p className="research-insufficient" role="alert">Reviewed-version history unavailable — {historyError}</p> : null}
    {saveError ? <p className="research-insufficient" role="alert">Save Review failed — {saveError}. Review the current evidence before trying again.</p> : null}
    {saveResult ? <p className="research-evidence-note" role="status">{saveResult.idempotent ? 'This reviewed evidence version was already saved.' : 'Immutable reviewed thesis version saved.'} Recommendation and trading authority remain disabled.</p> : null}
    {confirming ? <div className="thesis-review-dialog" role="dialog" aria-modal="true" aria-labelledby="thesis-review-title">
      <h3 id="thesis-review-title">Confirm Human Save Review</h3>
      <p>You reviewed the displayed SEC evidence, deterministic valuation assumptions, risks, invalidation criteria, and missing research. Atlas will regenerate the draft on the server and reject this save if the evidence changed.</p>
      <p><strong>This is not a BUY, SELL, or trading authorization.</strong></p>
      <div>
        <button type="button" disabled={saving} onClick={async () => {
          try {
            await onSaveReview({ reviewFingerprint: thesis.reviewFingerprint, assumptionProfileVersion: thesis.assumptionProfileVersion })
            setConfirming(false)
          } catch {
            setConfirming(false)
          }
        }}>{saving ? 'Saving reviewed version…' : 'Confirm Save Review'}</button>
        <button type="button" disabled={saving} onClick={() => setConfirming(false)}>Cancel</button>
      </div>
    </div> : null}
    <p className="research-boundary"><strong>Authority boundary:</strong> evidence-only draft; AI narrative disabled; recommendation authority disabled; governed trading authority disabled; live broker execution NEVER.</p>
  </WorkspacePanel>
}

function SavedRecommendationEvidence({ evidence }) {
  if (!evidence) return null
  const { decision, sources, issuer } = evidence
  const executionCosts = normalizeLongTermExecutionCosts(evidence.executionCostAssumptions)
  const { price, filing, valuation } = sources ?? {}
  const sizing = decision?.sizing
  const context = decision?.researchContext
  const fundAllocation = decision?.fundAllocation
  const deadline = getLongTermQuoteDeadline(sources)
  const marketTime = Date.parse(price?.asOf)
  const filingUrl = filing?.sourceUrl
  const archiveIssuer = typeof filingUrl === 'string'
    ? /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/(\d+)\/\d{18}\/[\w.-]+\.html?$/i.exec(filingUrl)?.[1] : null
  const filingIdentified = archiveIssuer != null && /^\d{10}$/.test(issuer?.cik ?? '') && Number(archiveIssuer) === Number(issuer.cik)
  const valuationRange = valuation?.intrinsicValueRange
  const quoteDated = price?.source && Number.isFinite(marketTime)
  const hasQuantity = Number.isFinite(sizing?.proposedShareQuantity) && sizing.proposedShareQuantity > 0
  const hasValuation = Number.isFinite(valuationRange?.low) && Number.isFinite(valuationRange?.high)
  const hasFundTarget = Number.isFinite(fundAllocation?.targetPercent)
  const { actionReasons } = decision ?? {}
  const { risks, invalidationCriteria } = context ?? {}
  const hasReasons = Array.isArray(actionReasons) && actionReasons.length > 0
  const hasRisks = Array.isArray(risks) && risks.length > 0
  const hasCriteria = Array.isArray(invalidationCriteria) && invalidationCriteria.length > 0
  if (!quoteDated && deadline == null && !hasQuantity && !hasValuation && !hasFundTarget && !hasReasons && !hasRisks && !hasCriteria
    && !filingIdentified && !executionCosts && !decision?.vtiIssuerExposure) return null

  return <details><summary>Decision-time evidence</summary>
    {quoteDated ? <p>Original quote from {price.source} at{' '}
      <time dateTime={price.asOf}>{timestamp(price.asOf)}</time>.</p> : null}
    {deadline != null ? <p>Original review deadline <time dateTime={new Date(deadline).toISOString()}>{timestamp(new Date(deadline).toISOString())}</time>.</p> : null}
    {hasQuantity ? <p>
      Original proposed quantity {sizing.proposedShareQuantity} shares.
      {Number.isFinite(sizing.limitPriceUsd) && sizing.limitPriceUsd > 0
        ? ` ${sizing.side === 'SELL' ? 'Minimum sale price' : 'Maximum entry price'} ${currency(sizing.limitPriceUsd)}.` : ''}</p> : null}
    {hasValuation ? <p>
      Original valuation estimate {currency(valuationRange.low)} to {currency(valuationRange.high)}.</p> : null}
    {executionCosts ? <p>Modeled execution costs saved with this review. {executionCosts.entryBasisPoints} basis points on entry and{' '}
      {executionCosts.exitBasisPoints} on exit.</p> : null}
    <VtiIssuerExposure exposure={decision?.vtiIssuerExposure} now={Date.parse(evidence.observedAt)} />
    {hasFundTarget ? <p>Original reviewed VTI target {percent(fundAllocation.targetPercent)}.
      {Number.isFinite(fundAllocation.currentPercent) ? ` Direct allocation at review ${percent(fundAllocation.currentPercent)}.` : ''}</p> : null}
    {hasReasons ? <><strong>Why Atlas made this recommendation</strong>
      <ul>{actionReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></> : null}
    {hasRisks ? <><strong>Risks at the time of review</strong>
      <ul>{risks.map((risk) => <li key={risk}>{risk}</li>)}</ul></> : null}
    {hasCriteria ? <><strong>What could invalidate the thesis</strong>
      <ul>{invalidationCriteria.map(({ key, condition, action }) => <li key={key}>{condition} {action}</li>)}</ul></> : null}
    {filingIdentified ? <p><a href={filingUrl} target="_blank" rel="noreferrer">SEC filing used in the review</a></p> : null}
  </details>
}

const ACTION_COVERAGE_REASONS = {
  INVALID_OR_CONFLICTING_CORPORATE_ACTION_EVIDENCE: 'The available corporate-action evidence is invalid, contradictory, or unresolved.',
  COMPLETE_SHARE_BASIS_COVERAGE_REQUIRED: 'The source does not establish a comparable share basis across this interval.',
  COMPLETE_DISTRIBUTION_COVERAGE_REQUIRED: 'The source does not establish complete distribution coverage across this interval.',
  QUOTE_BASIS_INCOMPATIBLE: 'The two prices and the corporate-action ledger use incompatible adjustment bases.',
  FRACTIONAL_ENTITLEMENT_UNRESOLVED: 'Fractional-share entitlement is unresolved.',
}

function CorporateActionCoverage({ label, review }) {
  if (!review) return null
  const evidence = review.evidence ?? review
  return <div>
    {evidence.coverage ? <p>{label} coverage · Share basis {evidence.coverage.shareBasis.toLowerCase()} · Cash distributions {evidence.coverage.cashDistributions.toLowerCase()}.
      {evidence.coveredFrom && evidence.coveredThrough ? ` Verified interval ${timestamp(evidence.coveredFrom)} through ${timestamp(evidence.coveredThrough)}.` : ' Complete interval coverage has not been established.'}</p> : null}
    {review.reason && ACTION_COVERAGE_REASONS[review.reason] ? <p>{ACTION_COVERAGE_REASONS[review.reason]}</p> : null}
    {evidence.events?.length ? <ul aria-label={`${label} corporate actions`}>{evidence.events.map(event => <li key={event.id}>
      {event.kind === 'SPLIT' ? `${event.numerator && event.denominator ? `${event.numerator}-for-${event.denominator}` : `${event.value}×`} split`
        : `${event.distributionType === 'SPECIAL' ? 'Special cash distribution' : 'Cash distribution'} · ${currency(event.value)} per share`}
      {' · '}{event.tradingDate ?? event.exDate ?? timestamp(event.effectiveAt)}
      {event.paymentDate ? ` · Paid or payable ${event.paymentDate}` : ''}
      {event.revision?.status === 'CORRECTED' ? ' · Corrected disclosure' : ''}
      {event.sourceUrl ? <> · <a href={event.sourceUrl} target="_blank" rel="noreferrer">{event.source}</a></> : null}
      {event.dateSourceUrl ? <> · <a href={event.dateSourceUrl} target="_blank" rel="noreferrer">Ex-date confirmation</a></> : null}
    </li>)}</ul> : null}
  </div>
}

export function ForwardPriceObservations({ symbol, record, researchOnly = false }) {
  const [observations, setObservations] = useState(null)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState(null)
  const inFlight = useRef(false)
  const benchmark = record.payload?.evidence?.benchmark
  const reference = record.payload?.evidence?.sources?.price
  const summary = useMemo(() => summarizeLongTermForwardPrices(record, observations), [record, observations])
  const { cashInclusive } = summary

  async function requestObservation(capture) {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    setNotice(null)
    try {
      const identity = { symbol, recordId: record.id }
      if (capture) {
        const result = await (researchOnly ? workspaceApiClient.captureResearchObservation(identity) : workspaceApiClient.captureLongTermForwardObservation(identity))
        if (result.savedObservation) {
          setObservations((previous) => [result.savedObservation, ...(previous ?? []).filter((item) => item.id !== result.savedObservation.id)])
          setNotice(result.idempotent ? 'An observation for this date is already saved.' : researchOnly ? 'Research observation saved.' : 'Forward price observation saved.')
        } else setNotice('A later, fresh source quote is required. Capture becomes eligible at least 24 hours after the original quote.')
      } else setObservations(await (researchOnly ? workspaceApiClient.getResearchObservations(identity) : workspaceApiClient.getLongTermForwardObservations(identity)))
    } catch (error) {
      setNotice(error?.message ?? 'Forward price observations are unavailable.')
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }

  return <details><summary>{researchOnly ? 'Forward research observations' : 'Forward price observations'}</summary>
    <p>{benchmark?.status === 'NOT_APPLICABLE_SELF_COMPARISON' ? 'This review tracks absolute VTI price movement.'
      : benchmark?.mark ? `VTI baseline: ${currency(benchmark.mark.value)} at ${timestamp(benchmark.mark.asOf)}.` : 'VTI baseline unavailable for this review.'}
      {' '}Price comparisons require a verified common share basis. Cash distributions and execution costs are shown separately when supported.</p>
    {reference ? <p>Original {symbol} reference {currency(reference.value)} at {timestamp(reference.asOf)} · {reference.source}.</p> : null}
    <button type="button" disabled={pending} onClick={() => requestObservation(false)}>Load observations</button>{' '}
    <button type="button" disabled={pending} onClick={() => requestObservation(true)}>{researchOnly ? 'Confirm & capture research observation' : 'Capture price observation'}</button>
    {notice ? <p role="status">{notice}</p> : null}
    {observations?.length === 0 ? <p>No forward observations are saved.</p> : null}
    {summary.status === 'SAMPLED' ? <div aria-label="Sampled price performance">
      <p>Qualified price observations {summary.targetCount} · aligned VTI comparisons {summary.comparisonCount}.
        {summary.excludedCount ? ` Excluded ${summary.excludedCount} unverifiable or duplicate observations.` : ''}</p>
      <p>Latest {symbol} mark as of {timestamp(summary.latest.asOf)}. {summary.latest.targetReturnPercent == null ? 'Price return unavailable until the share basis can be verified.' : `Split-comparable price move ${percent(summary.latest.targetReturnPercent)}.`}
        {benchmark?.status === 'NOT_APPLICABLE_SELF_COMPARISON' ? '' : summary.latest.relativeReturnPoints == null ? ' VTI comparison unavailable for this observation.'
          : ` Difference from VTI ${summary.latest.relativeReturnPoints.toFixed(2)} percentage points.`}</p>
      {cashInclusive ? <><p>Latest {symbol} cash-inclusive return {percent(cashInclusive.targetReturnPercent)} before costs.
        {cashInclusive.benchmarkReturnPercent != null ? ` VTI cash-inclusive return ${percent(cashInclusive.benchmarkReturnPercent)}. Difference from VTI ${cashInclusive.relativeReturnPoints.toFixed(2)} percentage points.` : ''}</p>
        {cashInclusive.executionCostScenario ? <p>Hypothetical return after modeled costs {percent(cashInclusive.executionCostScenario.targetReturnPercent)}.
          {cashInclusive.executionCostScenario.relativeReturnPoints != null
            ? ` VTI after the same costs ${percent(cashInclusive.executionCostScenario.benchmarkReturnPercent)}. Difference ${cashInclusive.executionCostScenario.relativeReturnPoints.toFixed(2)} percentage points.` : ''}
          {' '}Assumed {cashInclusive.executionCostScenario.entryBasisPoints} basis points on entry and {cashInclusive.executionCostScenario.exitBasisPoints} on exit.
          {' '}{cashInclusive.executionCostScenario.assumptionTiming === 'SAVE_REVIEW'
            ? 'Assumptions recorded at Save Review.' : 'Historical scenario recorded at forward observation.'}</p> : null}
        <p>{cashInclusive.sampledDrawdownPercent == null ? 'Cash-inclusive drawdown requires at least two observations with consistent split and distribution evidence.'
          : `Sampled cash-inclusive drawdown ${percent(cashInclusive.sampledDrawdownPercent)} across the saved observations.`}</p></>
        : null}
      <p>{summary.sampledDrawdownPercent == null ? 'Sampled drawdown requires at least two forward marks with comparable price bases.'
        : `Sampled drawdown from split-comparable prices ${percent(summary.sampledDrawdownPercent)}.`}</p>
    </div> : observations?.length ? <p>Available records are insufficient for a verified price summary.</p> : null}
    {researchOnly && observations ? <ResearchObservationHistory record={record} observations={observations} /> : null}
    {summary.waitComparison ? <section aria-label="WAIT comparison with cash">
      <h4>WAIT comparison with cash</h4>
      <p>As of {timestamp(summary.waitComparison.asOf)}, the difference between a hypothetical purchase at the reviewed quote and holding cash was{' '}
        <strong>{summary.waitComparison.investmentMinusCashPoints.toFixed(2)} percentage points</strong> (purchase minus cash).</p>
      {summary.waitComparison.netInvestmentMinusCashPoints != null ? <p>After modeled execution costs, hypothetical purchase minus cash was{' '}
        <strong>{summary.waitComparison.netInvestmentMinusCashPoints.toFixed(2)} percentage points</strong>.</p> : null}
      <p>Assumes {summary.waitComparison.cashReturnPercent}% interest on cash. The before-cost comparison excludes taxes and execution costs. {summary.waitComparison.basis === 'CASH_INCLUSIVE'
        ? 'Includes verified splits and distributions held in cash.' : 'Uses split-comparable price movement and excludes distributions.'}</p>
    </section> : null}
    {summary.samples.length ? <ul>{[...summary.samples].reverse().map((observation) => {
      const asOf = observation.marks.target.asOf
      const target = observation.performance?.target
      const benchmarkResult = observation.performance?.benchmark
      return <li key={asOf}>{timestamp(asOf)} · {symbol} observed {currency(observation.marks.target.value)} · Price return {percent(observation.targetReturnPercent)}
        {benchmark?.status === 'NOT_APPLICABLE_SELF_COMPARISON' ? '' : observation.benchmarkReturnPercent == null ? ' · VTI comparison unavailable'
          : ` · VTI ${percent(observation.benchmarkReturnPercent)} · difference ${observation.relativeReturnPoints.toFixed(2)} percentage points`}
        {observation.performance?.target ? <div>
          <p>Split-adjusted price return {percent(target.priceReturnPercent)} · Cash-inclusive return {percent(target.totalReturnPercent)} before costs.</p>
          {Number.isFinite(target.distributionsPerInitialShare) ? <p>Qualified distributions {currency(target.distributionsPerInitialShare)} per original share.
            {target.unpaidDistributionsPerInitialShare > 0 ? ` Includes ${currency(target.unpaidDistributionsPerInitialShare)} per original share earned but not confirmed paid at the observation.` : ''}</p> : null}
          {Number.isFinite(target.reinvestedReturnPercent) ? <p>Hypothetical dividend-reinvested return {percent(target.reinvestedReturnPercent)}. Uses documented payment-date trade prices and fractional shares before costs.</p>
            : target.reinvestmentReason === 'DOCUMENTED_REINVESTMENT_REQUIRED' ? <p>Dividend-reinvested return requires documented payment-date prices and fractional-share treatment.</p> : null}
          {Number.isFinite(benchmarkResult?.totalReturnPercent) ? <p>VTI cash-inclusive return {percent(benchmarkResult.totalReturnPercent)} before costs.</p> : null}
          {Number.isFinite(observation.performance.reinvestedRelativePoints) ? <p>Hypothetical dividend-reinvested difference from VTI {observation.performance.reinvestedRelativePoints.toFixed(2)} percentage points.</p> : null}
          {observation.performance.target.netScenarioPercent != null ? <p>Hypothetical return after proportional execution costs {percent(observation.performance.target.netScenarioPercent)}.
            {' '}Assumed costs {observation.performance.costs.entryBasisPoints} basis points on entry and {observation.performance.costs.exitBasisPoints} on exit.</p> : null}
          <p>Corporate-action evidence {target.evidence.source} · {target.evidence.reference}.</p>
        </div> : <p>Cash-inclusive return unavailable. Complete corporate-action evidence is required.</p>}
        <CorporateActionCoverage label={symbol} review={observation.corporateActionEvidence?.target} />
        <CorporateActionCoverage label="VTI" review={observation.corporateActionEvidence?.benchmark} />
      </li>
    })}</ul> : null}
  </details>
}

function ResearchObservationHistory({ record, observations }) {
  const horizons = summarizeResearchHorizons(record, observations)
  return <section aria-label="Research observation history">
    <h4>Observation horizons</h4>
    <p>First available qualifying mark at or after each horizon, from up to 370 latest saved observations. No interpolation or inferred historical prices.</p>
    <ul>{horizons.map(horizon => <li key={horizon.days}>{horizon.days} days · {horizon.asOf
      ? <>Observed at {horizon.elapsedDays} days: comparable price move {percent(horizon.targetReturnPercent)} · VTI price move {percent(horizon.benchmarkReturnPercent)}
        {horizon.totalReturnPercent == null ? ' · Cash-inclusive return unavailable' : ` · Cash-inclusive return ${percent(horizon.totalReturnPercent)} · VTI cash-inclusive ${percent(horizon.benchmarkTotalReturnPercent)}`}
        {horizon.comparisonOutcome ? <strong> · {horizon.comparisonBasis==='CASH_INCLUSIVE'?'Cash-inclusive':'Price-only'} observation {horizon.comparisonOutcome==='ABOVE_BENCHMARK'?'above':horizon.comparisonOutcome==='BELOW_BENCHMARK'?'below':'matching'} VTI.</strong> : null}</>
      : 'Insufficient observations'}</li>)}</ul>
    <p>Observations are research samples. Investment effectiveness requires broader forward evidence.</p>
    <h4>Financial and thesis observations</h4>
    {observations.map(row => {
      const observation = row.payload?.observation
      const snapshot = observation?.research
      if (!snapshot) return null
      const changes = observation.changes
      return <details key={row.id}><summary>{timestamp(observation.observedAt)} · {snapshot.stage.replaceAll('_', ' ')}</summary>
        <p>Evidence period {snapshot.asOf ?? 'unavailable'} · retrieved {timestamp(snapshot.retrievedAt)} · {snapshot.freshness}</p>
        {snapshot.sourceUrl ? <a href={snapshot.sourceUrl} target="_blank" rel="noreferrer">Financial source</a> : null}
        <InvestmentScreenEvidence candidate={snapshot} />
        {snapshot.reasons.map(reason => <p key={reason}>{reason}</p>)}
        {changes?.financialChanges?.length ? <ul>{changes.financialChanges.map(change => <li key={change.metric}>
          {change.metric} · {change.direction.toLowerCase()} · {change.previous.value.toFixed(2)} to {change.current.value.toFixed(2)} {change.current.unit}
          {' '}<a href={change.previous.sourceUrl}>Earlier evidence</a>{' · '}<a href={change.current.sourceUrl}>Current evidence</a>
        </li>)}</ul> : <p>No material comparable financial change established from the saved observations.</p>}
        {changes?.valuationChange ? <p>Comparable modeled base value changed from {currency(changes.valuationChange.previous.range.base)} to {currency(changes.valuationChange.current.range.base)} per share.</p> : null}
        {changes?.valuationStatusChanged ? <p>Valuation qualification changed: {snapshot.valuationStatus}.</p> : null}
        {changes?.thesisChange ? <p>Human-reviewed thesis version changed on {timestamp(changes.thesisChange.current.reviewedAt)}.</p> : <p>No later reviewed thesis change established.</p>}
      </details>
    })}
  </section>
}

export function ResearchObservationPanel({ symbol }) {
  const [record, setRecord] = useState(null)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState(null)
  const inFlight = useRef(false)
  const evidence = record?.payload?.evidence
  async function access(start, requireAlignedBenchmark = false) {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    try {
      const saved = start ? (await (requireAlignedBenchmark
        ? workspaceApiClient.startResearchObservation(symbol, { requireAlignedBenchmark: true })
        : workspaceApiClient.startResearchObservation(symbol))).savedRecord
        : (await workspaceApiClient.getResearchObservationRecords(symbol))[0]
      setRecord(saved ?? null)
      setNotice(saved ? (start ? 'Original research baseline saved or already exists.' : null) : 'No research baseline saved yet.')
    } catch (error) {
      setNotice(error?.message ?? 'Research observations are unavailable.')
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }
  const registered = DISCOVERY_CYCLE_TARGETS.some(target => target.symbol === symbol && symbol !== 'SPCX')
  return <WorkspacePanel title="Investment performance observation" subtitle="Research only · no account inputs">
    <p>Track this issuer from a human-confirmed, fresh research-qualified baseline. Manual capture may request market data within existing provider limits. The original evidence and any qualifying reference price are retained. Observed price returns are separate from hypothetical recommendations and actual portfolio performance.</p>
    <button type="button" disabled={pending} onClick={() => access(false)}>Load research baseline</button>{' '}
    <button type="button" disabled={pending || Boolean(record) || !registered} onClick={() => access(true)}>Confirm & start research observation</button>
    {registered && symbol !== 'VTI' ? <>
      <p>For comparative performance, capture both the company and VTI in the same fresh quote window. A comparative reference is saved only when both qualify. Existing references are immutable.</p>
      <button type="button" disabled={pending || Boolean(record)} onClick={() => access(true, true)}>Confirm & start VTI comparison</button>
    </> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {!registered ? <p>New baselines are unavailable for this issuer. Previously saved research can still be loaded.</p> : null}
    {evidence ? <>
      <p>Original observation {timestamp(evidence.observedAt)} · {evidence.research.stage.replaceAll('_', ' ')} · financial period {evidence.research.asOf}.</p>
      <p>Source retrieved {timestamp(evidence.research.retrievedAt)} · original freshness {evidence.research.freshness} · evidence deadline {timestamp(evidence.research.expiresAt)}.</p>
      {evidence.research.sourceUrl ? <a href={evidence.research.sourceUrl} target="_blank" rel="noreferrer">Original research evidence</a> : null}
      <p>{evidence.sources.price ? 'Reference price ' + currency(evidence.sources.price.value) + ' · ' + evidence.sources.price.source + ' · ' + timestamp(evidence.sources.price.asOf)
        : 'No qualifying reference price was captured. Price performance remains unavailable for this baseline.'}</p>
      {evidence.benchmark?.status === 'CAPTURED_AT_SAVE_REVIEW' && evidence.benchmark.mark ? <p>VTI reference {currency(evidence.benchmark.mark.value)} · {evidence.benchmark.mark.source} · {timestamp(evidence.benchmark.mark.asOf)}.</p> : null}
      {evidence.research.valuationSummary ? <p>Original modeled bear/base/bull {currency(evidence.research.valuationSummary.range.low)} / {currency(evidence.research.valuationSummary.range.base)} / {currency(evidence.research.valuationSummary.range.high)} per share · {evidence.research.valuationSummary.assumptionProfileVersion}.</p> : <p>Original valuation unavailable.</p>}
      <InvestmentScreenEvidence candidate={evidence.research} />
      <ForwardPriceObservations key={record.id} symbol={symbol} record={record} researchOnly />
    </> : null}
  </WorkspacePanel>
}

export function LongTermDecisionPanel({ symbol }) {
  const [decision, setDecision] = useState(null)
  const [history, setHistory] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const [saveStatus, setSaveStatus] = useState(null)
  const [historyStatus, setHistoryStatus] = useState('idle')
  const [checkedAt, setCheckedAt] = useState(Date.now)
  const requestPending = useRef(false)
  const busy = loading || historyStatus === 'loading'
  const deadline = getLongTermQuoteDeadline(decision)
  const comparisonDeadline = decision?.valuationComparison ? Math.min(Date.parse(decision.price?.expiresAt), Date.parse(decision.researchExpiresAt)) : NaN
  const disclosureDeadline = Date.parse(decision?.vtiIssuerExposure?.expiresAt)
  const deadlines = [deadline, disclosureDeadline, comparisonDeadline].filter(value => Number.isFinite(value) && value >= checkedAt)
  const nextExpiry = deadlines.length ? Math.min(...deadlines) : null
  const exposureCurrent = disclosureDeadline >= checkedAt
  const reviewEligible = decision?.recommendationReview?.eligibility === 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW'
  const hasQuoteTerms = Boolean(decision?.price || decision?.sizing?.status === 'OWNER_REPORTED_CONTEXT' || reviewEligible)
  const quoteExpired = hasQuoteTerms && (deadline == null || checkedAt > deadline)
  const canReview = reviewEligible && !quoteExpired
  useEffect(() => {
    if (nextExpiry == null || checkedAt > nextExpiry) return
    const timer = setTimeout(() => {
      setCheckedAt(Math.max(Date.now(), nextExpiry + 1))
    }, Math.max(0, nextExpiry - Math.max(Date.now(), checkedAt) + 1))
    return () => clearTimeout(timer)
  }, [checkedAt, nextExpiry])
  const readHistory = async () => {
    setHistoryStatus('loading')
    try {
      setHistory(await workspaceApiClient.getLongTermRecommendationRecords(symbol))
      setHistoryStatus('available')
    } catch {
      setHistoryStatus('unavailable')
    }
  }
  const loadHistory = async () => {
    if (requestPending.current) return
    requestPending.current = true
    try {
      await readHistory()
    } finally {
      requestPending.current = false
    }
  }
  const evaluate = async () => {
    if (requestPending.current) return
    requestPending.current = true
    setLoading(true)
    setError(null)
    setDecision(null)
    setSaveStatus(null)
    setConfirming(false)
    const [evaluation] = await Promise.allSettled([
      workspaceApiClient.getLongTermDecisionIntelligence(symbol), readHistory(),
    ])
    if (evaluation.status === 'fulfilled') {
      setCheckedAt(Math.max(Date.now(), Date.parse(evaluation.value?.generatedAt) || 0))
      setDecision(evaluation.value)
    }
    else setError(evaluation.reason?.message ?? 'Long-term Decision Intelligence is unavailable')
    requestPending.current = false
    setLoading(false)
  }
  const saveReview = async () => {
    if (requestPending.current || !confirming) return
    if (!canReview || Date.now() > deadline) {
      const attemptedAt = Date.now()
      setCheckedAt((previous) => Math.max(previous, attemptedAt))
      setConfirming(false)
      return
    }
    requestPending.current = true
    setLoading(true)
    setConfirming(false)
    setError(null)
    setSaveStatus(null)
    try {
      const result = await workspaceApiClient.saveLongTermRecommendationRecord({ symbol, expectedReviewFingerprint: decision.recommendationReview.reviewFingerprint })
      setSaveStatus(result.idempotent ? 'This recommendation evidence was already saved.' : 'Immutable recommendation evidence saved for simulated evaluation.')
      if (result.savedRecord) setHistory((records) => [result.savedRecord, ...records.filter((record) => record.id !== result.savedRecord.id)])
    } catch (cause) {
      if (['long_term_recommendation_review_stale', 'long_term_recommendation_ineligible'].includes(cause?.code)) setDecision(null)
      setError(cause?.message ?? 'Recommendation Save Review failed')
    } finally {
      requestPending.current = false
      setLoading(false)
    }
  }
  return <WorkspacePanel id="long-term-decision-intelligence" className="symbol-research-panel" title="Long-term Decision Intelligence" subtitle="Server-owned evidence · Human Save Review">
    <p className="research-evidence-note">Atlas evaluates current evidence on demand. Save Review confirms the displayed decision fingerprint.</p>
    {!decision ? <button type="button" disabled={busy} onClick={evaluate}>{loading ? 'Evaluating current evidence…' : 'Evaluate long-term evidence'}</button> : null}
    {error ? <p className="research-insufficient" role="alert">UNAVAILABLE — {error}</p> : null}
    {decision ? <>
      <section className="fundamental-status" aria-label={`Long-term recommendation ${decision.recommendation}`}>
        <div><strong>{decision.recommendation.replaceAll('_', ' ')}</strong>
          <span>{quoteExpired ? 'PREVIOUS EVALUATION' : decision.recommendationEligibility.replaceAll('_', ' ')}</span></div>
        <div><strong>{decision.evidenceQuality.completeness} evidence gates</strong><span>{decision.evidenceQuality.consistency} · {decision.evidenceQuality.freshness}</span></div>
      </section>
      {quoteExpired ? <p role="status">Required evidence expired or lacks a valid deadline. Refresh the evaluation for current proposal terms and Save Review.</p> : null}
      {decision.price ? <p>{quoteExpired ? 'Evaluated price' : 'Identified price'} <strong>{currency(decision.price.value)}</strong> · {decision.price.source} · {timestamp(decision.price.asOf)}.
        {deadline == null ? '' : ` Review terms expire ${timestamp(new Date(deadline).toISOString())}.`}</p> : null}
      {decision.portfolioPricing && !quoteExpired ? <div>
        <p>Other holdings used for direct allocation</p>
        <ul>{(decision.portfolioPricing.positions ?? [decision.portfolioPricing]).map(({ mark, marketValueUsd }) => <li key={mark.symbol}>
          <strong>{mark.symbol}</strong>{' · '}{currency(marketValueUsd)} at {currency(mark.value)} per share · {mark.source}
          {' · '}{timestamp(mark.asOf)}.</li>)}</ul>
        {exposureCurrent ? null : <p>Fund holdings and indirect issuer exposure are unavailable in this calculation.</p>}
      </div> : null}
      {decision.issuerExposure && !quoteExpired ? <section aria-label="Combined issuer exposure">
        {[['Before', decision.issuerExposure.before], ['Evaluated allocation', decision.issuerExposure.after]].map(([label, exposure]) => exposure ? <div key={label}>
          <p>{label} · direct {percent(exposure.directPercent)} · known indirect {percent(exposure.knownIndirectPercent)} · combined disclosed {percent(exposure.combinedDisclosedPercent)} · unresolved {percent(exposure.unresolvedPercent)} of the portfolio.</p>
          {exposure.disclosures.map(disclosure => <p key={disclosure.symbol}>{disclosure.symbol} holdings {disclosure.asOfDate ?? 'date unavailable'} · {disclosure.freshness.toLowerCase()} · {disclosure.sourceUrl ? <a href={disclosure.sourceUrl}>Fund disclosure</a> : 'source unavailable'}.</p>)}
        </div> : null)}
        {decision.issuerExposure.limitPercent != null ? <p>Owner limit {percent(decision.issuerExposure.limitPercent)} · {decision.issuerExposure.limitStatus.replaceAll('_', ' ').toLowerCase()}.</p> : null}
      </section> : null}
      {decision.valuation ? <p>Modeled bear, base and bull values <strong>{currency(decision.valuation.intrinsicValueRange.low)} / {currency(decision.valuation.intrinsicValueRange.base)} / {currency(decision.valuation.intrinsicValueRange.high)}</strong> per share. Model estimate, not a market fact.</p> : null}
      {decision.valuationComparison && checkedAt <= comparisonDeadline ? <section aria-label="Portfolio-independent valuation comparison">
        <p><strong>{decision.valuationComparison.classification === 'ABOVE_ALL_MODELED_SCENARIOS' ? 'Current price exceeds all modeled valuation scenarios.'
          : decision.valuationComparison.classification === 'BELOW_ALL_MODELED_SCENARIOS' ? 'Current price is below all modeled valuation scenarios.' : 'Current price is within the modeled valuation range.'}</strong></p>
        <p>Margin of safety (bear / base / bull) {percent(decision.valuationComparison.bear.marginOfSafetyPercent)} / <strong>{percent(decision.valuationComparison.base.marginOfSafetyPercent)}</strong> / {percent(decision.valuationComparison.bull.marginOfSafetyPercent)}.</p>
        <p>Base implied upside or downside {percent(decision.valuationComparison.base.impliedUpsidePercent)}. Conditional valuation reference {currency(decision.valuationComparison.policyEntryReferenceUsd)} at the policy's {percent(decision.valuationComparison.policyMarginOfSafetyPercent)} margin of safety.</p>
        <p>Research estimate only. Personalized eligibility and sizing depend on the evidence gates below.</p>
      </section> : decision.valuation ? <p>Current price-relative valuation comparison unavailable. Qualifying valuation and fresh price evidence are required.</p> : null}
      {decision.fundAllocation ? <p>Reviewed VTI target <strong>{percent(decision.fundAllocation.targetPercent)}</strong> · direct allocation{' '}
        <strong>{decision.fundAllocation.currentPercent == null || quoteExpired ? 'unavailable' : percent(decision.fundAllocation.currentPercent)}</strong>.
        {' '}<a href={decision.fundAllocation.indexSourceUrl} target="_blank" rel="noreferrer">{decision.fundAllocation.indexName}</a>
        {' · '}<a href={decision.fundAllocation.feeSourceUrl} target="_blank" rel="noreferrer">{percent(decision.fundAllocation.expensePercent)} annual expense ratio</a>
        {' · '}<a href={decision.fundAllocation.holdingsSourceUrl} target="_blank" rel="noreferrer">Holdings as of {decision.fundAllocation.holdingsAsOfDate}</a>.</p> : null}
      {decision.marginOfSafetyPercent != null && !decision.valuationComparison && !quoteExpired ? <p>Base-value margin of safety: <strong>{percent(decision.marginOfSafetyPercent)}</strong> · policy {decision.actionPolicy?.version ?? 'unavailable'}.</p> : null}
      {decision.actionReasons?.length ? <div className="decision-blockers"><strong>Deterministic action reasons</strong><ul>{decision.actionReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></div> : null}
      {decision.businessResearch ? <details><summary>Business and financial quality · source-linked research</summary>
        <ThesisResearchAssessment assessment={decision.businessResearch} />
      </details> : null}
      {decision.thesisExit ? <details open><summary>Reviewed thesis exit evidence</summary>
        <p>Thesis reviewed {timestamp(decision.thesisExit.reviewedAt)}.</p>
        <ul>{decision.thesisExit.evidence.map((item) => <li key={`${item.measure}-${item.end}`}>
          {item.measure} · fiscal year ended {item.end} · {currency(item.value)} · <a href={item.sourceUrl} target="_blank" rel="noreferrer">SEC evidence</a>
        </li>)}</ul>
      </details> : null}
      {decision.researchContext ? <details><summary>Supporting evidence and risks</summary>
        {decision.researchContext.facts?.length ? <ul>{decision.researchContext.facts.map((fact) => <li key={fact.label}>
          {fact.label} · {financialValue(fact)} · <a href={fact.evidence.sourceUrl} target="_blank" rel="noreferrer">{fact.evidence.form} evidence</a>
        </li>)}</ul> : null}
        {decision.researchContext.risks?.length ? <ul>{decision.researchContext.risks.map((risk) => <li key={risk}>{risk}</li>)}</ul> : null}
        {decision.researchContext.invalidationCriteria?.length ? <ul>{decision.researchContext.invalidationCriteria.map((item) => <li key={item.key}>{item.condition} {item.action}</li>)}</ul> : null}
        {decision.researchContext.gaps?.length ? <p>Open research: {decision.researchContext.gaps.join(' · ')}.</p> : null}
      </details> : null}
      {decision.missingEvidence.length ? <div className="decision-blockers"><strong>Blocking evidence</strong><ul>{decision.missingEvidence.map((item) => <li key={item.key}>{item.key.replaceAll('_', ' ')} — {item.reason}</li>)}</ul></div> : null}
      {!quoteExpired ? <p>Position sizing: <strong>{decision.sizing.status}</strong> · {decision.sizing.proposedAmountUsd == null ? 'amount unavailable' : `${currency(decision.sizing.proposedAmountUsd)} ${decision.sizing.side === 'SELL' ? 'estimated gross proceeds' : 'proposed'}`}
        {' · '}{decision.sizing.proposedShareQuantity == null ? 'shares unavailable' : `${decision.sizing.proposedShareQuantity} ${Number.isInteger(decision.sizing.proposedShareQuantity) ? 'whole' : 'fractional'} shares`}
        {decision.sizing.allocationImpactPercent == null ? '' : ` · ${percent(decision.sizing.allocationImpactPercent)} of Owner-reported cash`}
        {' · '}{decision.sizing.classification ?? decision.sizing.reason}.</p> : null}
      {!quoteExpired && decision.sizing.manualOrderAssumptions ? <p>
        {decision.sizing.manualOrderAssumptions.fractionalSharesAssumed
          ? `Fractional-share planning uses your reported eligibility, up to ${decision.sizing.manualOrderAssumptions.quantityPrecision} decimal places and a ${currency(decision.sizing.manualOrderAssumptions.fractionalMinimumOrderUsd)} minimum.`
          : 'Whole-share planning applies for this symbol because fractional eligibility is unconfirmed.'}
        {' '}<a href={decision.sizing.manualOrderAssumptions.sourceUrl} target="_blank" rel="noreferrer">Fidelity’s published rules</a>
      </p> : null}
      {!quoteExpired && decision.price && decision.sizing.proposedAmountUsd != null ? <p>
        {decision.recommendation === 'SELL' ? 'Proposed manual exit' : decision.sizing.side === 'SELL' ? 'Proposed manual reduction' : 'Proposed manual entry'} at the identified price of <strong>{currency(decision.price.value)}</strong>.
        {decision.sizing.limitPriceUsd != null ? ` ${decision.sizing.side === 'SELL' ? 'Minimum reduction price' : 'Maximum entry price'} ${currency(decision.sizing.limitPriceUsd)}.` : ''}
        {decision.sizing.beforeIssuerAllocationPercent != null ? ` Estimated direct issuer allocation at the identified price: ${percent(decision.sizing.beforeIssuerAllocationPercent)} → ${percent(decision.sizing.afterIssuerAllocationPercent)}.` : ''}
        {' Review and execute manually through Fidelity.'}</p> : null}
      {!quoteExpired ? <VtiIssuerExposure exposure={decision.vtiIssuerExposure} now={checkedAt} /> : null}
      <section className="thesis-review" aria-label="Recommendation Human Save Review"><div><strong>Recommendation Human Save Review</strong>
        <p>Save the immutable decision-time evidence for later simulated performance evaluation. This does not record an actual Fidelity investment.</p>
        {historyStatus === 'available' ? <small>{history.length} saved recommendation record{history.length === 1 ? '' : 's'} for {symbol}.</small> : null}</div>
        <button type="button" disabled={busy || !canReview} onClick={() => setConfirming(true)}>Save Recommendation Review</button>
      </section>
      {saveStatus ? <p role="status">{saveStatus}</p> : null}
      {confirming && canReview ? <div className="thesis-review-dialog" role="dialog" aria-modal="true" aria-labelledby="recommendation-review-title">
        <h3 id="recommendation-review-title">Confirm Recommendation Save Review</h3>
        <p>You reviewed the current price, {decision.fundAllocation ? 'target allocation' : 'valuation'}, evidence quality, proposed amount and shares, risks and missing evidence. Atlas will regenerate and reject changed evidence.</p>
        <p><strong>This does not place an order or record an actual Owner investment.</strong></p>
        <div><button type="button" onClick={saveReview}>Confirm Save Review</button><button type="button" onClick={() => setConfirming(false)}>Cancel</button></div>
      </div> : null}
      <p className="research-boundary"><strong>Authority boundary:</strong> deterministic eligibility only; AI override disabled; human review required; recommendation authority disabled; no broker connected; live broker execution NEVER.</p>
      <button type="button" disabled={busy || (confirming && canReview)} onClick={evaluate}>{loading ? 'Saving recommendation review…' : 'Refresh long-term evidence'}</button>
    </> : null}
    <details><summary>Saved recommendations for {symbol}</summary>
      <button type="button" disabled={busy || (confirming && canReview)} onClick={loadHistory}>
        {historyStatus === 'loading' ? 'Loading saved reviews…' : historyStatus === 'available' ? 'Refresh saved reviews' : 'Load saved reviews'}
      </button>
      {historyStatus === 'unavailable' ? <p role="status">Recommendation history is unavailable. Try loading saved reviews again.</p> : null}
      {historyStatus === 'available' && !history.length ? <p role="status">No saved recommendation reviews for {symbol}.</p> : null}
      {history.length ? <ul>{history.map((record) => <li key={record.id}><strong>{record.payload?.evidence?.decision?.recommendation ?? 'Unavailable'}</strong>
        {' · '}{timestamp(record.payload?.reviewedAt ?? record.created_at)} · Identified price {currency(record.payload?.evidence?.sources?.price?.value)}
        {record.payload?.evidence?.decision?.sizing?.proposedAmountUsd != null ? ` · ${currency(record.payload.evidence.decision.sizing.proposedAmountUsd)} proposed` : ''}
        <SavedRecommendationEvidence evidence={record.payload?.evidence} />
        <ForwardPriceObservations symbol={symbol} record={record} /></li>)}</ul> : null}
    </details>
  </WorkspacePanel>
}

export default function SymbolResearchWorkspace({
  symbol,
  initialQuote = null,
  initialOverview = null,
  initialScanner = null,
  initialFundamentalEvidence = null,
  initialFilingDocumentEvidence = null,
  initialQuarterlyFilingDocumentEvidence = null,
  initialInvestmentThesisHistory = [],
  autoLoad = true,
  includeMarketResearch = true,
}) {
  const [timeframe, setTimeframe] = useState('3M')
  const [marketRequested, setMarketRequested] = useState(includeMarketResearch)
  const fund = getFundResearchEvidence(symbol)
  const annualResearchOnly = getFundamentalIssuerRecord(symbol)?.supportState === FUNDAMENTAL_SUPPORT_STATES.ANNUAL_RESEARCH_SUPPORTED
  const research = useSymbolResearch({ symbol, initialOverview, initialQuote, initialScanner, initialFundamentalEvidence, initialFilingDocumentEvidence, initialQuarterlyFilingDocumentEvidence, initialInvestmentThesisHistory, autoLoad,
    includeCompanyResearch: !fund, includeThesisHistory: !fund && !annualResearchOnly, includeMarketResearch })
  const fundamentalEvidence = research.fundamentalEvidence?.symbol === symbol ? research.fundamentalEvidence : null
  const filingDocumentEvidence = research.filingDocumentEvidence?.issuer?.symbol === symbol ? research.filingDocumentEvidence : null
  const quarterlyFilingDocumentEvidence = research.quarterlyFilingDocumentEvidence?.issuer?.symbol === symbol ? research.quarterlyFilingDocumentEvidence : null
  const marketSession = useMarketSession()
  useEffect(() => {
    const disclosure = readComparativeFilingDisclosures(fundamentalEvidence, filingDocumentEvidence, Date.now())
    if (disclosure) marketSession?.writeComparisonDisclosures?.(disclosure)
  }, [fundamentalEvidence, filingDocumentEvidence, marketSession])
  const overview = research.overview?.quote?.symbol === symbol || research.overview?.provisionalResearch?.symbol === symbol ? research.overview : null
  const quote = overview?.quote ?? null
  const [valuationClock, setValuationClock] = useState(() => ({ quote, packet: fundamentalEvidence, checkedAt: Date.now() }))
  const valuationClockAligned = valuationClock.quote === quote && valuationClock.packet === fundamentalEvidence
  useEffect(() => {
    const updateClock = () => setValuationClock({ quote, packet: fundamentalEvidence, checkedAt: Date.now() })
    if (!valuationClockAligned) {
      const timer = setTimeout(updateClock, 0)
      return () => clearTimeout(timer)
    }
    const deadlines = [Date.parse(quote?.provenance?.observedAt) + LONG_TERM_QUOTE_AGE_MS, Date.parse(fundamentalEvidence?.freshness?.freshThrough)]
      .filter(deadline => Number.isFinite(deadline) && deadline >= Date.now())
    if (!deadlines.length) return
    const earliest = Math.min(...deadlines)
    const timer = setTimeout(updateClock, Math.min(2_147_483_647, Math.max(1, earliest - Date.now() + 1)))
    return () => clearTimeout(timer)
  }, [quote, fundamentalEvidence, valuationClock, valuationClockAligned])
  const valuation = useMemo(() => buildValuationAnalysis({
    packet: fundamentalEvidence,
    assumptions: getValuationAssumptions(symbol),
    priceEvidence: quote && valuationClockAligned ? toLongTermCompanyPriceEvidence(quote) : null,
    now: new Date(valuationClock.checkedAt).toISOString(),
  }), [fundamentalEvidence, quote, symbol, valuationClock, valuationClockAligned])
  const investmentThesis = useMemo(() => buildStructuredInvestmentThesis({ packet: fundamentalEvidence, valuation, filingEvidence: filingDocumentEvidence }), [filingDocumentEvidence, fundamentalEvidence, valuation])
  const investmentThesisHistory = research.investmentThesisHistory.filter((version) => {
    const versionSymbol = version?.payload?.symbol ?? version?.payload?.thesis?.symbol
    return versionSymbol === symbol
  })
  const estimate = overview?.provisionalResearch
  const provisional = estimate?.version === 'provisional-research-v1' && estimate?.evidenceClass === 'PROVISIONAL_RESEARCH_ESTIMATE'
    && estimate?.symbol === symbol && estimate?.completion?.status === 'UNKNOWN'
    && estimate?.history?.completion?.status === 'UNKNOWN' && estimate?.authoritativeCompletedSessionCutoff === null
    && estimate?.history?.inputCutoff === estimate?.estimates?.inputCutoff
  const history = provisional ? estimate.history : overview?.research?.history
  const historyCompletion = ['CONFIRMED_COMPLETED', 'CONFIRMED_INCOMPLETE'].includes(history?.completion?.status)
    ? history.completion.status : 'UNKNOWN'
  const historyCompleted = historyCompletion === 'CONFIRMED_COMPLETED'
  const indicatorsCompleted = historyCompleted
    && overview?.research?.indicators?.coverage?.completion?.status === 'CONFIRMED_COMPLETED'
    && history?.asOf === overview?.research?.indicators?.asOf
  const allCandles = (provisional || historyCompleted) && Array.isArray(history?.candles) ? history.candles : []
  const selected = TIMEFRAMES.find((item) => item.id === timeframe) ?? TIMEFRAMES[1]
  const candles = allCandles.slice(-selected.candles)
  const indicators = provisional ? estimate.estimates.values : indicatorsCompleted ? overview?.research?.indicators?.values ?? {} : {}
  const levels = useMemo(() => {
    const calculated = calculateTechnicalLevels(candles)
    if (!provisional) return calculated
    const label = (level) => ({ ...level, kind: `provisional ${level.kind.replace('confirmed ', '')}` })
    return { ...calculated, support: calculated.support.map(label), resistance: calculated.resistance.map(label), method: calculated.method.replace('confirmed ', 'provisional observation '), reason: calculated.reason?.replace('daily candles', 'prior-date observations') }
  }, [candles, provisional])
  const quoteStatus = quote?.provenance?.dataStatus ?? 'INSUFFICIENT'
  const changeTone = Number(quote?.change ?? 0) >= 0 ? 'positive' : 'negative'

  return <WorkspacePage
    eyebrow="Symbol research"
    title={symbol}
    description="Company filings, investment thesis and optional technical research for human review."
  >
    <section className="research-boundary-card research-acquisition-controls" aria-label="Research acquisition controls">
      {!fund ? <button type="button" disabled={research.loading} onClick={research.refreshFiling}>{research.loading ? 'Loading filing evidence…' : 'Refresh filing evidence'}</button> : null}
      <button type="button" disabled={research.marketLoading} onClick={() => { setMarketRequested(true); void research.refreshMarket() }}>{research.marketLoading ? 'Loading market research…' : marketRequested ? 'Refresh market and technical research' : 'Load market and technical research'}</button>
      <p>Filing research uses SEC sources. Market and technical research may use market-data credits when requested.</p>
    </section>
    {provisional ? <section className="research-boundary-card" aria-label="Provisional Research evidence">
      <strong>PROVISIONAL RESEARCH — NOT GOVERNED EVIDENCE</strong>
      <p>{estimate.revisionUncertainty} Completion UNKNOWN. No confirmed completed-session cutoff.</p>
      <p>Source: {history.provider}. Exchange: {history.instrument?.exchange ?? 'Unavailable'} · {history.instrument?.timezone ?? 'Unavailable'}. Retrieved: {timestamp(history.retrievedAt)}. Adjustment: {history.adjustmentBasis}.</p>
      <p>Current/future exchange-date labels and explicitly incomplete bars are excluded, including after close. Prior-date observations are estimates, not certified sessions.</p>
      {history.reason ? <p role="status">INSUFFICIENT — {history.reason}.</p> : null}
      {history.providerError || estimate.benchmark?.providerError ? <p role="status">History acquisition: {history.providerError ?? estimate.benchmark.providerError}. No automatic retry.</p> : null}
    </section> : null}
    {marketRequested ? <WorkspacePanel id="symbol-research-quote" className="symbol-research-panel" title="Quote & provenance" subtitle="Latest available evidence">
      <div className="research-quote-header">
        <div><span className="research-symbol">{symbol}</span><strong>{currency(quote?.price)}</strong></div>
        <div className={changeTone}><strong>{quote?.change == null ? 'Change unavailable' : `${Number(quote.change) >= 0 ? '+' : ''}${currency(quote.change)}`}</strong><span>{quote?.changePercent == null ? 'Percent unavailable' : `${Number(quote.changePercent) >= 0 ? '+' : ''}${percent(quote.changePercent)}`}</span></div>
      </div>
      {quote ? <MarketDataStatus provenance={quote.provenance} /> : <div className="market-data-status status-insufficient" role="status"><strong>{quoteStatus}</strong><span>Provider: unavailable</span><span>As of: unavailable</span></div>}
      {research.overviewError ? <p className="research-insufficient" role="alert">Quote evidence unavailable — {research.overviewError}</p> : null}
    </WorkspacePanel> : null}

    {fund ? <><FundEvidencePanel fund={fund} />
      {supportsLongTermFundAllocation(symbol) ? <LongTermDecisionPanel key={symbol} symbol={symbol} /> : null}
    </> : <>
    <FundamentalEvidencePanel evidence={fundamentalEvidence} error={research.fundamentalError} loading={research.loading} symbol={symbol} />

    {!annualResearchOnly ? <>
    <FilingDocumentEvidencePanel evidence={filingDocumentEvidence} loading={research.loading} symbol={symbol} />
    {!includeMarketResearch || quarterlyFilingDocumentEvidence ? <FilingDocumentEvidencePanel evidence={quarterlyFilingDocumentEvidence} loading={research.loading} symbol={symbol} quarterly /> : null}

    <ValuationPanel valuation={valuation} symbol={symbol} />

    <InvestmentThesisPanel thesis={investmentThesis} symbol={symbol} history={investmentThesisHistory}
      historyError={research.investmentThesisHistoryError} saveError={research.investmentThesisSaveError}
      saveResult={research.investmentThesisSaveResult} saving={research.savingInvestmentThesis}
      onSaveReview={research.saveReviewedInvestmentThesis} />

    <LongTermDecisionPanel key={symbol} symbol={symbol} />
    </> : null}
    </>}

    <ResearchObservationPanel key={symbol} symbol={symbol} />
    {marketRequested ? <>
    <WorkspacePanel id="symbol-research-chart" className="symbol-research-panel" title="Price & volume history" subtitle={`${history?.provider ?? 'unknown'} daily candles`}>
      {!historyCompleted && !provisional ? <p className="research-insufficient" role="status">Daily session completion is {historyCompletion}. History, indicators, and technical levels require independently qualified completion evidence. Intraday quotes remain separate.</p> : null}
      <div className="research-timeframes" role="group" aria-label="Historical timeframe">
        {TIMEFRAMES.map((item) => <button type="button" aria-pressed={timeframe === item.id} key={item.id} onClick={() => setTimeframe(item.id)}>{item.id}<span>{item.label}</span></button>)}
      </div>
      {history?.historyCompleteness === 'TRUNCATED' ? <p className="research-evidence-note">Partial history: {history.candleCount} of {history.requestedCount} requested daily candles.</p> : null}
      <PriceVolumeChart candles={candles} timeframe={timeframe} />
      <p className="research-evidence-note">Volume is displayed beneath the close-price line. {provisional ? 'Provisional historical inputs through provider session label' : 'Historical session through'} {dailySessionDate(provisional ? history.inputCutoff : historyCompleted ? history?.asOf : null)}.</p>
      {provisional ? <p className="research-evidence-note">{estimate.sufficiency.observations} usable observations of 260 requested; missing sessions are not inferred. {history.rejected.length} excluded observations. {history.sessionInterpretation}.</p> : null}
    </WorkspacePanel>

    <WorkspacePanel id="symbol-research-trend" className="symbol-research-panel" title="Trend & volatility" subtitle={provisional ? 'Provisional daily indicator estimates' : 'Deterministic daily indicators'}>
      <div className="research-metric-grid">
        <EvidenceMetric label="SMA20" value={indicators.shortMovingAverage} requirement={provisional ? '20 usable prior-date observations' : '20 completed daily closes'} />
        <EvidenceMetric label="SMA50" value={indicators.mediumMovingAverage} requirement={provisional ? '50 usable prior-date observations' : '50 completed daily closes'} />
        <EvidenceMetric label="SMA200" value={indicators.longMovingAverage} requirement={provisional ? '200 usable prior-date observations' : '200 completed daily closes'} />
        <EvidenceMetric label="ATR14" value={indicators.atr} requirement={provisional ? '15 usable prior-date observations' : '15 completed daily candles'} />
        <article className={`research-metric ${indicators.atrPct != null && Number.isFinite(Number(indicators.atrPct)) ? '' : 'is-insufficient'}`}><span>ATR % of close</span><strong>{indicators.atrPct != null && Number.isFinite(Number(indicators.atrPct)) ? percent(indicators.atrPct) : 'INSUFFICIENT'}</strong><small>{indicators.atrPct != null && Number.isFinite(Number(indicators.atrPct)) ? 'Wilder ATR14' : 'Requires ATR and latest close'}</small></article>
        <article className={`research-metric ${indicators.relativeStrengthPct != null && Number.isFinite(Number(indicators.relativeStrengthPct)) ? '' : 'is-insufficient'}`}><span>20-day relative strength vs SPY</span><strong>{indicators.relativeStrengthPct != null && Number.isFinite(Number(indicators.relativeStrengthPct)) ? percent(indicators.relativeStrengthPct) : 'INSUFFICIENT'}</strong><small>{indicators.relativeStrengthPct != null && Number.isFinite(Number(indicators.relativeStrengthPct)) ? 'Aligned return difference' : 'Requires aligned symbol and SPY history'}</small></article>
      </div>
      <p className="research-evidence-note">{provisional ? 'Provisional indicator inputs through provider session label' : 'Indicator inputs through session'} {dailySessionDate(provisional ? estimate.estimates.inputCutoff : indicatorsCompleted ? overview?.research?.indicators?.asOf : null)}. Missing inputs remain insufficient and are not inferred from the quote.</p>
      {provisional ? <p className="research-evidence-note">SPY inputs through {dailySessionDate(estimate.benchmark.inputCutoff)}; {estimate.sufficiency.alignedObservations} aligned observations. {estimate.benchmark.reason}</p> : null}
    </WorkspacePanel>
    <WorkspacePanel id="symbol-research-levels" className="symbol-research-panel" title="Support & resistance" subtitle={timeframe}>
      {levels.status === 'INSUFFICIENT' ? <p className="research-insufficient" role="status">INSUFFICIENT — {levels.reason}.</p> : <>
        <div className="research-level-columns">
          <section><h3>Support</h3>{levels.support.length ? levels.support.map((level) => <div className="research-level" key={`support-${level.value}`}><strong>{currency(level.value)}</strong><span>{level.kind} · {level.timestamp?.slice(0, 10)}</span></div>) : <p>Unavailable in selected window.</p>}</section>
          <section><h3>Resistance</h3>{levels.resistance.length ? levels.resistance.map((level) => <div className="research-level" key={`resistance-${level.value}`}><strong>{currency(level.value)}</strong><span>{level.kind} · {level.timestamp?.slice(0, 10)}</span></div>) : <p>Unavailable in selected window.</p>}</section>
        </div>
        <p className="research-evidence-note">Method: {levels.method}. Technical reference levels only—not predictions, entries, stops, targets, or recommendations.</p>
      </>}
    </WorkspacePanel>

    <WorkspacePanel id="symbol-research-scanner" className="symbol-research-panel" title="Stored Scanner context" subtitle="BREAKOUT.1 · RANGE.1 · VOL.1">
      <ScannerContext scanner={research.scanner} error={research.scannerError} symbol={symbol} />
    </WorkspacePanel>
    </> : null}

    <section className="research-boundary-card" aria-label="Decision support boundary">
      <strong>Human research boundary</strong>
      <p>Technical sections provide reference levels. Long-term decisions require human review and manual execution. LIVE_BROKER_EXECUTION=NEVER.</p>
    </section>
  </WorkspacePage>
}
