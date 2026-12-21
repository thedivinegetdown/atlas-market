import { INVESTMENT_THESIS_EXIT_RULE } from './investmentThesisExitRule.js'

export const INVESTMENT_THESIS_VERSION = 'structured-investment-thesis-v1'
const THESIS_REVIEW_INTERVAL_DAYS = 90

export function getInvestmentThesisReviewSchedule(version, now) {
  const reviewedAt = version?.payload?.reviewedAt ?? version?.created_at ?? version?.createdAt
  const reviewTime = Date.parse(reviewedAt)
  if (!Number.isFinite(reviewTime) || !Number.isFinite(now) || reviewTime > now) return null
  const dueTime = reviewTime + THESIS_REVIEW_INTERVAL_DAYS * 86_400_000
  if (!Number.isFinite(new Date(dueTime).getTime())) return null
  return { reviewedAt, dueAt: new Date(dueTime).toISOString(), intervalDays: THESIS_REVIEW_INTERVAL_DAYS, due: now >= dueTime }
}

function reviewFingerprint(packet, valuation, filingEvidence) {
  const parts = [
    INVESTMENT_THESIS_VERSION,
    packet.symbol,
    packet.issuer?.cik,
    packet.filings?.latest10K?.accessionNumber,
    packet.filings?.latest10Q?.accessionNumber,
    packet.metrics?.freeCashFlow?.periods?.annual?.accessionNumber,
    packet.metrics?.freeCashFlow?.periods?.annual?.value,
    packet.metrics?.dilutedEps?.periods?.annual?.value,
    packet.metrics?.sharesOutstanding?.periods?.instant?.value,
    valuation.version,
    valuation.assumptionProfileVersion,
    ...(valuation.basis?.leasePeriods?.length ? [JSON.stringify(valuation.basis.leasePeriods.map((period) => [
      period.start, period.end, period.accessionNumber, period.sourceUrl, ...Object.values(period.inputs).map((input) => [input.concept, input.value, input.unit]),
    ]))] : []),
    filingEvidence?.filing?.accessionNumber,
    filingEvidence?.documentSha256,
    ...(filingEvidence ? [INVESTMENT_THESIS_EXIT_RULE.id] : []),
  ]
  return parts.map((value) => String(value ?? 'unavailable')).join('|')
}

function evidenceReference(observation) {
  return observation ? Object.freeze({ accessionNumber: observation.accessionNumber, form: observation.form, filed: observation.filed,
    periodStart: observation.start, periodEnd: observation.end, taxonomy: observation.taxonomy, concept: observation.concept,
    unit: observation.unit, sourceUrl: observation.sourceUrl }) : null
}

function fact(key, label, observation) {
  return observation ? Object.freeze({ key, label, classification: 'VERIFIED_FINANCIAL_EVIDENCE', value: observation.value,
    unit: observation.unit, evidence: evidenceReference(observation) }) : null
}

function isValidFilingEvidence(packet, filingEvidence) {
  const expectedFiling = packet.filings?.latest10K
  const expectedKeys = ['business', 'riskFactors', 'managementDiscussion']
  return filingEvidence?.status === 'AVAILABLE' && filingEvidence?.issuer?.cik === packet.issuer?.cik
    && filingEvidence?.issuer?.symbol === packet.symbol && filingEvidence?.filing?.accessionNumber === expectedFiling?.accessionNumber
    && filingEvidence?.filing?.sourceUrl === expectedFiling?.sourceUrl && /^[a-f0-9]{64}$/.test(String(filingEvidence?.documentSha256 ?? ''))
    && Array.isArray(filingEvidence?.sections) && filingEvidence.sections.length === expectedKeys.length
    && expectedKeys.every((key) => filingEvidence.sections.some((section) => section.key === key))
    && filingEvidence.sections.every((section) => section.classification === 'UNTRUSTED_SEC_FILING_TEXT' && typeof section.text === 'string'
      && section.evidence?.accessionNumber === expectedFiling.accessionNumber && section.evidence?.sourceUrl === expectedFiling.sourceUrl)
}

