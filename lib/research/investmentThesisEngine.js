import { INVESTMENT_THESIS_EXIT_RULE } from './investmentThesisExitRule.js'

export const INVESTMENT_THESIS_VERSION = 'structured-investment-thesis-v1'
const THESIS_REVIEW_INTERVAL_DAYS = 90
const RESEARCH_ASSESSMENT_VERSION = 'filing-thesis-assessment-v1'
const DAY = 86_400_000

export function getInvestmentThesisReviewSchedule(version, now) {
  const reviewedAt = version?.payload?.reviewedAt ?? version?.created_at ?? version?.createdAt
  const reviewTime = Date.parse(reviewedAt)
  if (!Number.isFinite(reviewTime) || !Number.isFinite(now) || reviewTime > now) return null
  const dueTime = reviewTime + THESIS_REVIEW_INTERVAL_DAYS * 86_400_000
  if (!Number.isFinite(new Date(dueTime).getTime())) return null
  return { reviewedAt, dueAt: new Date(dueTime).toISOString(), intervalDays: THESIS_REVIEW_INTERVAL_DAYS, due: now >= dueTime }
}

function reviewFingerprint(packet, valuation, filingEvidence, assessment) {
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
    assessment.version,
    ...assessment.financialSignals.map(signal => JSON.stringify([signal.key, ...signal.evidence.map(point => [point.value, point.unit, point.accessionNumber, point.periodEnd, point.concept])])),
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
  return Boolean(expectedFiling && filingEvidence?.filing) && filingEvidence.status === 'AVAILABLE' && filingEvidence?.issuer?.cik === packet.issuer?.cik
    && filingEvidence?.issuer?.symbol === packet.symbol && filingEvidence?.filing?.accessionNumber === expectedFiling?.accessionNumber
    && filingEvidence?.filing?.sourceUrl === expectedFiling?.sourceUrl && /^[a-f0-9]{64}$/.test(String(filingEvidence?.documentSha256 ?? ''))
    && filingEvidence.filing.reportDate === expectedFiling?.reportDate && filingEvidence.filing.filed === expectedFiling?.filed
    && Date.parse(expectedFiling.reportDate) <= Date.parse(expectedFiling.filed) && Date.parse(expectedFiling.filed) <= Date.parse(filingEvidence.retrievedAt)
    && Array.isArray(filingEvidence?.sections) && filingEvidence.sections.length === expectedKeys.length
    && expectedKeys.every((key) => filingEvidence.sections.some((section) => section.key === key))
    && filingEvidence.sections.every((section) => section.classification === 'UNTRUSTED_SEC_FILING_TEXT' && typeof section.text === 'string'
      && ['COMPLETE', 'TRUNCATED'].includes(section.coverage) && section.text.trim().length > 0
      && section.evidence?.accessionNumber === expectedFiling.accessionNumber && section.evidence?.sourceUrl === expectedFiling.sourceUrl
      && section.evidence.reportDate === expectedFiling.reportDate && section.evidence.filed === expectedFiling.filed
      && section.evidence.form === expectedFiling.form && section.evidence.retrievedAt === filingEvidence.retrievedAt)
}

const filingTopics = [
  { key: 'businessModel', label: 'Business model', section: 'business', pattern: /designs|manufactures|provides|sells|business model|products and services/i },
  { key: 'revenueDrivers', label: 'Revenue sources', section: 'managementDiscussion', pattern: /net sales by category|revenue by (?:product|segment)/i, fallback: /revenue (?:increased|decreased)|sales (?:increased|decreased)/i },
  { key: 'competitivePosition', label: 'Competitive positioning and potential advantages', section: 'business', pattern: /principal competitive factors|competitive advantage|competitive position/i, fallback: /competition|competes/i },
  { key: 'growthOpportunities', label: 'Growth opportunities and investment', section: 'managementDiscussion', pattern: /growth opportunit|research and development|investments in/i, fallback: /expan(?:d|sion)|demand/i },
  { key: 'capitalAllocation', label: 'Capital allocation and reinvestment', section: 'managementDiscussion', pattern: /capital return|repurchas/i, fallback: /capital expenditures|capital requirements|research and development/i },
  { key: 'productConcentration', label: 'Product or service concentration evidence', section: 'managementDiscussion', pattern: /net sales by category|revenue by (?:product|service)|product mix/i },
  { key: 'customerConcentration', label: 'Customer concentration', section: 'business', pattern: /(?:single|individual|major|largest) customer|customer concentration|customers? account(?:s|ed)? for/i },
  { key: 'geographicConcentration', label: 'Geographic concentration evidence', section: 'managementDiscussion', pattern: /net sales by reportable segment|net sales by geographic|geographic revenue|geographic concentration/i },
  { key: 'businessRisks', label: 'Material business risks and counterarguments', section: 'riskFactors', pattern: /competition|supply|regulat|demand|tariffs|liquidity|concentration/i },
]

