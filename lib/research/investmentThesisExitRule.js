export const INVESTMENT_THESIS_EXIT_RULE = Object.freeze({
  id: 'two-year-operating-distress-v1',
  condition: 'The two most recent consecutive fiscal years both ended after thesis review and show negative operating income and negative free cash flow.',
  action: 'Evaluate a manual SELL recommendation for the existing position using current SEC evidence and an identified price.',
})

const DAY_MS = 86_400_000
const annualForms = new Set(['10-K', '10-K/A'])

function observationReference(observation, measure) {
  return Object.freeze({ measure, value: observation.value, unit: observation.unit, start: observation.start,
    end: observation.end, form: observation.form, filed: observation.filed, accessionNumber: observation.accessionNumber,
    sourceUrl: observation.sourceUrl, taxonomy: observation.taxonomy, concept: observation.concept })
}

function isAnnualLoss(observation) {
  const duration = (Date.parse(observation?.end) - Date.parse(observation?.start)) / DAY_MS
  return observation?.unit === 'USD' && annualForms.has(observation.form)
    && Number.isFinite(observation.value) && observation.value < 0 && duration >= 350 && duration <= 380
    && /^\d{10}-\d{2}-\d{6}$/.test(observation.accessionNumber ?? '')
    && Number.isFinite(Date.parse(observation.filed)) && Date.parse(observation.filed) >= Date.parse(observation.end)
    && Boolean(observation.sourceUrl)
}

export function evaluateReviewedThesisExit({ packet, filingEvidence, reviewedVersion, generatedAt } = {}) {
  const prior = reviewedVersion?.payload?.thesis
  const reviewedAt = reviewedVersion?.payload?.reviewedAt
  const latestAnnual = packet?.filings?.latest10K
  if (!prior || prior.status !== 'DRAFT_EVIDENCE_ONLY' || !prior.reviewFingerprint || !reviewedVersion?.id
    || prior.exitRule?.id !== INVESTMENT_THESIS_EXIT_RULE.id || !Number.isFinite(Date.parse(reviewedAt)) || !Number.isFinite(Date.parse(generatedAt))
    || prior.symbol !== packet?.symbol || prior.issuer?.cik !== packet?.issuer?.cik
    || !/^\d{10}$/.test(packet?.issuer?.cik ?? '') || !packet?.identity?.valid || packet.freshness?.status !== 'FRESH' || !latestAnnual
    || filingEvidence?.status !== 'AVAILABLE' || filingEvidence.issuer?.symbol !== packet.symbol
    || filingEvidence.issuer?.cik !== packet.issuer.cik || filingEvidence.filing?.accessionNumber !== latestAnnual.accessionNumber
    || filingEvidence.filing?.sourceUrl !== latestAnnual.sourceUrl || !/^[a-f0-9]{64}$/.test(filingEvidence.documentSha256 ?? '')) return null

  // Negative denominators can suppress growth without invalidating the loss observations.
  if (packet.status !== 'AVAILABLE' && !(packet.status === 'DEGRADED' && packet.issues?.length
    && packet.issues.every((issue) => issue.startsWith('growth_not_meaningful_nonpositive:')))) return null

  const [latestCash, previousCash] = packet.metrics?.freeCashFlow?.history?.annual ?? []
  const [latestIncome, previousIncome] = packet.metrics?.operatingIncome?.history?.annual ?? []
  if (![latestCash, previousCash, latestIncome, previousIncome].every(isAnnualLoss)) return null
  const reviewedCash = prior.facts?.find((fact) => fact.key === 'freeCashFlow')
  if (reviewedCash?.unit !== 'USD' || !Number.isFinite(reviewedCash.value) || reviewedCash.value <= 0
    || !Number.isFinite(Date.parse(reviewedCash.evidence?.filed)) || Date.parse(reviewedCash.evidence.filed) > Date.parse(reviewedAt)) return null
  const pairs = [[latestCash, latestIncome], [previousCash, previousIncome]]
  if (pairs.some(([cash, income]) => cash.start !== income.start || cash.end !== income.end || cash.accessionNumber !== income.accessionNumber)) return null
  if (latestCash.accessionNumber !== latestAnnual.accessionNumber || latestCash.end !== latestAnnual.reportDate
    || Date.parse(latestCash.start) - Date.parse(previousCash.end) !== DAY_MS
    || Date.parse(previousCash.end) <= Date.parse(reviewedAt)
    || pairs.flat().some((observation) => Date.parse(observation.filed) > Date.parse(generatedAt))) return null

  return Object.freeze({ rule: INVESTMENT_THESIS_EXIT_RULE, reviewedVersionId: reviewedVersion.id,
    reviewFingerprint: prior.reviewFingerprint, reviewedAt,
    evidence: Object.freeze(pairs.flatMap(([cash, income]) => [
      observationReference(cash, 'Free cash flow'), observationReference(income, 'Operating income'),
    ])),
  })
}
