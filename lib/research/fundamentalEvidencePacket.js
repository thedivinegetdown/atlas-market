import { SEC_ARCHIVES_BASE_URL } from './secEdgarClient.js'
import { FUNDAMENTAL_FILING_PROFILES, FUNDAMENTAL_SUPPORT_STATES } from './fundamentalIssuerRegistry.js'
import { getReviewedBorrowingDisclosure } from './reviewedBorrowingDisclosures.js'
import { getReviewedOperatingStatements, getReviewedRevenueScope } from './reviewedOperatingStatements.js'

export const FUNDAMENTAL_EVIDENCE_PACKET_VERSION = 'fundamental-evidence-packet-v1'
export const FUNDAMENTAL_EVIDENCE_CLASS = 'FUNDAMENTAL_RESEARCH_EVIDENCE'
export const FUNDAMENTAL_EVIDENCE_STATES = Object.freeze(['AVAILABLE', 'DEGRADED', 'UNAVAILABLE'])

const DURATION_METRICS = Object.freeze({
  revenue: { label: 'Revenue', concepts: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet'], unit: 'USD' },
  operatingIncome: { label: 'Operating income', concepts: ['OperatingIncomeLoss'], unit: 'USD' },
  netIncome: { label: 'Net income', concepts: ['NetIncomeLoss'], unit: 'USD' },
  dilutedEps: { label: 'Diluted EPS', concepts: ['EarningsPerShareDiluted'], unit: 'USD/shares' },
  weightedAverageDilutedShares: { label: 'Weighted-average diluted shares', concepts: ['WeightedAverageNumberOfDilutedSharesOutstanding'], unit: 'shares' },
  operatingCashFlow: { label: 'Operating cash flow', concepts: ['NetCashProvidedByUsedInOperatingActivities'], unit: 'USD' },
  capitalExpenditure: { label: 'Capital expenditure', concepts: ['PaymentsToAcquirePropertyPlantAndEquipment'], unit: 'USD' },
  shareRepurchases: { label: 'Common-stock repurchases', concepts: ['PaymentsForRepurchaseOfCommonStock'], unit: 'USD' },
})
// The broader SEC concept includes software and other intangibles. It is a
// separate research comparison basis, never a PP&E synonym or a decision input.
const PRODUCTIVE_ASSET_EXPENDITURE = Object.freeze({ label: 'Cash purchases of productive assets', concepts: ['PaymentsToAcquireProductiveAssets'], unit: 'USD' })
const STOCK_BASED_COMPENSATION = Object.freeze({ label: 'Share-based compensation', concepts: ['ShareBasedCompensation'], unit: 'USD' })
// Only use this bridge where the reviewed income statement classifies the two
// identified lines as the complete bridge between operations and pretax profit.
const OPERATING_INCOME_BRIDGE = {
  pretax: { label: 'Pretax income', concepts: ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest'], unit: 'USD' },
  interest: { label: 'Nonoperating interest expense', concepts: ['InterestExpenseNonoperating'], unit: 'USD' },
  other: { label: 'Other nonoperating income (expense), net', concepts: ['OtherNonoperatingIncomeExpense'], unit: 'USD' },
}
const NET_AND_TAX_OPERATING_BRIDGE = {
  net: DURATION_METRICS.netIncome,
  tax: { label: 'Income tax expense', concepts: ['IncomeTaxExpenseBenefit'], unit: 'USD' },
  interest: { label: 'Interest expense', concepts: ['InterestExpense'], unit: 'USD' },
  other: { label: 'Interest income and other, net', concepts: ['InterestAndOtherIncome'], unit: 'USD' },
}
const CAPITAL_CLAIM_DEFINITIONS = Object.freeze({
  preferredSharesIssued: { label: 'Preferred shares issued', concepts: ['PreferredStockSharesIssued'], unit: 'shares' },
  preferredEquity: { label: 'Preferred stock value', concepts: ['PreferredStockValue'], unit: 'USD' },
  preferredShares: { label: 'Preferred shares outstanding', concepts: ['PreferredStockSharesOutstanding'], unit: 'shares' },
  convertiblePreferredEquity: { label: 'Convertible preferred stock carrying value', concepts: ['ConvertiblePreferredStockNonredeemableOrRedeemableIssuerOptionValue'], unit: 'USD' },
  noncontrollingInterest: { label: 'Noncontrolling interest in consolidated equity', concepts: ['MinorityInterest'], unit: 'USD' },
  noncontrollingInterestInVIE: { label: 'Noncontrolling interest in variable interest entities', concepts: ['NoncontrollingInterestInVariableInterestEntity'], unit: 'USD' },
})
const VALUATION_OBLIGATION_DEFINITIONS = Object.freeze({
  commonShares: { label: 'Common shares outstanding at period end', concepts: ['CommonStockSharesOutstanding'], unit: 'shares' },
  consolidatedEquity: { label: 'Equity including noncontrolling interests', concepts: ['StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'], unit: 'USD' },
  parentEquity: { label: 'Equity attributable to parent', concepts: ['StockholdersEquity'], unit: 'USD' },
  financeLeaseCurrent: { label: 'Current finance lease liabilities', concepts: ['FinanceLeaseLiabilityCurrent'], unit: 'USD' },
  financeLeaseNoncurrent: { label: 'Noncurrent finance lease liabilities', concepts: ['FinanceLeaseLiabilityNoncurrent'], unit: 'USD' },
  operatingLeaseCurrent: { label: 'Current operating lease liabilities', concepts: ['OperatingLeaseLiabilityCurrent'], unit: 'USD' },
  operatingLeaseNoncurrent: { label: 'Noncurrent operating lease liabilities', concepts: ['OperatingLeaseLiabilityNoncurrent'], unit: 'USD' },
  purchaseCommitments: { label: 'Disclosed long-term purchase commitments', concepts: ['LongTermPurchaseCommitmentAmount'], unit: 'USD' },
  otherCommitments: { label: 'Disclosed other commitments', concepts: ['OtherCommitment'], unit: 'USD' },
  shortTermLeaseCommitments: { label: 'Disclosed short-term lease commitments', concepts: ['ShortTermLeaseCommitmentAmount'], unit: 'USD' },
  dividendPayable: { label: 'Declared dividends payable', concepts: ['DividendsPayableCurrent', 'DividendsPayableAmount'], unit: 'USD' },
})
const VALUATION_DILUTION_DEFINITIONS = Object.freeze({
  weightedAverageBasicShares: { label: 'Weighted-average basic shares', concepts: ['WeightedAverageNumberOfSharesOutstandingBasic'], unit: 'shares' },
  incrementalConvertibleDebtShares: { label: 'Diluted shares attributable to convertible debt', concepts: ['IncrementalCommonSharesAttributableToConversionOfDebtSecurities'], unit: 'shares' },
  incrementalConvertiblePreferredShares: { label: 'Diluted shares attributable to convertible preferred', concepts: ['IncrementalCommonSharesAttributableToConversionOfPreferredStock'], unit: 'shares' },
})
const MARKETABLE_SECURITIES = Object.freeze({ label: 'Current marketable securities', concepts: ['MarketableSecuritiesCurrent'], unit: 'USD' })

const CASH_DEFINITION = Object.freeze({ label: 'Cash and cash equivalents', concepts: ['CashAndCashEquivalentsAtCarryingValue'], unit: 'USD' })
const ASSETS_DEFINITION = Object.freeze({ label: 'Total assets', concepts: ['Assets'], unit: 'USD' })
const LIABILITIES_DEFINITION = Object.freeze({ label: 'Total liabilities', concepts: ['Liabilities'], unit: 'USD' })
const EQUITY_DEFINITION = Object.freeze({ label: 'Shareholders’ equity', concepts: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'], unit: 'USD' })
const SHARES_OUTSTANDING_DEFINITION = Object.freeze({ label: 'Common shares outstanding', taxonomy: 'dei', concepts: ['EntityCommonStockSharesOutstanding'], unit: 'shares' })
const FINANCE_LEASE_DEFINITIONS = Object.freeze({
  principalPayments: { label: 'Finance-lease principal payments', concepts: ['FinanceLeasePrincipalPayments'], unit: 'USD' },
  newRightOfUseAssets: { label: 'New finance-lease right-of-use assets', concepts: ['RightOfUseAssetObtainedInExchangeForFinanceLeaseLiability'], unit: 'USD' },
})
const DEBT_COMPONENTS = Object.freeze({
  currentLongTermDebt: { label: 'Current portion of long-term debt', concepts: ['LongTermDebtCurrent'], unit: 'USD' },
  noncurrentLongTermDebt: { label: 'Noncurrent long-term debt', concepts: ['LongTermDebtNoncurrent'], unit: 'USD' },
  shortTermBorrowings: { label: 'Short-term borrowings', concepts: ['ShortTermBorrowings', 'CommercialPaper'], unit: 'USD' },
})
const DEBT_DISCLOSURES = Object.freeze({
  reportedLongTermDebt: { label: 'Reported long-term debt including current portion', concepts: ['LongTermDebt'], unit: 'USD' },
  financeLeaseLiability: { label: 'Finance lease liability', concepts: ['FinanceLeaseLiability'], unit: 'USD' },
  operatingLeaseLiability: { label: 'Operating lease liability', concepts: ['OperatingLeaseLiability'], unit: 'USD' },
})

const PERIOD_KEYS = Object.freeze(['annual', 'quarterly', 'yearToDate'])
const SUPPORTED_FORMS = new Set(['10-K', '10-K/A', '10-Q', '10-Q/A'])
const FOREIGN_ANNUAL_FORMS = new Set(['20-F', '20-F/A'])
const FOREIGN_FILING_FORMS = new Set([...FOREIGN_ANNUAL_FORMS, '6-K', '6-K/A'])
const ANNUAL_ONLY = Object.freeze(['annual'])
function supportsForeignAnnualResearch(identity) {
  return identity?.filingProfile === FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER
    && identity?.supportState === FUNDAMENTAL_SUPPORT_STATES.ANNUAL_RESEARCH_SUPPORTED
    && identity.annualResearchProfile?.taxonomy === 'us-gaap' && identity.annualResearchProfile?.currency === 'USD'
}
function isoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const epoch = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(epoch) && new Date(epoch).toISOString().slice(0, 10) === value ? value : null
}
function normalizeCik(value) {
  const digits = typeof value === 'string' ? value.trim() : Number.isSafeInteger(value) ? String(value) : ''
  return /^\d{1,10}$/.test(digits) ? digits.padStart(10, '0') : null
}
const normalizedName = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(deepFreeze); Object.freeze(value) }
  return value
}

function filingUrl(cik, accessionNumber, primaryDocument = null) {
  const accession = String(accessionNumber ?? '')
  if (!/^\d{10}-\d{2}-\d{6}$/.test(accession)) return null
  const directory = `${SEC_ARCHIVES_BASE_URL}/${String(Number(cik))}/${accession.replaceAll('-', '')}`
  const safePrimary = typeof primaryDocument === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]*\.html?$/i.test(primaryDocument) && !primaryDocument.includes('..')
  return safePrimary ? `${directory}/${primaryDocument}` : `${directory}/`
}

