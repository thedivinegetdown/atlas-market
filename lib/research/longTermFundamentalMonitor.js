import { evaluateReviewedThesisExit } from './investmentThesisExitRule.js'

export function buildVtiAllocationMonitor(decision) {
  const allocation = decision.fundAllocation
  const price = decision.price
  const base = { symbol: decision.symbol, asOf: decision.generatedAt, allocation: null, price: null, event: null,
    limitations: decision.missingEvidence.map(({ reason }) => reason), boundaries: { manualCheck: true, continuousMonitoring: false,
      humanReviewRequired: true, governedTradingAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' } }
  if (base.limitations.length || !price || !Number.isFinite(allocation?.currentPercent)) return { ...base, status: 'EVIDENCE_UNAVAILABLE' }
  const currentPercent = Number(allocation.currentPercent.toFixed(2))
  const targetPercent = allocation.targetPercent
  const aboveTarget = currentPercent > targetPercent
  const event = aboveTarget ? { kind: 'VTI_ALLOCATION_ABOVE_TARGET', severity: 'caution',
    reasons: [`Direct VTI allocation is ${currentPercent.toFixed(2)}%, above the reviewed ${targetPercent.toFixed(2)}% target.`] } : null
  return { ...base, status: aboveTarget ? 'ABOVE_TARGET' : 'WITHIN_TARGET', allocation: { currentPercent, targetPercent }, price, event }
}

const POLICY_VERSION = 'long-term-fundamental-monitor-v1'
const METRICS = Object.freeze([
  { key: 'revenue', label: 'Revenue', minimumDeclinePercent: 15 },
  { key: 'operatingIncome', label: 'Operating income', minimumDeclinePercent: 20 },
  { key: 'netIncome', label: 'Net income', minimumDeclinePercent: 25 },
  { key: 'freeCashFlow', label: 'Free cash flow', minimumDeclinePercent: 25 },
])

function reference(point) {
  return Object.freeze({ amount: point.value, unit: point.unit, start: point.start, periodEnd: point.end,
    accessionNumber: point.accessionNumber, filed: point.filed, form: point.form, sourceUrl: point.sourceUrl })
}

function annualPoint(point, generatedAt) {
  const duration = (Date.parse(point?.end) - Date.parse(point?.start)) / 86_400_000
  return point?.unit === 'USD' && ['10-K', '10-K/A'].includes(point.form) && Number.isFinite(point.value)
    && duration >= 350 && duration <= 380 && Number.isFinite(Date.parse(point.filed)) && Date.parse(point.filed) <= Date.parse(generatedAt)
    && Boolean(point.sourceUrl)
}

function compareAnnualMetric(packet, metric, filing, generatedAt) {
  const [current, previous] = packet.metrics?.[metric.key]?.history?.annual ?? []
  if (!annualPoint(current, generatedAt) || !annualPoint(previous, generatedAt)
    || current.accessionNumber !== filing.accessionNumber || current.end !== filing.reportDate
    || Date.parse(current.start) - Date.parse(previous.end) !== 86_400_000 || previous.value <= 0) return null
  const changePercent = (current.value / previous.value - 1) * 100
  return Object.freeze({ key: metric.key, label: metric.label, changePercent, current: reference(current), previous: reference(previous),
    materialDecline: changePercent <= -metric.minimumDeclinePercent, policyThresholdPercent: metric.minimumDeclinePercent })
}

export function buildLongTermFundamentalMonitor({ packet, filingEvidence, reviewedVersion, generatedAt } = {}) {
  const base = { version: POLICY_VERSION, symbol: packet?.symbol ?? null, asOf: generatedAt,
    comparisons: Object.freeze([]), event: null, limitations: Object.freeze([]), boundaries: Object.freeze({
      manualCheck: true, continuousMonitoring: false, humanReviewRequired: true, governedTradingAuthority: false,
      automaticExecution: false, liveBrokerExecution: 'NEVER',
    }) }
  const filing = packet?.filings?.latest10K
  if (packet?.identity?.valid !== true || packet?.freshness?.status !== 'FRESH' || !filing?.accessionNumber || !filing.sourceUrl) {
    return Object.freeze({ ...base, status: 'EVIDENCE_UNAVAILABLE', limitations: Object.freeze(['A fresh identity-bound annual filing is required.']) })
  }
  const exit = evaluateReviewedThesisExit({ packet, filingEvidence, reviewedVersion, generatedAt })
  if (packet.status !== 'AVAILABLE' && !exit) {
    return Object.freeze({ ...base, status: 'EVIDENCE_DEGRADED', limitations: Object.freeze(['Financial evidence is incomplete or inconsistent.']) })
  }
  const comparisons = Object.freeze(METRICS.map((metric) => compareAnnualMetric(packet, metric, filing, generatedAt)).filter(Boolean))
  const declines = comparisons.filter((comparison) => comparison.materialDecline)
  const limitations = METRICS.filter((metric) => !comparisons.some((row) => row.key === metric.key)).map((metric) => 'Comparable annual ' + metric.label + ' unavailable.')
  const event = exit ? { kind: 'THESIS_INVALIDATION', severity: 'high', reasons: [exit.rule.condition], evidence: exit.evidence }
    : declines.length ? { kind: 'ANNUAL_FINANCIAL_DECLINE', severity: 'caution',
      reasons: declines.map(({ label, changePercent }) => label + ' changed ' + changePercent.toFixed(1) + '% year over year.'), evidence: declines } : null
  return Object.freeze({ ...base, comparisons, limitations: Object.freeze(limitations),
    status: event ? 'MATERIAL_CHANGE' : limitations.length ? 'PARTIAL_COMPARISON' : 'NO_MATERIAL_CHANGE',
    event: event ? Object.freeze({ ...event, accessionNumber: filing.accessionNumber, sourceUrl: filing.sourceUrl, periodEnd: filing.reportDate }) : null,
  })
}