function selectFilingTopic(sections, topic) {
  const section = sections.find(item => item.key === topic.section)
  const text = section?.text?.replace(/\s+/g, ' ').trim() ?? ''
  const match = topic.pattern.exec(text) ?? topic.fallback?.exec(text)
  if (!match) return { key: topic.key, label: topic.label, status: 'INSUFFICIENT_EVIDENCE' }
  const start = Math.max(0, text.lastIndexOf(' ', Math.max(0, match.index - 90)) + 1)
  const limit = Math.min(text.length, match.index + 900)
  const end = limit === text.length ? limit : Math.max(match.index + match[0].length, text.lastIndexOf(' ', limit))
  return { key: topic.key, label: topic.label, status: 'ISSUER_REPORTED_CONTEXT', classification: 'ISSUER_REPORTED_FILING_EXCERPT',
    excerpt: text.slice(start, end), bounded: start > 0 || end < text.length || section.truncated,
    evidence: { ...section.evidence, section: section.key } }
}

function boundObservation(point, packet, unit) {
  return point?.unit === unit && Number.isFinite(point.value) && /^\d{10}-\d{2}-\d{6}$/.test(point.accessionNumber ?? '')
    && typeof point.sourceUrl === 'string' && point.sourceUrl.startsWith(`https://www.sec.gov/Archives/edgar/data/${Number(packet.issuer.cik)}/${point.accessionNumber.replaceAll('-', '')}/`)
    && !point.sourceUrl.includes('..') && Date.parse(point.end) <= Date.parse(point.filed)
    && Date.parse(point.filed) <= Date.parse(packet.generatedAt)
}

