import { createInvestmentAccountContextRepository } from '../investment/investmentAccountContextRepository.js'
import { buildStructuredInvestmentThesis } from '../research/investmentThesisEngine.js'
import { createInvestmentThesisRepository } from '../research/investmentThesisRepository.js'
import { buildValuationAnalysis } from '../research/valuationEngine.js'
import { getValuationAssumptions } from '../research/valuationAssumptions.js'
import { buildLongTermDecisionIntelligence, buildLongTermFundDecision, getLongTermCompanyProviderIdentity,
  toLongTermCompanyPriceEvidence, validatePrice } from './longTermDecisionIntelligence.js'
import { LONG_TERM_ACTION_POLICY } from './longTermActionPolicy.js'
import { acquireLongTermVtiMark, captureLongTermBenchmark } from './longTermRecommendationBenchmark.js'
import { getFundResearchEvidence, supportsLongTermFundAllocation } from '../research/fundEvidenceRegistry.js'

export function createLongTermDecisionComposer({ fundamentalService, marketDataService, thesisRepository, accountContextRepository,
  clock = () => new Date().toISOString() } = {}) {
  return async function composeLongTermDecision({ symbol, scope, repository, accountRecord: suppliedAccountRecord, includePortfolioPricing = false,
    portfolioMark: suppliedPortfolioMark, readPortfolioMark } = {}) {
    const readAccountRecord = async () => suppliedAccountRecord === undefined
      ? (accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })).getLatest({ scope }) : suppliedAccountRecord
    if (supportsLongTermFundAllocation(symbol)) {
      const accountRecord = await readAccountRecord()
      const accountContext = accountRecord?.payload?.snapshot ?? null
      let generatedAt = clock()
      let fundEvidence = getFundResearchEvidence(symbol, generatedAt)
      let intelligence = buildLongTermFundDecision({ fundEvidence, accountContext, generatedAt })
      const fundQuoteAttempted = intelligence.missingEvidence.every(({ key }) => key === 'currentPrice')
      if (fundQuoteAttempted) {
        const mark = await acquireLongTermVtiMark({ marketDataService, clock })
        generatedAt = clock()
        fundEvidence = getFundResearchEvidence(symbol, generatedAt)
        intelligence = buildLongTermFundDecision({ fundEvidence, mark, accountContext, generatedAt })
      }
      return Object.freeze({ intelligence, fundEvidence, accountRecord, accountContext, generatedAt, fundQuoteAttempted })
    }
    const researchEvidence = await fundamentalService.readResearchEvidence(symbol)
    const providerIdentity = getLongTermCompanyProviderIdentity(symbol)
    const acquiredQuote = providerIdentity ? await marketDataService.getQuote(symbol, { providerIdentity }) : null
    const evidence = toLongTermCompanyPriceEvidence(acquiredQuote)
    const quote = validatePrice(symbol, evidence, clock()) ? acquiredQuote : null
    const priceEvidence = quote ? evidence : null
    const valuation = buildValuationAnalysis({ packet: researchEvidence.fundamentalEvidence, assumptions: getValuationAssumptions(symbol), priceEvidence })
    const thesis = buildStructuredInvestmentThesis({ packet: researchEvidence.fundamentalEvidence, valuation, filingEvidence: researchEvidence.filingDocumentEvidence })
    const theses = thesisRepository ?? createInvestmentThesisRepository({ database: repository })
    const versions = await theses.listVersionHistory({ symbol, scope, limit: 25 })
    const reviewedVersion = versions.find((version) => version?.payload?.thesis?.reviewFingerprint === thesis.reviewFingerprint) ?? null
    const accountRecord = await readAccountRecord()
    const thesisReview = reviewedVersion ? { status: 'REVIEWED', reviewFingerprint: reviewedVersion.payload.thesis.reviewFingerprint,
      reviewedAt: reviewedVersion.payload.reviewedAt ?? reviewedVersion.created_at } : null
    const accountContext = accountRecord?.payload?.snapshot ?? null
    const input = { fundamentalEvidence: researchEvidence.fundamentalEvidence,
      filingDocumentEvidence: researchEvidence.filingDocumentEvidence, valuation, thesis, thesisReview, priorReviewedThesis: versions[0],
      priceEvidence, accountContext, actionPolicy: LONG_TERM_ACTION_POLICY }
    let generatedAt = clock()
    let intelligence = buildLongTermDecisionIntelligence({ ...input, generatedAt, portfolioMark: suppliedPortfolioMark })
    const otherHoldings = Array.isArray(accountContext?.holdings) ? accountContext.holdings.filter((holding) => holding.symbol !== symbol) : []
    if (includePortfolioPricing && !suppliedPortfolioMark && intelligence.evidenceQuality.completeness === '6/6'
      && Number.isFinite(accountContext?.cashUsd) && otherHoldings?.length === 1
      && otherHoldings[0].symbol === LONG_TERM_ACTION_POLICY.additionalPricedHolding) {
      const portfolioMark = readPortfolioMark ? await readPortfolioMark() : await captureLongTermBenchmark({ marketDataService, targetPrice: intelligence.price, clock })
      generatedAt = clock()
      intelligence = buildLongTermDecisionIntelligence({ ...input, generatedAt, portfolioMark })
    }
    return Object.freeze({ intelligence, fundamentalEvidence: researchEvidence.fundamentalEvidence,
      filingDocumentEvidence: researchEvidence.filingDocumentEvidence, valuation, thesis, thesisReview,
      priceEvidence, accountContext, accountRecord, quote, generatedAt })
  }
}