function recentFilings(submissions = {}, identity) {
  const recent = submissions?.filings?.recent
  if (!recent || typeof recent !== 'object') return []
  const forms = Array.isArray(recent.form) ? recent.form : []
  const supported = supportsForeignAnnualResearch(identity) ? FOREIGN_FILING_FORMS : SUPPORTED_FORMS
  return forms.map((form, index) => ({
    accessionNumber: recent.accessionNumber?.[index] ?? null,
    form,
    filed: isoDate(recent.filingDate?.[index]),
    reportDate: isoDate(recent.reportDate?.[index]),
    primaryDocument: recent.primaryDocument?.[index] ?? null,
  })).filter((filing) => supported.has(filing.form) && filing.filed && /^\d{10}-\d{2}-\d{6}$/.test(String(filing.accessionNumber ?? '')))
    .map((filing) => ({ ...filing, sourceUrl: filingUrl(identity.cik, filing.accessionNumber, filing.primaryDocument) }))
}

function latestFiling(filings, family) {
  return filings.filter((filing) => filing.form === family || filing.form === `${family}/A`)
    .sort((left, right) => (right.reportDate ?? '').localeCompare(left.reportDate ?? '') || right.filed.localeCompare(left.filed) || right.form.localeCompare(left.form))[0] ?? null
}

function filingSummary(filings, foreignAnnual) {
  return foreignAnnual
    ? { latest20F: latestFiling(filings, '20-F'), latest6K: filings.filter((filing) => filing.form.startsWith('6-K'))
      .sort((left, right) => right.filed.localeCompare(left.filed) || right.accessionNumber.localeCompare(left.accessionNumber))[0] ?? null }
    : { latest10K: latestFiling(filings, '10-K'), latest10Q: latestFiling(filings, '10-Q') }
}

function durationDays(start, end) {
  const milliseconds = Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)
  return Number.isFinite(milliseconds) ? Math.round(milliseconds / 86_400_000) + 1 : null
}

function periodType(observation) {
  if (!observation.start) return 'instant'
  const days = durationDays(observation.start, observation.end)
  if ((observation.form.startsWith('10-K') || FOREIGN_ANNUAL_FORMS.has(observation.form)) && days >= 300 && days <= 380) return 'annual'
  if (observation.form.startsWith('10-Q') && days >= 70 && days <= 110) return 'quarterly'
  if (observation.form.startsWith('10-Q') && days >= 120 && days <= 300) return 'yearToDate'
  return null
}

function normalizeObservation(entry, taxonomy, concept, unit, identity, filingsByAccession) {
  const form = String(entry?.form ?? '').toUpperCase()
  const end = isoDate(entry?.end)
  const start = entry?.start == null ? null : isoDate(entry.start)
  const value = entry?.val
  const supported = supportsForeignAnnualResearch(identity) ? FOREIGN_ANNUAL_FORMS : SUPPORTED_FORMS
  if (!supported.has(form) || !end || (entry?.start != null && !start) || !Number.isFinite(value) || !isoDate(entry?.filed)
    || !/^\d{10}-\d{2}-\d{6}$/.test(String(entry?.accn ?? ''))) return null
  const observation = {
    value,
    taxonomy,
    concept,
    unit,
    accessionNumber: entry.accn,
    form,
    filed: entry.filed,
    fiscalYear: Number.isFinite(Number(entry.fy)) ? Number(entry.fy) : null,
    fiscalPeriod: entry.fp ?? null,
    start,
    end,
    frame: entry.frame ?? null,
    sourceUrl: filingsByAccession.get(entry.accn)?.sourceUrl ?? filingUrl(identity.cik, entry.accn),
  }
  return { ...observation, periodType: periodType(observation) }
}

