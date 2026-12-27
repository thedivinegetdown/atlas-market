import { researchSourceUrl } from '../../lib/discovery/investmentOpportunityBriefing.js'

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 })
const pct = value => percent.format(value / 100)
const POSITIONS = { AT_OR_BELOW_ENTRY: 'At or below conditional entry', ENTRY_TO_BASE: 'Between entry and base value',
  ABOVE_BASE: 'Above base value', ABOVE_BULL: 'Above bull value', PRICE_UNAVAILABLE: 'Qualifying current price unavailable' }
const METRICS = { operatingMargin: 'Operating margin', freeCashFlowMargin: 'Free cash flow margin',
  revenueGrowth: 'Annual revenue growth', debtToEquity: 'Debt/equity' }
const CRITERIA = { operatingProfit: 'positive operating margin', positiveFreeCashFlow: 'positive free cash flow margin',
  revenueGrowth: 'positive annual revenue growth', leverage: 'debt/equity within the screen limit' }
const REASONS = {
  ATTRACTIVE: 'The verified price clears the 25% base-value margin-of-safety reference.',
  APPROACHING: 'A decline of 10% or less would reach conditional entry. The full policy margin is still unmet.',
  QUALITY_WAIT: 'Three aligned years support the financial-quality classification. The verified price remains above conditional entry.',
  EMERGING: 'Annual revenue is rising while the profitability or free cash flow criterion remains unmet. Review funding and reinvestment.',
  DETERIORATING: 'Comparable filing periods show material deterioration. Reassess the thesis before considering valuation.',
  WATCH: 'Qualified valuation and current price evidence are available for further review.',
}

function Source({ url, children }) {
  const href = researchSourceUrl(url)
  return href ? <a href={href}>{children}</a> : null
}

function reasoning(group, { candidate, current, freshnessStatus, valuation }) {
  if (group === 'FUND') return candidate.symbol === 'VTI'
    ? 'Broad US equity exposure. Review fund costs and aggregate stock exposure against the selected allocation.'
    : 'Nasdaq-100 growth tilt. Review concentration and overlap with broad-market funds and direct holdings.'
  if (group !== 'INCOMPLETE') return REASONS[group]
  if (freshnessStatus === 'PENDING_TIMESTAMP_ALIGNMENT') return 'The source timestamps are awaiting alignment.'
  if (!current) return 'Current financial evidence is unavailable or expired.'
  if (candidate.stage !== 'RESEARCH_QUALIFIED') return candidate.reasons?.[0] ?? 'Complete the financial or fund evidence review.'
  return valuation ? 'Confirm a current listing-bound USD price before evaluating entry.'
    : 'Review missing valuation inputs or the applicable valuation methodology.'
}

function EntryEvidence({ entry, valuation, dated }) {
  if (!entry) return null
  const { mark, reference } = entry
  return <>
    <p>Bear {dollars.format(valuation.range.low)} · Base {dollars.format(valuation.range.base)} · Bull {dollars.format(valuation.range.high)} per share.
      {' '}{reference.marginPercent}% conditional entry {dollars.format(reference.value)}.</p>
    {mark ? <p>{dated ? 'Dated price' : 'Verified price'} {dollars.format(mark.price.value)} · {mark.price.source} ·{' '}
      <time dateTime={mark.price.asOf}>{mark.price.asOf}</time>. {POSITIONS[entry.position]}.
      {' '}Base margin of safety {pct(entry.marginPercent)}.
      {entry.declineToEntryPercent > 0 ? <> Decline to entry {pct(entry.declineToEntryPercent)}.</> : null}</p>
      : <p>{POSITIONS[entry.position]}.</p>}
  </>
}

