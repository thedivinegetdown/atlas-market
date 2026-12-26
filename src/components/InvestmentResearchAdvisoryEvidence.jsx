export function InvestmentResearchFocus({ value, onChange, disabled, comparative = false }) {
  return <label className="investment-research-focus">Research focus <select value={value} disabled={disabled} onChange={event=>onChange(event.target.value)}>
    <option value="">General evidence review</option>
    <option value="dossier">{comparative ? 'Comparative investment dossier' : 'Long-term investment dossier'}</option>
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

function SourceList({ sources }) {
  return <ul>{sources.map(source => <li key={source.id}>
    {labels[source.classification] ?? 'Source evidence'} · <a href={source.sourceUrl}>{source.label} · {source.periodEnd}</a>
    {Number.isFinite(source.value) ? ` · ${source.unit==='USD'?money.format(source.value):number.format(source.value)} ${source.unit==='percent'?'%':source.unit==='USD'?'':source.unit}` : ''}
    {source.range ? ` · ${money.format(source.range.low)}–${money.format(source.range.high)}, base ${money.format(source.range.base)} per share` : ''}
    {source.coverage==='TRUNCATED'?' · Bounded excerpt; complete section review required.':''}
    {source.excerpt ? <blockquote>{source.excerpt}</blockquote> : null}
  </li>)}</ul>
}

function ResearchTopic({ topic }) {
  if (!topic) return <p>Insufficient supporting evidence for this perspective.</p>
  return <><p>{topic.text}</p><SourceList sources={topic.sources}/></>
}

function InvestmentDossier({ dossier }) {
  return <section aria-label="Investment dossier">
    <h4>Investment summary</h4><p>{dossier.arguments.lead.title}. {dossier.arguments.risk.title} warrants review alongside the supporting case.</p>
    {Object.entries({ lead: 'Supporting thesis', risk: 'Bearish counterargument', valuation: 'Valuation criticism', test: 'Evidence that would change the thesis' }).map(([role, label])=>{
      const argument = dossier.arguments[role]
      return argument ? <section key={role}>
        <h4>{label} · {argument.title}</h4>
        <p>{argument.interpretation}</p>
        <p><strong>What to monitor</strong> {argument.monitor}</p>
        <SourceList sources={argument.sources}/>
      </section> : null
    })}
    {dossier.sections.map(section=><details key={section.title}><summary>{section.title}</summary>
      {section.sources.length ? <SourceList sources={section.sources}/> : <p>{section.unavailable}</p>}
    </details>)}
    {dossier.valuationGuidance?.map(({symbol, hasQualifiedRange, entryReference, terminalDependence, hasCapitalClaims})=><section key={symbol}>
      <h4>{symbol} valuation interpretation</h4>
      {entryReference ? <p>Conditional {entryReference.marginPercent}% margin-of-safety reference {money.format(entryReference.value)} per share. Price attractiveness requires a qualifying current quote.</p> : null}
      {terminalDependence ? <p>Use terminal contribution to judge how much of the DCF depends on cash flows beyond the explicit forecast. Treat the stress value as a combined downside case.</p> : null}
      {!hasQualifiedRange ? <p>Qualified valuation unavailable. {hasCapitalClaims ? 'Separate capital claims require attribution before a common-equity range can qualify.' : 'Required valuation evidence is incomplete.'}</p> : null}
    </section>)}
    <h4>Research conclusion</h4><p>{dossier.conclusion}</p>
  </section>
}

export function InvestmentResearchAdvisoryEvidence({ result }) {
  const analysis = result.analysis
  const selected = new Set(Object.values(analysis ?? {}).filter(Boolean).map(topic=>topic.id))
  const remaining = (result.highlights ?? []).filter(topic=>!selected.has(topic.id))
  return <div className="financial-screen-evidence">
    <p role="status">{result.model?.name ?? 'Approved model'} {result.dossier ? 'assembled conditional arguments from validated evidence.' : 'selected research perspectives from validated evidence.'} Atlas renders the cited facts and review explanations. Human review remains required.</p>
    {result.execution?.runtimeMetrics ? <p>Model response latency {result.execution.latencyMs} ms · runtime-reported output {result.execution.runtimeMetrics.outputTokens} tokens.</p> : null}
    {result.evidenceAsOf?.length ? <p>Financial evidence as evaluated {result.evidenceAsOf.map(item=>item.symbol + ' · ' + item.evaluatedAt).join(' | ')}.</p> : null}
    {result.dossier ? <InvestmentDossier dossier={result.dossier}/> : null}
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