function conceptObservations(companyFacts, definition, identity, filingsByAccession, issues) {
  const taxonomy = definition.taxonomy ?? 'us-gaap'
  const facts = companyFacts?.facts?.[taxonomy] ?? {}
  return definition.concepts.flatMap((concept, priority) => {
    const fact = facts[concept]
    if (!fact) return []
    const expected = fact.units?.[definition.unit]
    const otherUnits = Object.keys(fact.units ?? {}).filter((unit) => unit !== definition.unit)
    if (!Array.isArray(expected) && otherUnits.length) issues.push(`unit_mismatch:${concept}`)
    return (Array.isArray(expected) ? expected : []).map((entry) => normalizeObservation(entry, taxonomy, concept, definition.unit, identity, filingsByAccession))
      .filter(Boolean).map((observation) => ({ ...observation, conceptPriority: priority }))
  })
}

function samePeriod(left, right) {
  return left.start === right.start && left.end === right.end && left.unit === right.unit
}

function selectForEnd(observations, type, targetEnd, metricKey, issues) {
  const typed = observations.filter((observation) => observation.periodType === type)
  if (!typed.length) return null
  const endCandidates = typed.filter((item) => item.end === targetEnd)
  if (!endCandidates.length) return null
  const latestStart = endCandidates.map((item) => item.start ?? '').sort().at(-1)
  const periodCandidates = endCandidates.filter((item) => (item.start ?? '') === latestStart)
  const priority = Math.min(...periodCandidates.map((item) => item.conceptPriority))
  const preferredConcept = periodCandidates.find((item) => item.conceptPriority === priority)?.concept
  const preferred = periodCandidates.filter((item) => item.concept === preferredConcept)
  const latestFiled = preferred.map((item) => item.filed).sort().at(-1)
  const finalCandidates = preferred.filter((item) => item.filed === latestFiled)
  if (new Set(finalCandidates.map((item) => item.value)).size > 1) {
    issues.push(`conflicting_values:${metricKey}:${type}:${targetEnd}`)
    return null
  }
  const selected = finalCandidates.sort((left, right) => right.form.localeCompare(left.form) || right.accessionNumber.localeCompare(left.accessionNumber))[0]
  const incompatibleAlternative = periodCandidates.find((item) => item.concept !== selected.concept && samePeriod(item, selected) && item.value !== selected.value)
  if (incompatibleAlternative) {
    issues.push(`conflicting_concepts:${metricKey}:${type}:${targetEnd}`)
    return null
  }
  const prior = typed.filter((item) => samePeriod(item, selected) && (item.filed < selected.filed || item.accessionNumber !== selected.accessionNumber))
  const { conceptPriority, periodType: ignoredPeriodType, ...evidence } = selected
  void conceptPriority
  void ignoredPeriodType
  return {
    ...evidence,
    amended: selected.form.endsWith('/A'),
    restated: prior.some((item) => item.value !== selected.value),
    supersededObservationCount: prior.length,
  }
}

function selectLatest(observations, type, metricKey, issues) {
  const latestEnd = observations.filter((observation) => observation.periodType === type).map((item) => item.end).sort().at(-1)
  return latestEnd ? selectForEnd(observations, type, latestEnd, metricKey, issues) : null
}

function selectHistory(observations, type, metricKey, issues, limit = 5) {
  const ends = [...new Set(observations.filter((observation) => observation.periodType === type).map((item) => item.end))]
    .sort().reverse().slice(0, limit)
  return ends.map((end) => selectForEnd(observations, type, end, metricKey, issues)).filter(Boolean)
}

function screeningPeriodTargets(filings, generatedAt) {
  const annual = filings.latest10K ?? filings.latest20F
  const interim = filings.latest10Q && (!annual || filings.latest10Q.reportDate > annual.reportDate) ? filings.latest10Q : null
  const annualEnd = Date.parse(annual?.reportDate)
  const fiscalStart = Number.isFinite(annualEnd) ? new Date(annualEnd + 86_400_000).toISOString().slice(0, 10) : null
  return { annual, quarterly: interim, yearToDate: interim, instant: interim ?? annual, fiscalStart, asOf: generatedAt.slice(0, 10) }
}

function currentPeriodObservations(observations, type, targets) {
  const filing = targets[type]
  if (!filing) return []
  return observations.filter((item) => {
    if (item.accessionNumber !== filing.accessionNumber || item.end !== filing.reportDate || item.filed !== filing.filed || item.form !== filing.form) return false
    if (type === 'yearToDate') {
      return item.start === targets.fiscalStart && ['quarterly', 'yearToDate'].includes(item.periodType)
    }
    return item.periodType === type
  })
}

function selectCurrentPeriod(observations, type, targets, key, issues) {
  const candidates = currentPeriodObservations(observations, type, targets)
  if (new Set(candidates.map((item) => item.start)).size > 1) {
    issues.push(`ambiguous_period_start:${key}:${type}`)
    return null
  }
  // Q1 is both a discrete quarter and fiscal YTD. No subtraction of cumulative
  // cash flows across filings is inferred for later quarters.
  const typed = candidates.map((item) => ({ ...item, periodType: type }))
  const selected = targets[type] ? selectForEnd(typed, type, targets[type].reportDate, key, issues) : null
  if (!selected) return null
  const prior = observations.filter((item) => item.concept === selected.concept && samePeriod(item, selected) && item.filed < selected.filed)
  return { ...selected, restated: prior.some((item) => item.value !== selected.value), supersededObservationCount: prior.length }
}

function selectPriorYearToDate(observations, current, annual, targets, key, issues) {
  if (!current || !annual?.start || !targets.yearToDate) return null
  const filing = targets.yearToDate
  const days = durationDays(current.start, current.end)
  const candidates = observations.filter((point) => point.accessionNumber === filing.accessionNumber && point.form === filing.form
    && point.filed === filing.filed && point.start === annual.start && point.end < annual.end
    && ['quarterly', 'yearToDate'].includes(point.periodType) && Math.abs(durationDays(point.start, point.end) - days) <= 7)
  const ends = [...new Set(candidates.map(({ end }) => end))]
  if (ends.length !== 1) {
    if (ends.length > 1) issues.push(`ambiguous_prior_ytd:${key}`)
    return null
  }
  return selectForEnd(candidates.map((point) => ({ ...point, periodType: 'yearToDate' })), 'yearToDate', ends[0], key, issues)
}

