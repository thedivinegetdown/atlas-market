import { createInvestmentAccountContextRepository } from '../investment/investmentAccountContextRepository.js'
import { buildStructuredInvestmentThesis } from '../research/investmentThesisEngine.js'
import { createInvestmentThesisRepository } from '../research/investmentThesisRepository.js'
import { buildValuationAnalysis } from '../research/valuationEngine.js'
import { getValuationAssumptions } from '../research/valuationAssumptions.js'
import { buildLongTermDecisionIntelligence, buildLongTermFundDecision, getLongTermCompanyProviderIdentity, getLongTermCompanyQuoteBlocker,
  toLongTermCompanyPriceEvidence, validatePrice } from './longTermDecisionIntelligence.js'
import { LONG_TERM_ACTION_POLICY } from './longTermActionPolicy.js'
import { requiredPortfolioHoldings } from './longTermPortfolioPricing.js'
import { acquireLongTermVtiMark } from './longTermRecommendationBenchmark.js'
import { getFundResearchEvidence, supportsLongTermFundAllocation } from '../research/fundEvidenceRegistry.js'

export function createLongTermQuoteReader({ marketDataService, clock, limit = 3 }) {
  const requests = new Map()
  async function acquire(symbol) {
    if (supportsLongTermFundAllocation(symbol)) return acquireLongTermVtiMark({ marketDataService, clock })
    const providerIdentity = getLongTermCompanyProviderIdentity(symbol)
    if (!providerIdentity) return null
    try { return await marketDataService.getQuote(symbol, { providerIdentity, strictResearchQuote: true }) } catch { return null }
  }
  return (symbol) => {
    if (requests.has(symbol)) return requests.get(symbol)
    if (requests.size >= limit) return null
    const request = acquire(symbol)
    requests.set(symbol, request)
    return request
  }
}

export async function readCompanionMarks(holdings, readQuote, clock, suppliedVtiMark) {
  const marks = {}
  for (const { symbol } of holdings) {
    if (supportsLongTermFundAllocation(symbol)) {
      marks[symbol] = suppliedVtiMark ?? await readQuote(symbol)
    } else {
      const evidence = toLongTermCompanyPriceEvidence(await readQuote(symbol))
      marks[symbol] = validatePrice(symbol, evidence, clock()) ? { symbol, value: evidence.price, asOf: evidence.provenance.asOf,
        source: evidence.provenance.provider, mic: evidence.instrumentIdentity.mic, currency: evidence.instrumentIdentity.currency,
        dataStatus: evidence.provenance.dataStatus } : null
    }
    if (!marks[symbol]) break
  }
  return marks
}

export function createLongTermDecisionComposer({ fundamentalService, marketDataService, thesisRepository, accountContextRepository,
  clock = () => new Date().toISOString() } = {}) {
  return async function composeLongTermDecision({ symbol, scope, repository, accountRecord: suppliedAccountRecord, includePortfolioPricing = false,
    portfolioMark: suppliedPortfolioMark, readQuote = createLongTermQuoteReader({ marketDataService, clock }) } = {}) {
    const readAccountRecord = async () => suppliedAccountRecord === undefined
      ? (accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })).getLatest({ scope }) : suppliedAccountRecord
    if (supportsLongTermFundAllocation(symbol)) {
      const accountRecord = await readAccountRecord()
      const accountContext = accountRecord?.payload?.snapshot ?? null
      let generatedAt = clock()
      let fundEvidence = getFundResearchEvidence(symbol, generatedAt)
      let intelligence = buildLongTermFundDecision({ fundEvidence, accountContext, generatedAt })
      const required = requiredPortfolioHoldings(symbol, accountContext?.holdings)
      let portfolioMarks
      if (required && (!required.length || includePortfolioPricing)
        && intelligence.missingEvidence.every(({ key }) => ['currentPrice', 'pricedPortfolio'].includes(key))) {
        const mark = await readQuote(symbol)
        if (mark && required.length) portfolioMarks = await readCompanionMarks(required, readQuote, clock)
        generatedAt = clock()
        fundEvidence = getFundResearchEvidence(symbol, generatedAt)
        intelligence = buildLongTermFundDecision({ fundEvidence, mark, accountContext, generatedAt, portfolioMarks })
      }
      return Object.freeze({ intelligence, fundEvidence, accountRecord, accountContext, generatedAt, portfolioMarks })
    }
    const researchEvidence = await fundamentalService.readResearchEvidence(symbol)
    const acquiredQuote = await readQuote(symbol)
    const evidence = toLongTermCompanyPriceEvidence(acquiredQuote)
    const quoteBlocker = getLongTermCompanyQuoteBlocker(symbol, evidence, clock(), acquiredQuote?.marketDataIssue)
    const quote = quoteBlocker === null ? acquiredQuote : null
    const priceEvidence = quote ? evidence : null
    const valuation = buildValuationAnalysis({ packet: researchEvidence.fundamentalEvidence, assumptions: getValuationAssumptions(symbol), priceEvidence, now: clock() })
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
      priceEvidence, quoteBlocker, accountContext, actionPolicy: LONG_TERM_ACTION_POLICY }
    let generatedAt = clock()
    let intelligence = buildLongTermDecisionIntelligence({ ...input, generatedAt, portfolioMark: suppliedPortfolioMark })
    const required = requiredPortfolioHoldings(symbol, accountContext?.holdings)
    if (includePortfolioPricing && !intelligence.portfolioPricing && intelligence.recommendation !== 'SELL'
      && intelligence.evidenceQuality.completeness === '6/6' && Number.isFinite(accountContext?.cashUsd)
      && accountContext.cashUsd >= 0 && required?.length) {
      const portfolioMarks = await readCompanionMarks(required, readQuote, clock, suppliedPortfolioMark)
      generatedAt = clock()
      intelligence = buildLongTermDecisionIntelligence({ ...input, generatedAt, portfolioMarks })
    }
    return Object.freeze({ intelligence, fundamentalEvidence: researchEvidence.fundamentalEvidence,
      filingDocumentEvidence: researchEvidence.filingDocumentEvidence, valuation, thesis, thesisReview,
      priceEvidence, accountContext, accountRecord, quote, generatedAt })
  }
}
