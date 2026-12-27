import { createHash } from 'node:crypto'

export const LONG_TERM_RECOMMENDATION_EVIDENCE_VERSION = 'long-term-recommendation-evidence-v3'
export const LONG_TERM_REVIEWABLE_ACTIONS = Object.freeze(['BUY', 'ADD', 'HOLD', 'WAIT', 'REDUCE', 'SELL'])

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
  return value
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

export function buildLongTermRecommendationEvidence({ composed, accountRecord, observedAt = composed?.generatedAt } = {}) {
  const decision = composed?.intelligence
  const fundamental = composed?.fundamentalEvidence
  const filing = composed?.filingDocumentEvidence
  const fund = composed?.fundEvidence
  const eligible = decision?.recommendationEligibility === 'ELIGIBLE_FOR_HUMAN_REVIEW' && LONG_TERM_REVIEWABLE_ACTIONS.includes(decision?.recommendation)
  const evidence = {
    version: LONG_TERM_RECOMMENDATION_EVIDENCE_VERSION,
    decisionDomain: 'LONG_TERM_INVESTMENT',
    accountId: 'fidelity-roth-ira',
    symbol: decision?.symbol ?? fundamental?.symbol ?? null,
    eligibility: eligible ? 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW' : 'INELIGIBLE',
    issuer: { name: fundamental?.issuer?.name ?? fund?.identity?.issuer ?? null, cik: fundamental?.issuer?.cik ?? fund?.identity?.secCik ?? null,
      exchange: fundamental?.issuer?.exchange ?? fund?.exchange ?? null, mic: fundamental?.issuer?.mic ?? fund?.identity?.mic ?? null },
    sources: {
      fundamental: { retrievedAt: fundamental?.retrievedAt ?? null, freshness: fundamental?.freshness ?? null,
        completeness: fundamental?.completeness ?? null, annualAccessionNumber: fundamental?.filings?.latest10K?.accessionNumber ?? null,
        quarterlyAccessionNumber: fundamental?.filings?.latest10Q?.accessionNumber ?? null, sourceUrls: fundamental?.sourceUrls ?? null,
        contentFingerprint: fundamental ? fingerprint({ metrics: fundamental.metrics, ratios: fundamental.ratios, growth: fundamental.growth,
          financeLeases: fundamental.financeLeases }) : null },
      filing: { retrievedAt: filing?.retrievedAt ?? null, accessionNumber: filing?.filing?.accessionNumber ?? null,
        documentHash: filing?.documentSha256 ?? null, sourceUrl: filing?.sourceUrl ?? filing?.filing?.sourceUrl ?? null },
      price: decision?.price ?? null,
      portfolioPricing: decision?.portfolioPricing ?? null,
      ...(decision?.accountExpiresAt ? { accountExpiresAt: decision.accountExpiresAt } : {}),
      ...(decision?.researchExpiresAt ? { researchExpiresAt: decision.researchExpiresAt } : {}),
      ...(fund ? { fund: { version: fund.version, reviewedOn: fund.reviewedOn, evidenceClass: fund.evidenceClass,
        holdingsAsOfDate: fund.holdings?.asOfDate, holdingsSourceUrl: fund.holdings?.sourceUrl,
        holdingsFreshness: fund.holdingsFreshness?.status, feeFreshness: fund.feeFreshness?.status,
        contentFingerprint: fingerprint({ identity: fund.identity, indexName: fund.indexName, indexSourceUrl: fund.indexSourceUrl,
          expensePercent: fund.expensePercent, feeSourceUrl: fund.feeSourceUrl, holdings: fund.holdings }) } } : {}),
      actionPolicy: decision?.actionPolicy ?? null,
      valuation: decision?.valuation ? { ...decision.valuation, marginOfSafetyPercent: decision.marginOfSafetyPercent ?? null,
        actionPolicy: decision.actionPolicy ?? null } : null,
      reviewedThesis: composed?.thesisReview ? { reviewFingerprint: composed.thesisReview.reviewFingerprint,
        reviewedAt: composed.thesisReview.reviewedAt } : null,
      thesisExit: decision?.thesisExit ?? null,
      ownerAccount: accountRecord ? { recordId: accountRecord.id ?? null, contentFingerprint: accountRecord.payload?.contentFingerprint ?? null,
        evidenceClassification: accountRecord.payload?.snapshot?.evidenceClassification ?? null,
        asOfDate: accountRecord.payload?.snapshot?.asOfDate ?? null } : null,
    },
    decision: { recommendation: decision?.recommendation ?? 'INSUFFICIENT_EVIDENCE',
      recommendationEligibility: decision?.recommendationEligibility ?? 'BLOCKED', evidenceQuality: decision?.evidenceQuality ?? null,
      actionReasons: decision?.actionReasons ?? [], missingEvidence: decision?.missingEvidence ?? [], sizing: decision?.sizing ?? null,
      researchContext: decision?.researchContext ?? null, nextAction: decision?.nextAction ?? null,
      ...(fund ? { fundAllocation: decision?.fundAllocation ?? null } : {}),
      ...(decision?.issuerExposure?.limitPercent != null ? { issuerExposure: decision.issuerExposure } : {}),
      ...(decision?.vtiIssuerExposure ? { vtiIssuerExposure: decision.vtiIssuerExposure } : {}) },
    benchmark: fund ? { symbol: null, status: 'NOT_APPLICABLE_SELF_COMPARISON', classification: 'PRICE_ONLY_ABSOLUTE_MOVEMENT' }
      : { symbol: 'VTI', status: 'NOT_CAPTURED', classification: 'PLANNING_BENCHMARK_ONLY' },
    boundaries: { immutableOriginalEvidence: true, simulatedPerformanceOnly: true, actualOwnerInvestment: false,
      humanSaveReviewRequired: true, recommendationAuthority: false, brokerageConnected: false,
      automaticExecution: false, liveBrokerExecution: 'NEVER' },
  }
  // Reacquisition metadata is recorded but does not supersede otherwise identical evidence.
  const { fundamental: fundamentalSource, filing: filingSource, ...otherSources } = evidence.sources
  const reviewFingerprint = fingerprint({ ...evidence, sources: { ...otherSources,
    fundamental: { ...fundamentalSource, retrievedAt: null, freshness: fundamentalSource.freshness?.status ?? null },
    filing: { ...filingSource, retrievedAt: null },
  } })
  return Object.freeze({ ...evidence, observedAt: observedAt ?? null, reviewFingerprint })
}