function normalizeMetric(companyFacts, key, definition, identity, filingsByAccession, issues, types = PERIOD_KEYS, targets = null) {
  const observations = conceptObservations(companyFacts, definition, identity, filingsByAccession, issues)
    .filter((item) => !targets || item.filed <= targets.asOf)
  const periods = Object.fromEntries(types.map((type) => [type, targets ? selectCurrentPeriod(observations, type, targets, key, issues) : selectLatest(observations, type, key, issues)]))
  const history = Object.fromEntries(types.map((type) => [type, selectHistory(observations, type, key, issues)]))
  if (targets?.annual && types.includes('annual')) {
    const current = periods.annual
    const earlier = history.annual.filter((item) => item.end < targets.annual.reportDate)
    // Prefer the comparative fact from the same current 10-K when supplied.
    // Otherwise retain the earlier filed observation, with its own provenance.
    const priorEnd = current?.start ? new Date(Date.parse(current.start) - 86_400_000).toISOString().slice(0, 10) : null
    const comparatives = observations.filter((item) => item.accessionNumber === targets.annual.accessionNumber && item.periodType === 'annual' && item.end === priorEnd)
    if (comparatives.length) {
      const comparative = new Set(comparatives.map((item) => item.start)).size === 1 ? selectForEnd(comparatives, 'annual', priorEnd, key, issues) : null
      if (!comparative) issues.push(`annual_comparative_unavailable:${key}:${priorEnd}`)
      history.annual = [...(current ? [current] : []), ...(comparative ? [comparative] : []), ...earlier.filter((item) => item.end !== priorEnd)].slice(0, 5)
    } else history.annual = [...(current ? [current] : []), ...earlier].slice(0, 5)
  }
  return {
    key,
    label: definition.label,
    nature: types.includes('instant') ? 'instant' : 'duration',
    expectedUnit: definition.unit,
    periods,
    history,
    ...(targets?.valuationResearch && types.includes('yearToDate') ? { priorYearToDate: selectPriorYearToDate(observations, periods.yearToDate, periods.annual, targets, key, issues) } : {}),
  }
}

function screeningCapitalExpenditure(companyFacts, identity, filingsByAccession, issues, types, targets, primary) {
  function withBasis(metric, comparisonBasis) {
    const periods = Object.fromEntries(Object.entries(metric.periods).map(([period, observation]) => {
      if (observation?.value < 0) {
        issues.push(`negative_cash_expenditure:${period}`)
        return [period, null]
      }
      return [period, observation]
    }))
    const history = Object.fromEntries(Object.entries(metric.history).map(([period, observations]) => [period, observations.filter((observation) => observation.value >= 0)]))
    return { ...metric, periods, history, comparisonBasis }
  }
  if (primary.periods.annual || !targets.annual) return withBasis(primary, 'PPE_CASH_PURCHASES')
  const fact = companyFacts?.facts?.['us-gaap']?.PaymentsToAcquirePropertyPlantAndEquipment
  const currentPrimary = Object.values(fact?.units ?? {}).some((entries) => Array.isArray(entries) && entries.some((item) =>
    item.accn === targets.annual.accessionNumber && item.end === targets.annual.reportDate))
  // A competing or malformed PP&E value is an evidence conflict, not grounds
  // to select a broader concept. Use the broader definition only if absent.
  if (currentPrimary) return withBasis(primary, 'PPE_CASH_PURCHASES')
  const broader = normalizeMetric(companyFacts, 'capitalExpenditure', PRODUCTIVE_ASSET_EXPENDITURE, identity, filingsByAccession, issues, types, targets)
  return broader.periods.annual ? withBasis(broader, 'PRODUCTIVE_ASSET_CASH_PURCHASES') : withBasis(primary, 'PPE_CASH_PURCHASES')
}

function normalizedRevenue(companyFacts, identity, filingsByAccession, issues, types, targets, generatedAt) {
  const review = getReviewedRevenueScope(identity, targets, generatedAt)
  const read = definition => normalizeMetric(companyFacts, 'revenue', definition, identity, filingsByAccession, issues, types, targets)
  if (!review) return read(DURATION_METRICS.revenue)
  const totals = read({ label: 'Total revenue', concepts: ['Revenues'], unit: 'USD' })
  const sales = read({ label: 'Net sales', concepts: ['RevenueFromContractWithCustomerExcludingAssessedTax'], unit: 'USD' })
  function reconcile(total, netSales, filing) {
    if (!total) return null
    const other = filing.other[`${total.start}:${total.end}`]
    if (total.accessionNumber !== filing.accessionNumber || other === undefined) return null
    if (netSales?.accessionNumber !== filing.accessionNumber || netSales.start !== total.start || netSales.end !== total.end
      || netSales.value + other !== total.value) {
      issues.push(`reviewed_total_revenue_conflict:${total.periodType}:${total.end}`)
      return null
    }
    return { ...total, derivation: { formula: 'net sales + filed membership and other income', inputs: { netSales, other },
      provenance: { retrievedAt: filing.retrievedAt, documentSha256: filing.documentSha256 } } }
  }
  return { ...totals,
    periods: Object.fromEntries(types.map(period => [
      period, reconcile(totals.periods[period], sales.periods[period], period === 'annual' ? review.annual : review.current),
    ])),
    history: { annual: totals.history.annual.map(point => reconcile(point, sales.history.annual.find(
      sale => sale.start === point.start && sale.end === point.end), review.annual)).filter(Boolean) },
    ...(targets.valuationResearch ? { priorYearToDate: reconcile(totals.priorYearToDate, sales.priorYearToDate, review.current) } : {}),
  }
}

function normalizedShareholdersEquity(companyFacts, identity, filingsByAccession, issues, targets) {
  const equityIssues = []
  const original = normalizeMetric(companyFacts, 'shareholdersEquity', EQUITY_DEFINITION, identity, filingsByAccession, equityIssues, ['instant'], targets)
  const closingDate = targets?.instant?.reportDate
  const issue = `conflicting_concepts:shareholdersEquity:instant:${closingDate}`
  if (closingDate && !original.periods.instant && equityIssues.includes(issue)) {
    const read = (key, definition) => normalizeMetric(companyFacts, key, definition, identity, filingsByAccession, issues, ['instant'], targets).periods.instant
    const parent = read('parentEquity', VALUATION_OBLIGATION_DEFINITIONS.parentEquity)
    const consolidated = read('consolidatedEquity', VALUATION_OBLIGATION_DEFINITIONS.consolidatedEquity)
    const outside = read('noncontrollingInterest', CAPITAL_CLAIM_DEFINITIONS.noncontrollingInterest)
    if ([parent, consolidated, outside].every(point => point && point.accessionNumber === targets.instant.accessionNumber && point.end === closingDate)
      && parent.value + outside.value === consolidated.value) {
      issues.push(...equityIssues.filter(entry => entry !== issue))
      return { ...original, label: 'Equity including noncontrolling interests', periods: { ...original.periods, instant: { ...consolidated,
        derivation: { formula: 'parent equity + noncontrolling interests = consolidated equity', inputs: { parent, outside } },
      } } }
    }
  }
  issues.push(...equityIssues)
  return original
}

