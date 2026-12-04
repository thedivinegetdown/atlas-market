const percent = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })

export function VtiIssuerExposure({ exposure, now }) {
  if (!exposure || !(Date.parse(exposure.expiresAt) >= now)) return null
  return <p>Estimated direct and disclosed VTI exposure at the quoted price{' '}
    <strong>{percent.format(exposure.beforePercent)}% → {percent.format(exposure.afterPercent)}%</strong>.
    {' '}Uses <a href={exposure.sourceUrl}>VTI holdings dated <time dateTime={exposure.asOfDate}>{exposure.asOfDate}</time></a>.</p>
}
