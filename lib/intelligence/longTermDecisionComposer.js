import { createInvestmentAccountContextRepository } from '../investment/investmentAccountContextRepository.js'
import { buildStructuredInvestmentThesis } from '../research/investmentThesisEngine.js'
import { createInvestmentThesisRepository } from '../research/investmentThesisRepository.js'
import { buildValuationAnalysis } from '../research/valuationEngine.js'
import { getValuationAssumptions } from '../research/valuationAssumptions.js'
import { buildLongTermDecisionIntelligence } from './longTermDecisionIntelligence.js'
import { LONG_TERM_ACTION_POLICY } from './longTermActionPolicy.js'

export function createLongTermDecisionComposer({ fundamentalService, marketDataService, thesisRepository, accountContextRepository,
  clock = () => new Date().toISOString() } = {}) {
  return async function composeLongTermDecision({ symbol, scope, repository, accountRecord: suppliedAccountRecord } = {}) {
    const researchEvidence = await fundamentalService.readResearchEvidence(symbol)
    const quote = await marketDataService.getQuote(symbol)
    const priceEvidence = { symbol: quote?.symbol, price: quote?.price, provenance: { provider: quote?.provenance?.provider,
      dataStatus: quote?.provenance?.dataStatus ?? 'UNKNOWN', asOf: quote?.provenance?.observedAt ?? null } }
    const valuation = buildValuationAnalysis({ packet: researchEvidence.fundamentalEvidence, assumptions: getValuationAssumptions(symbol), priceEvidence })
    const thesis = buildStructuredInvestmentThesis({ packet: researchEvidence.fundamentalEvidence, valuation, filingEvidence: researchEvidence.filingDocumentEvidence })
    const theses = thesisRepository ?? createInvestmentThesisRepository({ database: repository })
    const versions = await theses.listVersionHistory({ symbol, scope, limit: 25 })
    const reviewedVersion = versions.find((version) => version?.payload?.thesis?.reviewFingerprint === thesis.reviewFingerprint) ?? null
    const accounts = accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })
    const accountRecord = suppliedAccountRecord === undefined ? await accounts.getLatest({ scope }) : suppliedAccountRecord
    const thesisReview = reviewedVersion ? { status: 'REVIEWED', reviewFingerprint: reviewedVersion.payload.thesis.reviewFingerprint,
      reviewedAt: reviewedVersion.payload.reviewedAt ?? reviewedVersion.created_at } : null
    const generatedAt = clock()
    const intelligence = buildLongTermDecisionIntelligence({ fundamentalEvidence: researchEvidence.fundamentalEvidence,
      filingDocumentEvidence: researchEvidence.filingDocumentEvidence, valuation, thesis, thesisReview, priorReviewedThesis: versions[0],
      priceEvidence, accountContext: accountRecord?.payload?.snapshot ?? null, actionPolicy: LONG_TERM_ACTION_POLICY, generatedAt })
    return Object.freeze({ intelligence, fundamentalEvidence: researchEvidence.fundamentalEvidence,
      filingDocumentEvidence: researchEvidence.filingDocumentEvidence, valuation, thesis, thesisReview,
      priceEvidence, accountContext: accountRecord?.payload?.snapshot ?? null, accountRecord, quote, generatedAt })
  }
}