function reviewedOperatingIncome(companyFacts, identity, filingsByAccession, issues, targets, types, generatedAt, original) {
  const review = getReviewedOperatingStatements(identity, targets, generatedAt)
  if (!review) return original
  const definitions = review.pretaxFromNetPlusTax ? NET_AND_TAX_OPERATING_BRIDGE : OPERATING_INCOME_BRIDGE
  const inputs = Object.fromEntries(Object.entries(definitions).map(([key, definition]) => [key,
    normalizeMetric(companyFacts, key, definition, identity, filingsByAccession, issues, types, targets)]))
  const anchor = inputs.pretax ?? inputs.net
  function derive(point, reviewFiling, find, direct) {
    if (!point || point.accessionNumber !== reviewFiling.accessionNumber) return null
    const interest = find(inputs.interest)
    const other = find(inputs.other)
    const tax = inputs.tax ? find(inputs.tax) : null
    const aligned = [interest, other, ...(inputs.tax ? [tax] : [])].every(input => input && input.accessionNumber === point.accessionNumber
      && input.start === point.start && input.end === point.end && input.unit === 'USD')
    if (!aligned) return null
    const pretax = inputs.tax ? { ...point, value: point.value + tax.value, taxonomy: 'derived', concept: 'AtlasPretaxIncome',
      derivation: { formula: 'GAAP net income + income tax expense', inputs: { net: point, tax } } } : point
    const value = pretax.value + interest.value - other.value
    if (direct?.accessionNumber === pretax.accessionNumber && direct.value !== value) {
      issues.push(`conflicting_values:operatingIncome:${pretax.periodType}:${pretax.end}`)
      return null
    }
    return {
      ...pretax, value, taxonomy: 'derived', concept: 'AtlasOperatingIncomeBridge',
      derivation: { formula: 'pretax income + nonoperating interest expense − net other nonoperating income', inputs: { pretax, interest, other },
        provenance: { retrievedAt: reviewFiling.retrievedAt, documentSha256: reviewFiling.documentSha256 } },
    }
  }
  const periods = Object.fromEntries(types.map(period => {
    const pick = metric => metric.periods[period]
    return [period, derive(pick(anchor), period === 'annual' ? review.annual : review.current, pick, pick(original))]
  }))
  const annual = anchor.history.annual.map(pretax => {
    const find = metric => metric.history.annual.find(point => point.start === pretax.start && point.end === pretax.end)
    return derive(pretax, review.annual, find, find(original))
  }).filter(Boolean)
  return { ...original, periods, history: { ...original.history, annual },
    ...(targets.valuationResearch ? {
      priorYearToDate: derive(anchor.priorYearToDate, review.current, metric => metric.priorYearToDate, original.priorYearToDate),
    } : {}),
  }
}

function reviewedShortTermDebt(companyFacts, identity, filingsByAccession, issues, targets, review, currentDebt) {
  const { grossMaturities, commercialPaper, carryingMaturities, section, basis } = review.shortTermPresentation
  const inputs = Object.fromEntries(DEBT_COMPONENTS.shortTermBorrowings.concepts.map(concept => [
    concept, normalizeMetric(companyFacts, 'shortTermBorrowings', { ...DEBT_COMPONENTS.shortTermBorrowings, concepts: [concept] },
      identity, filingsByAccession, issues, ['instant'], targets).periods.instant,
  ]))
  if (inputs.ShortTermBorrowings?.value !== grossMaturities + commercialPaper
    || inputs.CommercialPaper?.value !== commercialPaper || currentDebt?.value !== carryingMaturities) {
    issues.push('reviewed_short_term_debt_presentation_conflict')
    return null
  }
  return { ...inputs.CommercialPaper, provenance: { section, basis, retrievedAt: review.retrievedAt, documentSha256: review.documentSha256 } }
}

function reviewedUsdInstant(key, fact, review) {
  return {
    value: fact.value, unit: 'USD', start: null, end: review.reportDate,
    taxonomy: 'filing-disclosure', concept: key,
    accessionNumber: review.accessionNumber, form: review.form, filed: review.filed, sourceUrl: review.sourceUrl,
    provenance: { section: fact.section, basis: fact.basis, retrievedAt: review.retrievedAt, documentSha256: review.documentSha256 },
  }
}

function aggregateDebt(companyFacts, identity, filingsByAccession, issues, targets, generatedAt) {
  const review = targets ? getReviewedBorrowingDisclosure(identity, targets.instant, generatedAt) : null
  const components = Object.fromEntries(Object.entries(DEBT_COMPONENTS).map(([key, definition]) => [key,
    key === 'shortTermBorrowings' && review?.shortTermPresentation ? null
      : normalizeMetric(companyFacts, key, definition, identity, filingsByAccession, issues, ['instant'], targets).periods.instant]))
  if (review?.shortTermPresentation) {
    components.shortTermBorrowings = reviewedShortTermDebt(companyFacts, identity, filingsByAccession, issues, targets, review, components.currentLongTermDebt)
  }
  let reviewedConflict = false
  for (const [key, fact] of Object.entries(review?.components ?? {})) {
    const hasConflictingTags = issues.some(issue => issue.includes(`:${key}:`)
      || DEBT_COMPONENTS[key].concepts.some(concept => issue === `unit_mismatch:${concept}`))
    if (hasConflictingTags || (components[key] && components[key].value !== fact.value)) {
      reviewedConflict = true
      continue
    }
    components[key] ??= reviewedUsdInstant(key, fact, review)
  }
  if (reviewedConflict) issues.push('reviewed_borrowing_components_conflict')
  const available = Object.values(components).filter(Boolean)
  const end = available.map((item) => item.end).sort().at(-1) ?? null
  const disclosures = targets ? Object.fromEntries(Object.entries(DEBT_DISCLOSURES).map(([key, definition]) => [key,
    normalizeMetric(companyFacts, key, definition, identity, filingsByAccession, issues, ['instant'], targets).periods.instant])) : null
  const reported = disclosures?.reportedLongTermDebt
  const current = components.currentLongTermDebt
  const noncurrent = components.noncurrentLongTermDebt
  const bridge = review?.faceToCarrying
  const faceBridge = reported && bridge && reported.value === bridge.faceValue ? {
    ...bridge, unit: 'USD', value: bridge.faceValue - bridge.netDiscountAndIssuanceCosts,
    sourceUrl: review.sourceUrl, accessionNumber: review.accessionNumber, end: review.reportDate,
    retrievedAt: review.retrievedAt, documentSha256: review.documentSha256,
  } : null
  const reportedMismatch = Boolean(reported && current && noncurrent && (faceBridge?.value ?? reported.value) !== current.value + noncurrent.value)
  if (reportedMismatch) issues.push('reported_long_term_debt_components_conflict')
  const aligned = end && available.length === Object.keys(DEBT_COMPONENTS).length
    && !reportedMismatch && !reviewedConflict && (!bridge || faceBridge)
    && available.every((item) => item.end === end && item.unit === 'USD' && item.accessionNumber === available[0].accessionNumber && (!targets || item.value >= 0))
  if (!aligned) issues.push('debt_components_incomplete_or_misaligned')
  return {
    key: 'debt', label: 'Debt', nature: 'derived-instant', expectedUnit: 'USD',
    definition: 'Current long-term debt + noncurrent long-term debt + short-term borrowings; absent components are never assumed to be zero.',
    periods: { instant: aligned ? {
      value: available.reduce((sum, item) => sum + item.value, 0), unit: 'USD', start: null, end,
      taxonomy: 'derived', concept: 'AtlasDebtComponents', accessionNumber: available[0].accessionNumber,
      form: available[0].form, filed: available[0].filed, fiscalYear: available[0].fiscalYear,
      fiscalPeriod: available[0].fiscalPeriod, sourceUrl: available[0].sourceUrl,
      derivation: { formula: 'currentLongTermDebt + noncurrentLongTermDebt + shortTermBorrowings', inputs: components },
    } : null },
    components,
    ...(disclosures ? { disclosures } : {}),
    ...(faceBridge ? { faceToCarrying: faceBridge } : {}),
  }
}