// Use the same validated filing sections already used to build a thesis. The
// excerpt is issuer-authored source text, with no deterministic moat inference.
export function readComparativeFilingDisclosures(packet, filingEvidence, now) {
  if (packet?.identity?.valid !== true || packet.freshness?.status !== 'FRESH' || !isValidFilingEvidence(packet, filingEvidence)
    || !(Date.parse(filingEvidence.retrievedAt) <= now)) return null
  const filing = packet.filings.latest10K
  if (filingEvidence.filing.reportDate !== filing.reportDate || filingEvidence.filing.filed !== filing.filed
    || !(Date.parse(filing.reportDate) <= Date.parse(filing.filed)) || !(Date.parse(filing.filed) <= Date.parse(filingEvidence.retrievedAt))) return null
  const terms = { business: /competit(?:ion|ive)|market position|business strategy/i,
    managementDiscussion: /growth|capital expenditure|investment|demand/i, riskFactors: /competition|risk|uncertainty/i }
  const sections = filingEvidence.sections.map(section => {
    const text = section.text.replace(/\s+/g, ' ').trim()
    const match = terms[section.key]?.exec(text)
    const offset = match ? Math.max(0, match.index - 100) : 0
    return { key: section.key, title: section.title, excerpt: (offset ? '…' : '') + text.slice(offset, offset + 600) + (text.length > offset + 600 ? '…' : ''),
      sourceUrl: filing.sourceUrl, accessionNumber: filing.accessionNumber, filed: filing.filed,
      periodEnd: filing.reportDate, classification: 'ISSUER_REPORTED_FILING_EXCERPT' }
  })
  return { symbol: packet.symbol, cik: packet.issuer.cik, sourceUrl: filing.sourceUrl, accessionNumber: filing.accessionNumber,
    periodEnd: filing.reportDate, retrievedAt: filingEvidence.retrievedAt, sections }
}