function buildResearchAssessment(packet, filingEvidence) {
  const base = { version: RESEARCH_ASSESSMENT_VERSION, financialSignals: [], filingTopics: [], unresolved: [] }
  if (!packet?.identity?.valid || !/^\d{10}$/.test(packet.issuer?.cik ?? '') || !['AVAILABLE', 'DEGRADED'].includes(packet.status) || packet.freshness?.status !== 'FRESH') {
    return { ...base, status: 'INSUFFICIENT_EVIDENCE', unresolved: ['Current identity-bound financial and filing evidence is required.'] }
  }
  const annual = packet.filings?.latest10K
  const current = key => {
    const point = packet.metrics?.[key]?.periods?.annual
    const days = (Date.parse(point?.end) - Date.parse(point?.start)) / DAY + 1
    const conflicting = point && packet.metrics?.[key]?.history?.annual?.some(entry => entry.end === point.end && entry.accessionNumber === point.accessionNumber
      && (entry.value !== point.value || entry.unit !== point.unit || entry.start !== point.start || entry.concept !== point.concept))
    return boundObservation(point, packet, 'USD') && days >= 350 && days <= 380
      && !conflicting && point.accessionNumber === annual?.accessionNumber && point.end === annual?.reportDate
      && point.sourceUrl === annual?.sourceUrl && point.form === annual?.form && point.filed === annual?.filed ? point : null
  }
  const comparable = (left, right) => left && right && left.start === right.start && left.end === right.end && left.accessionNumber === right.accessionNumber
    && left.sourceUrl === right.sourceUrl && left.form === right.form && left.filed === right.filed
  function reconciledCashFlow(point, operating, expenditure) {
    return comparable(point, operating) && comparable(point, expenditure) && boundObservation(operating, packet, 'USD')
      && boundObservation(expenditure, packet, 'USD') && expenditure.value >= 0 && point.value === operating.value - expenditure.value
  }
  const ref = (point, label) => ({ ...evidenceReference(point), value: point.value, label })
  const signals = []
  function add(key, label, tone, statement, points, calculation) {
    signals.push({ key, label, tone, classification: calculation ? 'DETERMINISTIC_FINANCIAL_CALCULATION' : 'FINANCIAL_EVIDENCE_INTERPRETATION',
      statement, evidence: points.map(([point, name]) => ref(point, name)), ...(calculation ? { calculation } : {}) })
  }
  const revenue = current('revenue')
  const income = current('operatingIncome')
  const cashFlow = current('operatingCashFlow')
  const capex = current('capitalExpenditure')
  const fcf = current('freeCashFlow')
  if (comparable(revenue, income) && revenue.value > 0) {
    add('operatingMargin', 'Operating profitability', income.value > 0 ? 'SUPPORTING' : 'COUNTERARGUMENT',
      income.value > 0 ? 'Annual operations were profitable. Competitive durability still requires review.' : 'Annual operations did not produce positive operating income.',
      [[income, 'Operating income'], [revenue, 'Revenue']], { formula: 'Operating income / revenue × 100', value: income.value / revenue.value * 100, unit: 'percent' })
  }
  const fcfReconciled = reconciledCashFlow(fcf, cashFlow, capex)
  if (fcfReconciled) {
    add('freeCashFlow', 'Cash generation after cash expenditure', fcf.value > 0 ? 'SUPPORTING' : 'COUNTERARGUMENT',
      fcf.value > 0 ? 'Reported operating cash exceeded the defined cash expenditure. Other financing commitments and future reinvestment remain relevant.' : 'Operating cash did not exceed the defined cash expenditure.',
      [[cashFlow, 'Operating cash flow'], [capex, 'Cash expenditure']], { formula: 'Operating cash flow − defined cash expenditure', value: fcf.value, unit: 'USD' })
    const repurchases = current('shareRepurchases')
    if (comparable(fcf, repurchases) && repurchases.value >= 0 && fcf.value > 0) add('repurchases', 'Capital returned versus free cash flow', 'REVIEW',
      'Compare repurchases with annual free cash flow; this alone does not establish effective capital allocation or funding sources.',
      [[repurchases, 'Cash repurchases'], [fcf, 'Free cash flow']], { formula: 'Cash repurchases / free cash flow × 100', value: repurchases.value / fcf.value * 100, unit: 'percent' })
  }
  for (const [key, label] of [['revenue', 'Revenue'], ['netIncome', 'Net income'], ['freeCashFlow', 'Free cash flow']]) {
    const latest = current(key)
    const prior = packet.metrics?.[key]?.history?.annual?.find(point => Date.parse(latest?.start) - Date.parse(point.end) === DAY)
    const days = (Date.parse(prior?.end) - Date.parse(prior?.start)) / DAY + 1
    const latestDays = (Date.parse(latest?.end) - Date.parse(latest?.start)) / DAY + 1
    if (!latest || !boundObservation(prior, packet, 'USD') || !/^10-K(?:\/A)?$/.test(prior.form) || prior.value <= 0 || latest.concept !== prior.concept || latest.taxonomy !== prior.taxonomy || days < 350 || days > 380 || Math.abs(latestDays - days) > 7) continue
    if (key === 'freeCashFlow' && (!fcfReconciled || !reconciledCashFlow(prior, prior.derivation?.inputs?.operatingCashFlow, prior.derivation?.inputs?.capitalExpenditure))) continue
    const growth = (latest.value / prior.value - 1) * 100
    add(`${key}Growth`, `${label} trend`, growth < 0 ? 'COUNTERARGUMENT' : growth > 0 ? 'SUPPORTING' : 'REVIEW',
      growth < 0 ? `${label} declined across consecutive reported fiscal years; reassess the thesis.` : `${label} ${growth > 0 ? 'increased' : 'was unchanged'} across these consecutive reported fiscal years; future growth remains uncertain.`,
      [[latest, 'Latest year'], [prior, 'Prior year']], { formula: '(Latest annual value / prior annual value − 1) × 100', value: growth, unit: 'percent' })
  }
  const cash = packet.metrics?.cashAndCashEquivalents?.periods?.instant
  const debt = packet.metrics?.debt?.periods?.instant
  const debtComponents = ['currentLongTermDebt', 'noncurrentLongTermDebt', 'shortTermBorrowings'].map(key => debt?.derivation?.inputs?.[key])
  const completeDebt = debtComponents.every(point => comparable(point, debt) && boundObservation(point, packet, 'USD') && point.value >= 0)
    && debtComponents.reduce((sum, point) => sum + point.value, 0) === debt?.value
  if (boundObservation(cash, packet, 'USD') && boundObservation(debt, packet, 'USD') && comparable(cash, debt)
    && completeDebt && !cash.start && !debt.start && cash.value >= 0 && debt.value >= 0) {
    add('debtAndCash', 'Defined borrowing versus cash', debt.value > cash.value ? 'COUNTERARGUMENT' : 'REVIEW',
      debt.value > cash.value ? 'Defined borrowing exceeds cash and cash equivalents. Review liquidity, leases, maturities and other commitments.' : 'Cash covers defined borrowing at this reporting date; other financing commitments require review.',
      [[debt, 'Defined debt'], [cash, 'Cash and equivalents']], { formula: 'Defined borrowing − cash and equivalents', value: debt.value - cash.value, unit: 'USD' })
  }
  const sections = isValidFilingEvidence(packet, filingEvidence) ? filingEvidence.sections : []
  const topics = filingTopics.map(topic => selectFilingTopic(sections, topic))
  const unresolved = [
    'Durability of competitive advantages, management execution and future growth require independent corroboration.',
    'Issuer-reported statements and selected excerpts are research leads; verify context and contrary evidence before drawing conclusions.',
    ...topics.filter(topic => topic.status === 'INSUFFICIENT_EVIDENCE').map(topic => `${topic.label}: supporting disclosure was not established.`),
  ]
  if (!signals.some(signal => signal.tone === 'COUNTERARGUMENT')) unresolved.push('Financial counterarguments require further review; their absence does not establish low risk.')
  if (!sections.length) unresolved.push('Complete identity-bound annual filing sections are unavailable.')
  if (sections.some(section => section.truncated)) unresolved.push('Long filing sections are bounded excerpts; additional disclosure may lie outside the retained text.')
  return { ...base, status: signals.length || sections.length ? 'EVIDENCE_REVIEW' : 'INSUFFICIENT_EVIDENCE', financialSignals: signals, filingTopics: topics, unresolved }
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
    researchAssessment: buildResearchAssessment(packet, filingEvidence),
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
      statement: 'The latest annual filing Business, Risk Factors and MD&A sections have bounded, cited issuer-reported text. Independent verification of durable competitive advantages and management execution is required.' })] : []),
  ])
  const risks = [
    Object.freeze({ key: 'modelSensitivity', classification: 'MODEL_RISK', statement: valuation.sensitivity?.boundary ?? valuation.limitations?.[0] ?? 'Review the evidence and assumptions underlying the valuation.' }),
    packet.metrics.debt?.periods?.instant?.value > packet.metrics.cashAndCashEquivalents?.periods?.instant?.value
      ? Object.freeze({ key: 'netDebtPosition', classification: 'FINANCIAL_EVIDENCE', statement: 'Defined debt components exceed reported cash and cash equivalents.',
        evidence: Object.freeze([evidenceReference(packet.metrics.debt.periods.instant), evidenceReference(packet.metrics.cashAndCashEquivalents.periods.instant)]) }) : null,
    Object.freeze({ key: 'qualitativeCoverage', classification: 'RESEARCH_GAP', statement: filingEvidenceValid
      ? 'Selected issuer disclosures are cited; independent verification of business drivers, competitive durability, management, regulation and catalysts remains incomplete.'
      : 'Business-model, competitive, management, regulatory and catalyst claims are not yet filing-cited.' }),
  ].filter(Boolean)
  const invalidationCriteria = Object.freeze([
    Object.freeze({ key: 'identityFailure', condition: 'Issuer identity binding becomes invalid or unavailable.', action: 'Suspend thesis.' }),
    Object.freeze({ key: 'evidenceStale', condition: 'Fundamental packet becomes STALE or unavailable.', action: 'Require evidence refresh before review.' }),
    Object.freeze({ key: 'fcfNonPositive', condition: 'Latest supported annual free cash flow is non-positive.', action: 'Invalidate current valuation model and reassess thesis.' }),
    Object.freeze({ key: 'annualDeteriorationReview', condition: 'Revenue or net income declines versus a comparable prior annual period, or annual operating income becomes non-positive.', action: 'Review financial deterioration and the original thesis assumptions.' }),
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
  return Object.freeze({ ...base, status: 'DRAFT_EVIDENCE_ONLY', issuer: packet.issuer, reviewFingerprint: reviewFingerprint(packet, valuation, filingEvidenceValid ? filingEvidence : null, base.researchAssessment),
    assumptionProfileVersion: valuation.assumptionProfileVersion, facts: Object.freeze(facts), qualitativeEvidence, interpretations,
    risks: Object.freeze(risks), invalidationCriteria, missingResearch, exitRule: filingEvidenceValid ? INVESTMENT_THESIS_EXIT_RULE : null,
    review: Object.freeze({ expectedHorizon: '5–10+ years', nextReviewAt: null, persistenceStatus: 'NOT_PERSISTED', versionHistory: Object.freeze([]) }) })
}