function freeCashFlow(operatingCashFlow, capitalExpenditure, issues, types = PERIOD_KEYS) {
  const periods = {}
  for (const type of types) {
    const operating = operatingCashFlow.periods[type]
    const capex = capitalExpenditure.periods[type]
    const aligned = operating && capex && operating.unit === 'USD' && capex.unit === 'USD'
      && operating.start === capex.start && operating.end === capex.end && operating.accessionNumber === capex.accessionNumber
    if (!aligned && (operating || capex)) issues.push(`free_cash_flow_inputs_misaligned:${type}`)
    periods[type] = aligned ? {
      value: operating.value - capex.value,
      unit: 'USD', start: operating.start, end: operating.end, taxonomy: 'derived', concept: 'AtlasFreeCashFlow',
      accessionNumber: operating.accessionNumber, form: operating.form, filed: operating.filed,
      fiscalYear: operating.fiscalYear, fiscalPeriod: operating.fiscalPeriod, sourceUrl: operating.sourceUrl,
      derivation: { formula: 'operatingCashFlow - capitalExpenditure', inputs: { operatingCashFlow: operating, capitalExpenditure: capex } },
    } : null
  }
  const annualCapitalExpenditure = new Map((capitalExpenditure.history?.annual ?? []).map((item) => [`${item.start}:${item.end}:${item.accessionNumber}`, item]))
  const annualHistory = (operatingCashFlow.history?.annual ?? []).flatMap((operating) => {
    const capex = annualCapitalExpenditure.get(`${operating.start}:${operating.end}:${operating.accessionNumber}`)
    if (!capex || operating.unit !== 'USD' || capex.unit !== 'USD') return []
    return [{
      value: operating.value - capex.value, unit: 'USD', start: operating.start, end: operating.end,
      taxonomy: 'derived', concept: 'AtlasFreeCashFlow', accessionNumber: operating.accessionNumber,
      form: operating.form, filed: operating.filed, fiscalYear: operating.fiscalYear, fiscalPeriod: operating.fiscalPeriod,
      sourceUrl: operating.sourceUrl,
      derivation: { formula: 'operatingCashFlow - capitalExpenditure', inputs: { operatingCashFlow: operating, capitalExpenditure: capex } },
    }]
  })
  return { key: 'freeCashFlow', label: 'Free cash flow', nature: 'derived-duration', expectedUnit: 'USD', periods, history: { annual: annualHistory } }
}

export function annualGrowth(metric, issues, screeningOnly = false) {
  const [latest, prior] = metric?.history?.annual ?? []
  if (!latest || !prior) return null
  if (screeningOnly && (!metric.periods.annual || latest.accessionNumber !== metric.periods.annual.accessionNumber
    || latest.concept !== prior.concept || Math.abs(durationDays(latest.start, latest.end) - durationDays(prior.start, prior.end)) > 7)) {
    issues.push(`annual_growth_comparison_basis_mismatch:${metric.key}`)
    return null
  }
  if (Date.parse(latest.start) - Date.parse(prior.end) !== 86_400_000) {
    issues.push(`annual_growth_period_gap:${metric.key}`)
    return null
  }
  if (latest.unit !== prior.unit) {
    issues.push(`growth_unit_mismatch:${metric.key}`)
    return null
  }
  if (prior.value === 0) {
    issues.push(`growth_denominator_zero:${metric.key}`)
    return null
  }
  if (prior.value < 0 || latest.value < 0) {
    issues.push(`growth_not_meaningful_nonpositive:${metric.key}`)
    return null
  }
  return {
    key: metric.key, label: `${metric.label} annual growth`, value: ((latest.value / prior.value) - 1) * 100,
    unit: 'percent', latestEnd: latest.end, priorEnd: prior.end,
    derivation: { formula: '(latestAnnual / priorAnnual - 1) * 100', inputs: { latest, prior } },
  }
}

function buildGrowth(metrics, issues, screeningOnly = false) {
  return Object.fromEntries(['revenue', 'operatingIncome', 'netIncome', 'dilutedEps', 'weightedAverageDilutedShares', 'operatingCashFlow', 'freeCashFlow']
    .map((key) => [key, annualGrowth(metrics[key], issues, screeningOnly)]))
}

export function derivedRatio({ key, label, numerator, denominator, unit, formula, issues }) {
  if (!numerator || !denominator) return null
  const aligned = numerator.start === denominator.start && numerator.end === denominator.end
    && numerator.accessionNumber === denominator.accessionNumber
  if (!aligned) {
    issues.push(`ratio_inputs_misaligned:${key}`)
    return null
  }
  if (denominator.value === 0) {
    issues.push(`ratio_denominator_zero:${key}`)
    return null
  }
  const multiplier = unit === 'percent' ? 100 : 1
  return {
    key, label, value: (numerator.value / denominator.value) * multiplier, unit,
    start: numerator.start, end: numerator.end, taxonomy: 'derived', concept: `Atlas${key[0].toUpperCase()}${key.slice(1)}`,
    accessionNumber: numerator.accessionNumber, form: numerator.form, filed: numerator.filed,
    fiscalYear: numerator.fiscalYear, fiscalPeriod: numerator.fiscalPeriod, sourceUrl: numerator.sourceUrl,
    derivation: { formula, inputs: { numerator, denominator } },
  }
}

function buildOperatingMargins(metrics, issues, annualFiling = null) {
  function annual(key) {
    const observation = metrics[key].periods.annual
    if (!annualFiling || !observation) return observation
    return observation.accessionNumber === annualFiling.accessionNumber && observation.end === annualFiling.reportDate
      && observation.unit === 'USD' && observation.sourceUrl === annualFiling.sourceUrl ? observation : null
  }
  const revenue = annual('revenue')
  return {
    operatingMargin: derivedRatio({ key: 'operatingMargin', label: 'Operating margin', numerator: annual('operatingIncome'),
      denominator: revenue, unit: 'percent', formula: 'operatingIncome / revenue', issues }),
    netMargin: derivedRatio({ key: 'netMargin', label: 'Net margin', numerator: annual('netIncome'),
      denominator: revenue, unit: 'percent', formula: 'netIncome / revenue', issues }),
    freeCashFlowMargin: derivedRatio({ key: 'freeCashFlowMargin', label: 'Free-cash-flow margin', numerator: annual('freeCashFlow'),
      denominator: revenue, unit: 'percent', formula: 'freeCashFlow / revenue', issues }),
  }
}

function buildRatios(metrics, issues) {
  const debt = metrics.debt.periods.instant
  const equity = metrics.shareholdersEquity.periods.instant
  const negativeEquity = equity?.value < 0
  if (debt && negativeEquity) issues.push('ratio_denominator_negative:debtToEquity')
  return {
    ...buildOperatingMargins(metrics, issues),
    debtToEquity: negativeEquity ? null : derivedRatio({ key: 'debtToEquity', label: 'Debt to equity', numerator: debt,
      denominator: equity, unit: 'ratio', formula: 'debt / shareholdersEquity', issues }),
  }
}

