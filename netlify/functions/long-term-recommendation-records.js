import { createResearchReferenceQuoteReader, handleResearchObservation } from '../../lib/intelligence/researchObservationService.js'
import { createBroadMarketScreen } from '../../lib/discovery/investmentResearchScreen.js'
import { createInvestmentThesisRepository } from '../../lib/research/investmentThesisRepository.js'
import { AppError } from '../../lib/errors/appError.js'
import { createInvestmentAccountContextRepository } from '../../lib/investment/investmentAccountContextRepository.js'
import { createLongTermDecisionComposer } from '../../lib/intelligence/longTermDecisionComposer.js'
import { getLongTermCompanyProviderIdentity, toLongTermCompanyPriceEvidence,
  validatePrice } from '../../lib/intelligence/longTermDecisionIntelligence.js'
import { buildLongTermRecommendationEvidence } from '../../lib/intelligence/longTermRecommendationEvidence.js'
import { getLongTermQuoteDeadline } from '../../lib/intelligence/longTermQuoteDeadline.js'
import { readPricedHolding } from '../../lib/intelligence/longTermPortfolioPricing.js'
import { evaluateLongTermTotalReturn, normalizeLongTermExecutionCosts } from '../../lib/intelligence/longTermTotalReturn.js'
import { createLongTermRecommendationRepository } from '../../lib/intelligence/longTermRecommendationRepository.js'
import { acquireLongTermVtiMark, applyComparableForwardPerformance, buildLongTermForwardObservation, captureLongTermBenchmark, LONG_TERM_INVESTMENT_BENCHMARK } from '../../lib/intelligence/longTermRecommendationBenchmark.js'
import { getSupportedFundamentalIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { supportsLongTermFundAllocation } from '../../lib/research/fundEvidenceRegistry.js'
import { createMarketDataService } from '../../lib/market/marketDataService.js'
import { requireSymbol } from '../../lib/workspace/validators.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'

const ACCOUNT_ID = 'fidelity-roth-ira'
const DECISION_DOMAIN = 'LONG_TERM_INVESTMENT'
const reviewedRecordId = /^long-term-recommendation-[a-f0-9]{32}$/

async function readCorporateActionEvidence(reader, periods, observedAt) {
  const controller = new AbortController()
  let timer
  try {
    return await Promise.race([
      Promise.resolve().then(() => reader({ periods, observedAt, signal: controller.signal })),
      new Promise((resolve) => { timer = setTimeout(() => { controller.abort(); resolve(null) }, 2500) }),
    ])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function createLongTermRecommendationRecordsHandler({ fundamentalService: providedFundamentalService, marketDataService: providedMarketDataService,
  thesisRepository, accountContextRepository, recommendationRepository, decisionComposer, corporateActionEvidenceReader,
  longTermExecutionCostAssumptions, clock = () => new Date().toISOString(), env = process.env, ...options } = {}) {
  const fundamentalService = providedFundamentalService ?? createFundamentalEvidenceService()
  const marketDataService = providedMarketDataService ?? createMarketDataService({ finnhubApiKey: env.FINNHUB_API_KEY, twelveDataApiKey: env.TWELVEDATA_API_KEY })
  const composeLongTermDecision = decisionComposer ?? createLongTermDecisionComposer({ fundamentalService, marketDataService, thesisRepository, accountContextRepository, clock })
  const broadScreen = createBroadMarketScreen({ fundamentalService, clock })
  const readReferenceQuote = createResearchReferenceQuoteReader({ marketDataService, clock })
  const executionCostAssumptions = normalizeLongTermExecutionCosts(longTermExecutionCostAssumptions)
  return createOrganizationAuthenticatedApiHandler(async ({ event, query, body, tenantContext, user, membership, repository }) => {
    const input = event.httpMethod === 'GET' ? query : body
    if (input.view === 'research') return handleResearchObservation({ event, input, user, membership,
      scope: { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId, userId: tenantContext.userId ?? user.id },
      records: recommendationRepository ?? createLongTermRecommendationRepository({ database: repository }),
      thesisRepository: thesisRepository ?? createInvestmentThesisRepository({ database: repository }),
      fundamentalService, broadScreen, marketDataService, clock, readReferenceQuote, corporateActionEvidenceReader, readCorporateActionEvidence })
    const observe = event.httpMethod === 'POST' && body.operation === 'observe'
    const coverage = event.httpMethod === 'GET' && query.view === 'coverage'
    const historyParameters = coverage ? ['organizationId', 'view'] : ['organizationId', 'symbol', 'limit', 'recordId']
    const allowed = event.httpMethod === 'GET' ? historyParameters
      : observe ? ['organizationId', 'symbol', 'operation', 'recordId', 'observationConfirmed']
        : ['organizationId', 'symbol', 'reviewConfirmed', 'expectedReviewFingerprint']
    if (Object.keys(input).some((key) => !allowed.includes(key))) {
      return { ok: false, statusCode: 400, error: { code: 'unsupported_recommendation_record_parameters', message: 'custom recommendation evidence is not accepted' } }
    }
    const scope = { organizationId: tenantContext.organizationId, teamWorkspaceId: tenantContext.teamWorkspaceId,
      userId: tenantContext.userId ?? user.id, accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN }
    const records = recommendationRepository ?? createLongTermRecommendationRepository({ database: repository })
    if (coverage) {
      const reviewCoverage = await records.readReviewCoverage({ scope, asOf: clock() })
      if (!reviewCoverage) return { ok: false, statusCode: 503,
        error: { code: 'long_term_recommendation_persistence_unavailable', message: 'review coverage is unavailable' } }
      return { accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN, reviewCoverage, readOnly: true,
        simulatedPerformanceOnly: true, actualOwnerInvestment: false }
    }
    const validation = requireSymbol(input.symbol)
    if (!validation.ok) return validation
    const fundAllocation = supportsLongTermFundAllocation(validation.symbol)
    if (!getSupportedFundamentalIdentity(validation.symbol) && !fundAllocation) {
      return { ok: false, statusCode: 400, error: { code: 'long_term_issuer_unsupported', message: 'long-term recommendation evidence is unavailable for this issuer' } }
    }
    if (input.recordId !== undefined || observe) {
      if (typeof input.recordId !== 'string' || !reviewedRecordId.test(input.recordId)) return { ok: false, statusCode: 400,
        error: { code: 'invalid_recommendation_record_id', message: 'a saved recommendation identifier is required' } }
      if (observe && !['owner', 'admin'].includes(membership.role)) throw new AppError('long_term_observation_forbidden',
        'Forward observation capture requires Owner authority.', { statusCode: 403, publicMessage: 'forbidden' })
      if (observe && body.observationConfirmed !== true) return { ok: false, statusCode: 400,
        error: { code: 'observation_confirmation_required', message: 'explicit manual observation is required' } }
      const record = await records.findReviewed({ recordId: input.recordId, symbol: validation.symbol, scope })
      if (!record) return { ok: false, statusCode: 404, error: { code: 'long_term_recommendation_not_found', message: 'reviewed recommendation unavailable' } }
      if (!observe) return { observations: await records.listObservations({ recordId: record.id, symbol: validation.symbol, scope }), readOnly: true }

      const evidence = record.payload?.evidence
      const initial = evidence?.sources?.price
      const providerIdentity = fundAllocation ? null : getLongTermCompanyProviderIdentity(validation.symbol)
      const quote = providerIdentity?.compatibleMics.includes(initial?.mic) && initial?.currency === 'USD'
        ? toLongTermCompanyPriceEvidence(await marketDataService.getQuote(validation.symbol, {
          providerIdentity: { ...providerIdentity, compatibleMics: [initial.mic] }, strictResearchQuote: true,
        })) : null
      const targetMark = fundAllocation ? await acquireLongTermVtiMark({ marketDataService, clock })
        : validatePrice(validation.symbol, quote, clock()) ? { symbol: quote.symbol, value: quote.price, source: quote.provenance.provider,
          dataStatus: quote.provenance.dataStatus, asOf: quote.provenance.asOf, mic: quote.instrumentIdentity.mic,
          currency: quote.instrumentIdentity.currency, ...(quote.priceBasis ? { priceBasis: quote.priceBasis } : {}) } : null
      const beforeBenchmark = buildLongTermForwardObservation({ evidence, targetMark, observedAt: clock() })
      if (beforeBenchmark.status === 'INSUFFICIENT_EVIDENCE') return { observation: beforeBenchmark, savedObservation: null }
      const benchmarkMark = evidence.benchmark?.status === 'CAPTURED_AT_SAVE_REVIEW'
        ? await captureLongTermBenchmark({ marketDataService, targetPrice: targetMark, clock }) : null
      let observation = buildLongTermForwardObservation({ evidence, targetMark, benchmarkMark, observedAt: clock() })
      if (observation.status === 'INSUFFICIENT_EVIDENCE') return { observation, savedObservation: null }
      if (typeof corporateActionEvidenceReader === 'function') {
        const periods = [{ symbol: evidence.symbol, initial: evidence.sources.price, terminal: observation.marks.target }]
        if (observation.marks.benchmark) periods.push({ symbol: LONG_TERM_INVESTMENT_BENCHMARK.symbol,
          initial: evidence.benchmark.mark, terminal: observation.marks.benchmark })
        const ledgers = await readCorporateActionEvidence(corporateActionEvidenceReader, periods, observation.observedAt)
        const performance = evaluateLongTermTotalReturn({ evidence, observation, targetLedger: ledgers?.[evidence.symbol],
          benchmarkLedger: ledgers?.[LONG_TERM_INVESTMENT_BENCHMARK.symbol], costAssumptions: evidence.executionCostAssumptions, evaluatedAt: clock() })
        observation = applyComparableForwardPerformance(evidence, observation, performance)
      }
      const saved = await records.saveObservation({ recommendationRecord: record, observation, scope })
      if (!saved) return { ok: false, statusCode: 503,
        error: { code: 'long_term_observation_persistence_unavailable', message: 'forward observation was not saved' } }
      return { observation: saved.record.payload.observation, savedObservation: saved.record, idempotent: saved.idempotent }
    }
    if (event.httpMethod === 'GET') return { symbol: validation.symbol, accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN,
      records: await records.listHistory({ symbol: validation.symbol, scope, limit: query.limit }), readOnly: true,
      simulatedPerformanceOnly: true, actualOwnerInvestment: false }
    if (!['owner', 'admin'].includes(membership.role)) throw new AppError('long_term_recommendation_save_forbidden',
      'Long-term recommendation Save Review requires Owner authority.', { statusCode: 403, publicMessage: 'forbidden' })
    if (body.reviewConfirmed !== true) return { ok: false, statusCode: 400,
      error: { code: 'human_save_review_required', message: 'explicit human Save Review is required' } }
    const accounts = accountContextRepository ?? createInvestmentAccountContextRepository({ database: repository })
    const accountRecord = await accounts.getLatest({ scope })
    const composed = await composeLongTermDecision({ symbol: validation.symbol, scope, repository, accountRecord, includePortfolioPricing: true })
    const evidence = buildLongTermRecommendationEvidence({ composed, accountRecord })
    if (evidence.eligibility !== 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW') return { ok: false, statusCode: 422,
      error: { code: 'long_term_recommendation_ineligible', message: 'current long-term decision is not eligible for Save Review' } }
    if (String(body.expectedReviewFingerprint ?? '') !== evidence.reviewFingerprint) return { ok: false, statusCode: 409,
      error: { code: 'long_term_recommendation_review_stale', message: 'recommendation evidence changed; review the current decision before saving' } }
    const deadline = getLongTermQuoteDeadline(evidence.sources)
    const staleEvidence = { ok: false, statusCode: 409,
      error: { code: 'long_term_recommendation_review_stale', message: 'required evidence expired or lacks a deadline. Evaluate current evidence again.' } }
    if (deadline == null || !(deadline >= Date.parse(composed.generatedAt))) return staleEvidence
    const portfolioMark = readPricedHolding(evidence.sources.portfolioPricing, LONG_TERM_INVESTMENT_BENCHMARK.symbol)?.mark
    const benchmarkMark = fundAllocation ? null : portfolioMark ?? await captureLongTermBenchmark({ marketDataService, targetPrice: evidence.sources.price, clock })
    const reviewedAt = clock()
    if (!(deadline >= Date.parse(reviewedAt))) return staleEvidence
    const reviewedEvidence = Object.freeze({ ...evidence, executionCostAssumptions,
      benchmark: benchmarkMark ? Object.freeze({ ...LONG_TERM_INVESTMENT_BENCHMARK,
        status: 'CAPTURED_AT_SAVE_REVIEW', classification: 'PRICE_ONLY_QUOTE_COMPARISON', mark: benchmarkMark,
      }) : evidence.benchmark,
    })
    const saved = await records.saveReviewed({ evidence: reviewedEvidence, scope, reviewedByUserId: user.id, reviewedAt, reviewConfirmed: true,
      expectedReviewFingerprint: body.expectedReviewFingerprint })
    if (!saved.ok) return { ok: false, statusCode: saved.code === 'long_term_recommendation_persistence_unavailable' ? 503 : 409,
      error: { code: saved.code, message: 'long-term recommendation evidence was not saved' } }
    return { symbol: validation.symbol, accountId: ACCOUNT_ID, decisionDomain: DECISION_DOMAIN, savedRecord: saved.record,
      idempotent: saved.idempotent, humanSaveReview: true, simulatedPerformanceOnly: true, actualOwnerInvestment: false,
      recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' }
  }, { allowedMethods: ['GET', 'POST'], requiredPermission: 'dashboard.read', workspaceAction: 'read',
    routeId: 'long-term-recommendation-records', maxRequestBytes: 8 * 1024, env, ...options })
}

export const handler = createLongTermRecommendationRecordsHandler()
