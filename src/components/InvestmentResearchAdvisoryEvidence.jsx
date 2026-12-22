export function InvestmentResearchFocus({ value, onChange, disabled, comparative = false }) {
  return <label className="investment-research-focus">Research focus <select value={value} disabled={disabled} onChange={event=>onChange(event.target.value)}>
    <option value="">General evidence review</option>
    <option value="business_quality">Business quality and competitive position</option>
    <option value="valuation">Explain and challenge valuation</option>
    <option value="thesis">Balanced long-term thesis</option>
    <option value="risks">Financial risks and counterarguments</option>
    <option value="invalidation">Evidence that would change the thesis</option>
    {comparative ? <option value="comparison">Compare investments</option> : null}
  </select></label>
}

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const labels = { FILED_FINANCIAL_FACT:'Filed fact', DETERMINISTIC_CALCULATION:'Financial calculation',
  ISSUER_REPORTED_DISCLOSURE:'Issuer disclosure', ANALYST_MODEL_ESTIMATE:'Analyst model estimate' }

function ResearchTopic({ topic }) {
  if (!topic) return <p>Insufficient supporting evidence for this perspective.</p>
  return <><p>{topic.text}</p><ul>{topic.sources.map(source => <li key={source.id}>
    {labels[source.classification] ?? 'Source evidence'} · <a href={source.sourceUrl}>{source.label} · {source.periodEnd}</a>
    {Number.isFinite(source.value) ? ` · ${source.unit==='USD'?money.format(source.value):number.format(source.value)} ${source.unit==='percent'?'%':source.unit==='USD'?'':source.unit}` : ''}
    {source.range ? ` · ${money.format(source.range.low)}–${money.format(source.range.high)}, base ${money.format(source.range.base)} per share` : ''}
    {source.coverage==='TRUNCATED'?' · Bounded excerpt; complete section review required.':''}
  </li>)}</ul></>
}

export function InvestmentResearchAdvisoryEvidence({ result }) {
  const analysis = result.analysis
  const selected = new Set(Object.values(analysis ?? {}).filter(Boolean).map(topic=>topic.id))
  const remaining = (result.highlights ?? []).filter(topic=>!selected.has(topic.id))
  return <div className="financial-screen-evidence">
    <p role="status">{result.model?.name ?? 'Approved model'} selected research perspectives from validated evidence. Atlas renders the cited facts and review explanations. Human review remains required.</p>
    {result.execution?.runtimeMetrics ? <p>Model response latency {result.execution.latencyMs} ms · runtime-reported output {result.execution.runtimeMetrics.outputTokens} tokens.</p> : null}
    {result.evidenceAsOf?.length ? <p>Financial evidence as evaluated {result.evidenceAsOf.map(item=>item.symbol + ' · ' + item.evaluatedAt).join(' | ')}.</p> : null}
    {analysis ? <>
      <h4>Evidence supporting further research</h4><ResearchTopic topic={analysis.support}/>
      <h4>Counterargument and risks</h4><ResearchTopic topic={analysis.counterargument}/>
      <h4>Research and thesis review priority</h4><ResearchTopic topic={analysis.review}/>
    </> : null}
    {remaining.length ? <details><summary>Additional model-selected priorities</summary>{remaining.map(topic=><section key={topic.id}><ResearchTopic topic={topic}/></section>)}</details> : null}
    {result.evidenceQuality ? <p>Evidence supplied: {Object.entries(result.evidenceQuality.classifications).map(([classification,count])=>`${count} ${labels[classification]?.toLowerCase() ?? classification}`).join(' · ')}. {result.evidenceQuality.missingCount} identified gaps.</p> : null}
    {result.missing?.length ? <p>Missing evidence · {result.missing.join(', ')}</p> : null}
  </div>
}