function matchesIssuerName(name, identity) {
  const candidate = normalizedName(name)
  return Boolean(candidate) && [identity.issuer, ...(identity.verifiedFilingNames ?? []).map((entry) => entry.name)]
    .some((verifiedName) => normalizedName(verifiedName) === candidate)
}

function identityMatches(identity, submissions, companyFacts) {
  const cikMatches = normalizeCik(submissions?.cik) === identity.cik && normalizeCik(companyFacts?.cik) === identity.cik
  const issuerMatches = matchesIssuerName(submissions?.name, identity) && matchesIssuerName(companyFacts?.entityName, identity)
  const tickerMatches = Array.isArray(submissions?.tickers) && submissions.tickers.map((ticker) => String(ticker).toUpperCase()).includes(identity.tickers[0])
  return { valid: cikMatches && issuerMatches && tickerMatches, cikMatches, issuerMatches, tickerMatches }
}

function normalizeFinanceLeases(companyFacts, identity, filingsByAccession) {
  const issues = []
  const metrics = Object.fromEntries(Object.entries(FINANCE_LEASE_DEFINITIONS).map(([key, definition]) => [key,
    normalizeMetric(companyFacts, key, definition, identity, filingsByAccession, issues, ['annual'])]))
  return { metrics, issues: [...new Set(issues)].sort() }
}

function submissionsIdentityMatches(identity, submissions) {
  return normalizeCik(submissions?.cik) === identity.cik
    && matchesIssuerName(submissions?.name, identity)
    && Array.isArray(submissions?.tickers)
    && submissions.tickers.map((ticker) => String(ticker).toUpperCase()).includes(identity.tickers[0])
}

function freshness(latestFiled, generatedAt, foreignAnnual) {
  const filedAt = Date.parse(`${latestFiled}T00:00:00Z`)
  const duration = Date.parse(generatedAt) - filedAt
  if (!latestFiled || !Number.isFinite(duration) || duration < 0) return { status: 'UNKNOWN', ageDays: null }
  const maximumFreshAgeDays = foreignAnnual ? 400 : 130
  const ageDays = Math.floor(duration / 86_400_000)
  return { status: ageDays <= maximumFreshAgeDays ? 'FRESH' : ageDays <= 550 ? 'AGING' : 'STALE', ageDays,
    freshThrough: new Date(filedAt + (maximumFreshAgeDays + 1) * 86_400_000 - 1).toISOString() }
}