export function buildStructuredInvestmentThesis({ packet, valuation, filingEvidence = null, createdAt = packet?.generatedAt ?? packet?.retrievedAt } = {}) {
  const symbol = packet?.symbol ?? valuation?.symbol ?? null
  const base = {
    version: INVESTMENT_THESIS_VERSION,
    symbol,
    createdAt: createdAt ?? null,
    status: 'INSUFFICIENT_EVIDENCE',
    thesisType: 'LONG_TERM_INVESTMENT',
    facts: [], qualitativeEvidence: [], interpretations: [], risks: [], invalidationCriteria: [], missingResearch: [],
    boundaries: Object.freeze({ aiGenerated: false, recommendationAuthority: false, governedTradingAuthority: false,
      automaticExecution: false, liveBrokerExecution: 'NEVER', ownerReviewRequired: true, persistenceStatus: 'NOT_PERSISTED' }),
  }
  if (!packet || packet.status !== 'AVAILABLE' || !packet.identity?.valid || !valuation || valuation.status !== 'AVAILABLE'
    || valuation.boundaries?.researchOnly || packet.symbol !== valuation.symbol || !createdAt || Number.isNaN(Date.parse(createdAt))) {
    return Object.freeze({ ...base, missingResearch: Object.freeze(['available identity-bound fundamentals and valuation are required']) })
  }
  const facts = [
    fact('revenue', 'Latest annual revenue', packet.metrics.revenue?.periods?.annual),
    fact('netIncome', 'Latest annual net income', packet.metrics.netIncome?.periods?.annual),
    fact('freeCashFlow', 'Latest annual free cash flow', packet.metrics.freeCashFlow?.periods?.annual),
    fact('cash', 'Cash and cash equivalents', packet.metrics.cashAndCashEquivalents?.periods?.instant),
    fact('debt', 'Defined debt components', packet.metrics.debt?.periods?.instant),
    fact('sharesOutstanding', 'Common shares outstanding', packet.metrics.sharesOutstanding?.periods?.instant),
    fact('financeLeasePrincipal', 'Latest annual finance-lease principal payments', valuation.basis?.leasePeriods?.[0]?.inputs.principalPayments),
    fact('newFinanceLeaseAssets', 'Latest annual new finance-lease assets', valuation.basis?.leasePeriods?.[0]?.inputs.newRightOfUseAssets),
  ].filter(Boolean)
  const filingEvidenceValid = isValidFilingEvidence(packet, filingEvidence)
  const qualitativeEvidence = filingEvidenceValid ? Object.freeze(filingEvidence.sections.map((section) => Object.freeze({ key: section.key,
    label: section.title, classification: 'VERIFIED_FILING_SECTION_EXCERPT', excerpt: section.text.slice(0, 1_200),
    truncated: section.text.length > 1_200 || section.truncated, evidence: section.evidence }))) : Object.freeze([])
  const interpretations = Object.freeze([
    Object.freeze({ key: 'valuationRange', classification: 'DETERMINISTIC_MODEL_INTERPRETATION',
      statement: `The disclosed bear/base/bull methods produce an estimated ${valuation.intrinsicValueRange.unit} range.`,
      value: valuation.intrinsicValueRange, assumptionProfileVersion: valuation.assumptionProfileVersion }),
    Object.freeze({ key: 'longTermHorizon', classification: 'OWNER_PLANNING_ASSUMPTION',
      statement: 'Evaluation horizon is 5–10+ years; this is a planning assumption, not a forecast.' }),
    ...(filingEvidenceValid ? [Object.freeze({ key: 'filingCoverage', classification: 'EVIDENCE_COVERAGE_INTERPRETATION',
      statement: 'The latest annual filing Business, Risk Factors and MD&A sections are available as cited, untrusted source text. No moat, forecast or management-quality conclusion is inferred.' })] : []),
  ])
  const risks = [
    Object.freeze({ key: 'modelSensitivity', classification: 'MODEL_RISK', statement: valuation.sensitivity?.boundary ?? valuation.limitations?.[0] ?? 'Review the evidence and assumptions underlying the valuation.' }),
    packet.metrics.debt?.periods?.instant?.value > packet.metrics.cashAndCashEquivalents?.periods?.instant?.value
      ? Object.freeze({ key: 'netDebtPosition', classification: 'FINANCIAL_EVIDENCE', statement: 'Defined debt components exceed reported cash and cash equivalents.',
        evidence: Object.freeze([evidenceReference(packet.metrics.debt.periods.instant), evidenceReference(packet.metrics.cashAndCashEquivalents.periods.instant)]) }) : null,
    Object.freeze({ key: 'qualitativeCoverage', classification: 'RESEARCH_GAP', statement: 'Business-model, competitive, management, regulatory and catalyst claims are not yet filing-cited.' }),
  ].filter(Boolean)
  const invalidationCriteria = Object.freeze([
    Object.freeze({ key: 'identityFailure', condition: 'Issuer identity binding becomes invalid or unavailable.', action: 'Suspend thesis.' }),
    Object.freeze({ key: 'evidenceStale', condition: 'Fundamental packet becomes STALE or unavailable.', action: 'Require evidence refresh before review.' }),
    Object.freeze({ key: 'fcfNonPositive', condition: 'Latest supported annual free cash flow is non-positive.', action: 'Invalidate current valuation model and reassess thesis.' }),
    Object.freeze({ key: 'assumptionsInvalid', condition: 'Discount rate is not greater than terminal growth or valuation inputs become unsuitable.', action: 'Withhold intrinsic value.' }),
    ...(filingEvidenceValid ? [Object.freeze({ key: INVESTMENT_THESIS_EXIT_RULE.id, condition: INVESTMENT_THESIS_EXIT_RULE.condition,
      action: INVESTMENT_THESIS_EXIT_RULE.action })] : []),
  ])
  const missingResearch = Object.freeze([
    filingEvidenceValid ? 'Human-reviewed business model and revenue-driver synthesis from cited filing evidence' : 'Filing-cited business model and revenue drivers',
    'Competitive position and counterarguments',
    'Management execution and capital-allocation evidence',
    'Regulatory exposure and material catalysts',
    'Owner-entered holdings, cash and allocation context',
  ])
  return Object.freeze({ ...base, status: 'DRAFT_EVIDENCE_ONLY', issuer: packet.issuer, reviewFingerprint: reviewFingerprint(packet, valuation, filingEvidenceValid ? filingEvidence : null),
    assumptionProfileVersion: valuation.assumptionProfileVersion, facts: Object.freeze(facts), qualitativeEvidence, interpretations,
    risks: Object.freeze(risks), invalidationCriteria, missingResearch, exitRule: filingEvidenceValid ? INVESTMENT_THESIS_EXIT_RULE : null,
    review: Object.freeze({ expectedHorizon: '5–10+ years', nextReviewAt: null, persistenceStatus: 'NOT_PERSISTED', versionHistory: Object.freeze([]) }) })
}