function ShortlistItem({ item, group, ResearchLink, dated = false }) {
  const { candidate, classifications, criteria, score, valuation, entry, deterioration, disclosures } = item
  const { symbol, issuer } = candidate
  const route = '/research/' + symbol + (candidate.suitability?.financialResearch ? '' : '?view=financial-screen')
  const metrics = criteria && score != null ? Object.keys(criteria).filter(key => criteria[key]).map(key => CRITERIA[key]) : []
  const risk = disclosures.find(section => section.key === 'riskFactors')
  const stress = valuation?.cyclicalModel?.stress?.valuePerShare ?? valuation?.normalizedEarningsModel?.stress?.valuePerShare
  return <li className="long-term-shortlist-item">
    <strong><ResearchLink to={route}>{symbol} · {issuer}</ResearchLink></strong>
    {dated ? <p>Archived price with the valuation available at capture. Historical research comparison only.</p> : <p>{reasoning(group, item)}</p>}
    {!dated && group !== 'QUALITY_WAIT' && classifications.includes('HIGH_QUALITY_COMPOUNDER') ? <p>Three aligned reporting years support financial strength.</p> : null}
    <EntryEvidence entry={entry} valuation={valuation} dated={dated} />
    {dated ? <p><Source url={valuation.sourceUrl}>Financial evidence for this comparison</Source>.</p> : null}
    {!dated && (metrics.length || entry?.mark || deterioration.length || risk || candidate.fund || valuation) ? <details>
      <summary>Financial evidence and assumptions</summary>
      {classifications.includes('HIGH_QUALITY_COMPOUNDER') ? <p>Three consecutive years of positive operating profit, earnings and free cash flow. Two consecutive periods of revenue, earnings and diluted EPS growth with nonincreasing diluted shares. Competitive durability requires separate evidence.</p> : null}
      {metrics.length > 0 ? <p>Aligned financial criteria met · {metrics.join(' · ')}. <Source url={candidate.sourceUrl}>Filing</Source></p> : null}
      {deterioration.map(change => <p key={change.metric}>{METRICS[change.metric]} {change.previous.value.toFixed(2)} → {change.current.value.toFixed(2)} {change.current.unit === 'ratio' ? '×' : '%'} ·{' '}
        <Source url={change.previous.sourceUrl}>Earlier filing</Source> · <Source url={change.current.sourceUrl}>Current filing</Source>.</p>)}
      {candidate.fund ? <p>{candidate.fund.index} · {pct(candidate.fund.expensePercent)} expenses · <Source url={candidate.fund.feeSourceUrl}>Fee source</Source> · <Source url={candidate.fund.holdingsSourceUrl}>Dated holdings</Source>. Compare overlap in Portfolio.</p> : null}
      {entry?.mark && entry.declineToEntryPercent > 0 ? <p>At this price, the same margin-of-safety policy would require a {dollars.format(entry.requiredBasePerShare)} base value per share. Review whether cash flows, reinvestment, and model assumptions can support that value.</p> : null}
      {Number.isFinite(stress) ? <p>Modeled combined downside stress {dollars.format(stress)} per share.</p> : null}
      {valuation ? <p><Source url={valuation.sourceUrl}>Valuation inputs</Source> · <ResearchLink to={route}>Sensitivity, assumptions and thesis risks</ResearchLink>.</p> : null}
      {risk ? <p>Filing risk · {risk.excerpt} <Source url={risk.sourceUrl}>Risk source</Source></p> : null}
    </details> : null}
  </li>
}

export function InvestmentOpportunityShortlist({ shortlist, hasContributionReview, ResearchLink }) {
  const { groups, dated, currentEntryCount, nearEntryCount } = shortlist
  return <section className="long-term-shortlist" aria-label="Long-term investment shortlist">
    <h4>Long-term investment shortlist</h4>
    <p>5–10+ year research · {currentEntryCount} at conditional entry · {nearEntryCount} approaching entry.
      {' '}Price bands use unrounded values. Purchases require a separate portfolio and thesis review.</p>
    {!currentEntryCount ? <p>No candidate in the current shortlist qualifies as attractive on the available evidence.</p> : null}
    {groups.map(group => <details key={group.key} open={['ATTRACTIVE', 'APPROACHING', 'DETERIORATING'].includes(group.key)}>
      <summary>{group.title} ({group.count})</summary>
      <ul>{group.items.map(item => <ShortlistItem key={item.candidate.symbol} item={item} group={group.key} ResearchLink={ResearchLink} />)}</ul>
      {group.count > group.items.length ? <p>Showing the first {group.items.length} alphabetically. See comparison and screening for the rest.</p> : null}
    </details>)}
    {dated.length ? <details><summary>Dated price comparisons</summary>
      <ul>{dated.map(item => <ShortlistItem key={item.candidate.symbol} item={item} dated ResearchLink={ResearchLink} />)}</ul>
    </details> : null}
    <p><ResearchLink to="/portfolio#contribution-planner">Compare hypothetical contribution allocations</ResearchLink> ·{' '}
      {hasContributionReview ? <a href="#weekly-contribution-review">Review eligible uses of reported cash below</a> : 'Evaluate long-term opportunities below when you have qualifying account and market evidence.'}
      {' '}Retaining cash remains an option.</p>
  </section>
}