export function buildFundamentalEvidencePacket({ symbol, identity, acquisition, generatedAt = new Date().toISOString(), screeningOnly = false, valuationResearchOnly = false } = {}) {
  const issues = []
  const strictPeriods = screeningOnly || valuationResearchOnly
  const foreignAnnual = supportsForeignAnnualResearch(identity)
  const unavailableFilings = filingSummary([], foreignAnnual)
  const submissionsResult = acquisition?.submissions
  const companyFactsResult = acquisition?.companyFacts
  const submissions = submissionsResult?.ok ? structuredClone(submissionsResult.data) : null
  const companyFacts = companyFactsResult?.ok ? structuredClone(companyFactsResult.data) : null
  const unavailableReasons = [submissionsResult, companyFactsResult].filter((result) => !result?.ok).map((result) => result?.code ?? 'sec_evidence_unavailable')
  const retryAfterSeconds = Math.max(0, ...[submissionsResult, companyFactsResult]
    .filter((result) => result?.code === 'sec_rate_limited' && Number.isSafeInteger(result.retryAfterSeconds))
    .map((result) => result.retryAfterSeconds))
  const sourceRetrievalTimes = { submissions: submissionsResult?.ok ? submissionsResult.retrievedAt ?? null : null,
    companyFacts: companyFactsResult?.ok ? companyFactsResult.retrievedAt ?? null : null }
  const retrievedAt = Object.values(sourceRetrievalTimes).filter((time) => typeof time === 'string' && Number.isFinite(Date.parse(time)))
    .sort((left, right) => Date.parse(left) - Date.parse(right)).at(-1) ?? null
  const sourceUrls = { submissions: submissionsResult?.sourceUrl ?? null, companyFacts: companyFactsResult?.sourceUrl ?? null }
  const base = {
    version: FUNDAMENTAL_EVIDENCE_PACKET_VERSION,
    evidenceClass: FUNDAMENTAL_EVIDENCE_CLASS,
    symbol,
    ...(screeningOnly ? { screeningOnly: true } : {}),
    ...(valuationResearchOnly ? { valuationResearchOnly: true } : {}),
    issuer: { symbol, name: identity?.issuer ?? null, cik: identity?.cik ?? null, regulator: identity?.regulator ?? null,
      exchange: identity?.exchange ?? null, mic: identity?.mic ?? null, filingProfile: identity?.filingProfile ?? null },
    retrievedAt,
    generatedAt,
    sourceRetrievalTimes,
    sourceUrls,
    ...(retryAfterSeconds > 0 ? { retryAfterSeconds } : {}),
    ...(foreignAnnual ? { reportingBasis: identity.annualResearchProfile } : {}),
    boundaries: { readOnly: true, researchOnly: true, governedTradingAuthority: false, paperDecisionAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER', humanReviewRequired: true },
  }
  if (!identity || symbol !== identity.tickers?.[0] || (identity.filingProfile === FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER && !foreignAnnual)) {
    return deepFreeze({ ...base, status: 'UNAVAILABLE', identity: { valid: false }, filings: unavailableFilings, metrics: {}, ratios: {},
      completeness: { available: [], missing: [], ratio: 0 }, freshness: { status: 'UNKNOWN', ageDays: null }, issues: ['fundamental_identity_unavailable'] })
  }
  if (unavailableReasons.length === 2) {
    return deepFreeze({ ...base, status: 'UNAVAILABLE', identity: { valid: false }, filings: unavailableFilings, metrics: {}, ratios: {},
      completeness: { available: [], missing: [], ratio: 0 }, freshness: { status: 'UNKNOWN', ageDays: null }, issues: [...new Set(unavailableReasons)].sort() })
  }
  if (!submissions || !companyFacts) {
    const partialFilings = submissions && submissionsIdentityMatches(identity, submissions) ? recentFilings(submissions, identity) : []
    const filings = filingSummary(partialFilings, foreignAnnual)
    const latestFiled = [filings.latest20F?.filed, filings.latest10K?.filed, filings.latest10Q?.filed].filter(Boolean).sort().at(-1) ?? null
    return deepFreeze({ ...base, status: 'DEGRADED', identity: { valid: false, submissionsValid: partialFilings.length > 0 }, filings, metrics: {}, ratios: {},
      completeness: { available: [], missing: [], ratio: 0 }, freshness: freshness(latestFiled, generatedAt, foreignAnnual), issues: unavailableReasons })
  }
  const identityStatus = identityMatches(identity, submissions, companyFacts)
  if (!identityStatus.valid) {
    return deepFreeze({ ...base, status: 'UNAVAILABLE', identity: identityStatus, filings: unavailableFilings, metrics: {}, ratios: {},
      completeness: { available: [], missing: [], ratio: 0 }, freshness: { status: 'UNKNOWN', ageDays: null }, issues: ['sec_issuer_identity_mismatch'] })
  }

  const filingList = recentFilings(submissions, identity).filter((filing) => !strictPeriods
    || (filing.reportDate && filing.reportDate <= filing.filed && filing.filed <= generatedAt.slice(0, 10)))
  const filingsByAccession = new Map(filingList.map((filing) => [filing.accessionNumber, filing]))
  const filings = filingSummary(filingList, foreignAnnual)
  if (foreignAnnual && !filings.latest20F) issues.push('latest_20f_missing')
  if (!foreignAnnual && !filings.latest10K) issues.push('latest_10k_missing')
  if (!foreignAnnual && !filings.latest10Q) issues.push('latest_10q_missing')
  const types = foreignAnnual ? ANNUAL_ONLY : PERIOD_KEYS
  const targets = strictPeriods ? { ...screeningPeriodTargets(filings, generatedAt), valuationResearch: valuationResearchOnly } : null
  const metrics = Object.fromEntries(Object.entries(DURATION_METRICS).map(([key, definition]) => [key,
    key === 'revenue' ? normalizedRevenue(companyFacts, identity, filingsByAccession, issues, types, targets, generatedAt)
      : normalizeMetric(companyFacts, key, definition, identity, filingsByAccession, issues, types, targets)]))
  metrics.operatingIncome = reviewedOperatingIncome(companyFacts, identity, filingsByAccession, issues, targets, types, generatedAt, metrics.operatingIncome)
  if (targets) metrics.capitalExpenditure = screeningCapitalExpenditure(companyFacts, identity, filingsByAccession, issues, types, targets, metrics.capitalExpenditure)
  metrics.cashAndCashEquivalents = normalizeMetric(companyFacts, 'cashAndCashEquivalents', CASH_DEFINITION, identity, filingsByAccession, issues, ['instant'], targets)
  metrics.assets = normalizeMetric(companyFacts, 'assets', ASSETS_DEFINITION, identity, filingsByAccession, issues, ['instant'], targets)
  metrics.liabilities = normalizeMetric(companyFacts, 'liabilities', LIABILITIES_DEFINITION, identity, filingsByAccession, issues, ['instant'], targets)
  metrics.shareholdersEquity = normalizedShareholdersEquity(companyFacts, identity, filingsByAccession, issues, targets)
  if (!foreignAnnual) metrics.sharesOutstanding = normalizeMetric(companyFacts, 'sharesOutstanding', SHARES_OUTSTANDING_DEFINITION, identity, filingsByAccession, issues, ['instant'])
  metrics.debt = aggregateDebt(companyFacts, identity, filingsByAccession, issues, targets, generatedAt)
  metrics.freeCashFlow = freeCashFlow(metrics.operatingCashFlow, metrics.capitalExpenditure, issues, types)
  if (valuationResearchOnly) {
    metrics.shareBasedCompensation = normalizeMetric(companyFacts, 'shareBasedCompensation', STOCK_BASED_COMPENSATION, identity, filingsByAccession, issues, types, targets)
    metrics.marketableSecurities = normalizeMetric(companyFacts, 'marketableSecurities', MARKETABLE_SECURITIES, identity, filingsByAccession, issues, ['instant'], targets)
    metrics.shortTermInvestments = normalizeMetric(companyFacts, 'shortTermInvestments', { label: 'Short-term investments', concepts: ['ShortTermInvestments'], unit: 'USD' }, identity, filingsByAccession, issues, ['instant'], targets)
    metrics.financeLeasePrincipalPayments = normalizeMetric(companyFacts, 'financeLeasePrincipalPayments', FINANCE_LEASE_DEFINITIONS.principalPayments, identity, filingsByAccession, issues, types, targets)
    metrics.newFinanceLeaseAssets = normalizeMetric(companyFacts, 'newFinanceLeaseAssets', FINANCE_LEASE_DEFINITIONS.newRightOfUseAssets, identity, filingsByAccession, issues, types, targets)
    for (const [key, definition] of Object.entries({ ...CAPITAL_CLAIM_DEFINITIONS, ...VALUATION_OBLIGATION_DEFINITIONS })) {
      metrics[key] = normalizeMetric(companyFacts, key, definition, identity, filingsByAccession, issues, ['instant'], targets)
    }
    const review = getReviewedBorrowingDisclosure(identity, targets.instant, generatedAt)
    for (const [key, fact] of Object.entries(review?.commitments ?? {})) {
      metrics[key] = { key, label: fact.label, nature: 'instant', expectedUnit: 'USD', periods: { instant: reviewedUsdInstant(key, fact, review) }, history: {} }
    }
    for (const [key, definition] of Object.entries(VALUATION_DILUTION_DEFINITIONS)) {
      metrics[key] = normalizeMetric(companyFacts, key, definition, identity, filingsByAccession, issues, key === 'weightedAverageBasicShares' ? ['annual', 'quarterly'] : ['quarterly'], targets)
    }
  }
  const ratios = foreignAnnual
    ? (filings.latest20F ? buildOperatingMargins(metrics, issues, filings.latest20F) : {})
    : buildRatios(metrics, issues)
  const growth = buildGrowth(metrics, issues, strictPeriods)
  // Optional comparison evidence has its own availability. Its absence must
  // never change the established fundamental or valuation qualification gates.
  const comparisonIssues = []
  const stockBasedCompensation = normalizeMetric(companyFacts, 'stockBasedCompensation', STOCK_BASED_COMPENSATION,
    identity, filingsByAccession, comparisonIssues, ANNUAL_ONLY, targets ?? screeningPeriodTargets(filings, generatedAt))

  const expected = []
  const available = []
  for (const [metricKey, metric] of Object.entries(metrics)) {
    for (const [period, observation] of Object.entries(metric.periods)) {
      const key = `${metricKey}.${period}`
      expected.push(key)
      if (observation) {
        available.push(key)
        if (foreignAnnual && period === 'annual' && filings.latest20F
          && (observation.end !== filings.latest20F.reportDate || observation.accessionNumber !== filings.latest20F.accessionNumber)) {
          issues.push(`annual_observation_not_from_latest_20f:${metricKey}`)
        }
      }
    }
  }
  const missing = expected.filter((key) => !available.includes(key))
  const latestFiled = [filings.latest20F?.filed, filings.latest10K?.filed, filings.latest10Q?.filed].filter(Boolean).sort().at(-1) ?? null
  const freshnessState = freshness(latestFiled, generatedAt, foreignAnnual)
  if (freshnessState.status === 'STALE') issues.push('fundamental_evidence_stale')
  return deepFreeze({
    ...base,
    ...(valuationResearchOnly ? { valuationIndustryCode: /^\d{4}$/.test(String(submissions.sic ?? '')) ? String(submissions.sic) : null } : {}),
    status: issues.length || unavailableReasons.length || missing.length ? 'DEGRADED' : 'AVAILABLE',
    identity: identityStatus,
    filings,
    metrics,
    ratios,
    growth,
    comparisonSupplement: { stockBasedCompensation, issues: [...new Set(comparisonIssues)].sort() },
    ...(identity.cik === '0000789019' ? { financeLeases: normalizeFinanceLeases(companyFacts, identity, filingsByAccession) } : {}),
    completeness: { available, missing, ratio: expected.length ? Number((available.length / expected.length).toFixed(3)) : 0 },
    freshness: freshnessState,
    issues: [...new Set([...unavailableReasons, ...issues])].sort(),
  })
}
