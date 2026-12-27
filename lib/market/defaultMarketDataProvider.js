import { ASSET_TYPES, normalizeAssetType } from '../assets/index.js'
import { serverLogger } from '../logging/logger.js'
import { createFinnhubClient } from './finnhubClient.js'
import { createMockMarketDataProvider } from './mockMarketDataProvider.js'
import { createTwelveDataClient } from './twelveDataClient.js'
import {
  createProviderMetadata,
  MARKET_DATA_CAPABILITIES,
  normalizeProviderError,
  normalizeQuoteResponse,
} from './providerContract.js'
import { normalizeHistoricalDailyCandles, normalizeHistoricalInterval } from './historicalCandleNormalizer.js'
import { createCreditBudget } from './creditBudget.js'
import { normalizeMarketDataProvenance } from './marketDataProvenanceContract.js'
import { captureResearchSource } from '../research/provisionalResearch.js'

function toServiceQuote(response) {
  const sourceObservedAt = Object.hasOwn(response.data ?? {}, 'sourceObservedAt')
    ? response.data.sourceObservedAt
    : response.data?.updatedAt
  const provenance = normalizeMarketDataProvenance({ provider: response.provider, sourceObservedAt, sourceTimestampStatus: response.data?.sourceTimestampStatus, receivedAt: response.receivedAt, fallbackUsed: response.fallbackUsed, mock: response.mock, delayed: response.data?.delayed, warningCodes: response.warningCodes })
  return {
    ...response.data,
    provider: response.provider,
    assetType: response.assetType,
    health: {
      status: provenance.dataStatus === 'LIVE' ? 'healthy' : 'degraded',
      available: true,
      provider: response.provider,
      receivedAt: response.receivedAt,
    },
    provenance,
    ...(response.marketDataIssue ? { marketDataIssue: response.marketDataIssue } : {}),
  }
}

function logTwelveDataFailure(logger, symbol, response) {
  if (response?.ok || response?.provider !== 'twelvedata') return
  logger.warn('twelve data provider request failed', {
    event: 'twelve_data_provider_request_failed',
    symbol,
    ...(response.failure ?? {
      operation: 'unknown',
      provider: 'twelvedata',
      httpStatus: null,
      providerErrorCode: null,
      normalizedErrorCode: response.error?.code ?? response.error ?? 'unknown',
      normalizedErrorClass: 'UNKNOWN',
      quotaScope: 'unknown',
      retryAfterSeconds: null,
      resetAt: null,
      resetSeconds: null,
      sanitizedMessageCategory: 'UNKNOWN',
    }),
  })
}

function summarizeProviderFailure(response) {
  const failure = response?.failure ?? {}
  const errorCode = failure.normalizedErrorCode ?? response?.error?.code ?? response?.error ?? 'unknown'
  return {
    provider: 'twelvedata',
    operation: failure.operation ?? 'quote_batch',
    code: String(errorCode),
    classification: failure.normalizedErrorClass ?? 'UNKNOWN',
    httpStatus: Number.isInteger(failure.httpStatus) ? failure.httpStatus : null,
    providerErrorCode: Number.isInteger(failure.providerErrorCode) ? failure.providerErrorCode : null,
    quotaScope: ['minute', 'daily'].includes(failure.quotaScope) ? failure.quotaScope : 'unknown',
    retryAfterSeconds: failure.retryAfterSeconds !== null && failure.retryAfterSeconds !== undefined && Number.isFinite(Number(failure.retryAfterSeconds))
      ? Number(failure.retryAfterSeconds)
      : null,
    category: failure.sanitizedMessageCategory ?? 'UNKNOWN',
  }
}

export function createDefaultMarketDataProvider({
  finnhubApiKey = '',
  twelveDataApiKey = '',
  timeoutMs = 4000,
  logger = serverLogger,
  historicalCacheTtlMs = 5 * 60 * 1000,
  historicalBudget = null,
  creditBudget = createCreditBudget({
    dailyLimit: typeof process !== 'undefined' ? process.env.TWELVEDATA_DAILY_CREDIT_BUDGET : undefined,
    minuteLimit: typeof process !== 'undefined' ? process.env.TWELVEDATA_MINUTE_CREDIT_BUDGET : undefined,
  }),
  fetchImpl = globalThis.fetch,
  reserveCredits, recordCooldown,
} = {}) {
  const providerId = 'atlas-default'
  const finnhubClient = createFinnhubClient({ apiKey: finnhubApiKey, timeoutMs })
  const twelveDataClient = createTwelveDataClient({ apiKey: twelveDataApiKey, timeoutMs, fetchImpl, reserveCredits, recordCooldown })
  const mockProvider = createMockMarketDataProvider()
  const historicalCache = new Map()
  const historicalInFlight = new Map()
  let providerBlockedUntil = 0
  const resolvedHistoricalBudget = historicalBudget ?? creditBudget

  return {
    metadata: createProviderMetadata({
      id: providerId,
      name: 'Atlas Default Market Data',
      assetTypes: [ASSET_TYPES.EQUITY, ASSET_TYPES.ETF],
      capabilities: [
        MARKET_DATA_CAPABILITIES.QUOTES,
        MARKET_DATA_CAPABILITIES.CANDLES,
        MARKET_DATA_CAPABILITIES.MARKET_STATUS,
      ],
      priority: 10,
    }),

    async getQuote(symbol, options = {}) {
      const normalizedSymbol = String(symbol ?? '').trim().toUpperCase()
      const assetType = normalizeAssetType(options.assetType)
      const providerCandidates = [
        { client: finnhubClient, provider: 'finnhub', configured: Boolean(finnhubApiKey) },
        { client: twelveDataClient, provider: 'twelvedata', configured: Boolean(twelveDataApiKey) },
      ].filter((candidate) => candidate.configured && (!options.providerIdentity || candidate.provider === 'twelvedata'))

      if (providerCandidates.length > 0) {
        await creditBudget.waitForCapacity(1)
      }

      let marketDataIssue = null
      for (const [candidateIndex, candidate] of providerCandidates.entries()) {
        try {
          const response = await candidate.client.getQuote(normalizedSymbol, {
            providerIdentity: options.providerIdentity,
            strictResearchQuote: options.strictResearchQuote,
          })
          if (response?.ok) {
            const normalized = normalizeQuoteResponse(response.data, candidate.provider, { assetType })
            if (options.providerIdentity && candidate.provider === 'twelvedata') {
              const { exchange, mic, currency } = response.data
              normalized.data.instrumentIdentity = Object.freeze({ exchange, mic, currency })
            }
            if (options.strictResearchQuote) {
              const { marketOpen, delayed, priceBasis, researchQuote } = response.data
              Object.assign(normalized.data, { marketOpen, delayed, priceBasis, researchQuote })
            }
            return { ...normalized, fallbackUsed: candidateIndex > 0, warningCodes: candidateIndex > 0 ? ['FALLBACK_PROVIDER_USED'] : [] }
          }
          logTwelveDataFailure(logger, normalizedSymbol, response)
          if (candidate.provider === 'twelvedata') marketDataIssue = summarizeProviderFailure(response)
        } catch (error) {
          logger.warn('market data provider failed', {
            providerId: candidate.provider,
            symbol: normalizedSymbol,
            message: error instanceof Error ? error.message : 'quote failed',
          })
        }
      }

      const fallback = await mockProvider.getQuote(normalizedSymbol)
      if (fallback?.ok) {
        logger.warn('market data mock fallback selected', { providerId: fallback.provider, symbol: normalizedSymbol, dataStatus: 'MOCK' })
        return { ...normalizeQuoteResponse(fallback.data, fallback.provider, { assetType }), fallbackUsed: true, mock: true, warningCodes: ['MOCK_FALLBACK_USED'], ...(marketDataIssue ? { marketDataIssue } : {}) }
      }

      return normalizeProviderError('unsupported_symbol', 'symbol is not supported', providerId)
    },

    async getQuotes(symbols = [], options = {}) {
      const symbolCount = symbols.length
      if (symbolCount > 0 && twelveDataApiKey) {
        if (options.strictResearchQuotes) {
          const reservation = creditBudget.consume(symbolCount)
          if (!reservation.ok) return { ok: false, provider: 'twelvedata', marketDataIssue: {
            classification: 'RATE_LIMITED', code: reservation.code, retryAfterSeconds: reservation.retryAfterSeconds,
          } }
        } else await creditBudget.waitForCapacity(symbolCount)
      }
      const response = await twelveDataClient.getQuotes(symbols, options)
      if (!response.ok) {
        logTwelveDataFailure(logger, symbols.join(','), response)
        const marketDataIssue = summarizeProviderFailure(response)
        if (options.strictResearchQuotes) return { ok: false, provider: 'twelvedata', marketDataIssue, usage: response.usage }
        const fallbackQuotes = await Promise.all(symbols.map(async (symbol) => {
          const fallback = await mockProvider.getQuote(symbol)
          if (!fallback?.ok) return null
          return {
            ...toServiceQuote({
              ...normalizeQuoteResponse(fallback.data, fallback.provider, { assetType: normalizeAssetType(options.assetType) }),
              fallbackUsed: true,
              mock: true,
              warningCodes: ['MOCK_FALLBACK_USED'],
            }),
            marketDataIssue,
          }
        }))
        const data = fallbackQuotes.filter(Boolean)
        if (data.length > 0) {
          logger.warn('market data mock fallback selected', { providerId: 'mock', symbolCount: data.length, dataStatus: 'MOCK' })
          return {
            ok: true,
            provider: 'mock',
            assetType: normalizeAssetType(options.assetType),
            data,
            receivedAt: new Date().toISOString(),
            fallbackUsed: true,
            mock: true,
            warningCodes: ['MOCK_FALLBACK_USED'],
            marketDataIssue,
          }
        }
        return normalizeProviderError('quotes_unavailable', 'quotes are unavailable', providerId)
      }
      return {
        ok: true,
        provider: providerId,
        assetType: normalizeAssetType(options.assetType),
        data: response.data.map((quote) => toServiceQuote({ ...response, data: quote, provider: response.provider })),
        receivedAt: response.receivedAt,
        credits: response.credits,
        usage: response.usage,
        ...(options.strictResearchQuotes ? { rateLimited: response.rateLimited } : {}),
      }
    },

    async getCandles(symbol, options = {}) {
      const normalizedSymbol = String(symbol ?? '').trim().toUpperCase()
      const interval = normalizeHistoricalInterval(options.interval)
      if (!interval) return normalizeProviderError('unsupported_interval', 'historical candles support only daily intervals', providerId)
      const requestedCount = Number(options.limit ?? 260)
      if (requestedCount !== 260) return normalizeProviderError('unsupported_history_size', 'historical requests require exactly 260 daily candles', providerId)
      if (options.startDate || options.endDate || options.start || options.end || options.range) {
        return normalizeProviderError('unsupported_history_range', 'custom historical ranges are not supported', providerId)
      }
      const identityKey = options.providerIdentity
        ? `${options.providerIdentity.exchange}:${options.providerIdentity.compatibleMics.join(',')}`
        : 'unbound'
      const cacheKey = `${normalizedSymbol}:${identityKey}:${interval}:${requestedCount}`
      const cached = historicalCache.get(cacheKey)
      const cacheAgeMs = cached ? Date.now() - cached.cachedAt : Infinity
      if (cached && cacheAgeMs <= historicalCacheTtlMs) {
        logger.info('historical market data cache hit', {
          providerId: cached.response.provider,
          symbol: normalizedSymbol,
          candleCount: cached.response.candleCount,
          cacheAgeMs,
          historyCompleteness: cached.response.historyCompleteness,
        })
        return {
          ...cached.response,
          cache: { state: 'HIT', cachedAt: new Date(cached.cachedAt).toISOString(), ageMs: cacheAgeMs },
        }
      }
      logger.info('historical market data cache miss', { providerId, symbol: normalizedSymbol, requestedCount })
      const inFlight = historicalInFlight.get(cacheKey)
      if (inFlight) {
        logger.info('historical provider request avoided through deduplication', {
          providerId: 'twelvedata',
          symbol: normalizedSymbol,
          requestedCount,
        })
        return inFlight
      }
      const now = Date.now()
      if (providerBlockedUntil > now) {
        const retryAfterSeconds = Math.max(1, Math.ceil((providerBlockedUntil - now) / 1000))
        logger.warn('historical provider request blocked by retry-after', { providerId: 'twelvedata', symbol: normalizedSymbol, retryAfterSeconds })
        return {
          ...normalizeProviderError('provider_backoff_active', 'historical provider retry window is active', providerId),
          statusCode: 429,
          retryAfterSeconds,
          budget: creditBudget.inspect(),
        }
      }
      const budgetDecision = twelveDataApiKey
        ? resolvedHistoricalBudget.consume(1)
        : { ok: true, budget: resolvedHistoricalBudget.inspect() }
      if (!budgetDecision.ok) {
        logger.warn('historical provider request rejected by process-local credit budget', {
          providerId: 'twelvedata',
          symbol: normalizedSymbol,
          code: budgetDecision.code,
          retryAfterSeconds: budgetDecision.retryAfterSeconds,
          budgetScope: 'process-local',
        })
        return {
          ...normalizeProviderError(budgetDecision.code, 'credit budget is exhausted', providerId),
          statusCode: 429,
          retryAfterSeconds: budgetDecision.retryAfterSeconds,
          budget: budgetDecision.budget,
        }
      }
      logger.info('historical provider request attempted', {
        providerId: 'twelvedata',
        symbol: normalizedSymbol,
        requestedCount,
        budgetScope: 'process-local',
      })
      const request = (async () => {
        const response = await twelveDataClient.getCandles(normalizedSymbol, { ...options, interval, limit: requestedCount })
      const fallbackAttempts = [
        { provider: 'twelvedata', status: response.ok ? 'selected' : response.error?.code ?? 'failed' },
        { provider: 'finnhub', status: 'skipped_premium_history' },
        { provider: 'mock', status: 'skipped_synthetic_history' },
      ]
      if (!response.ok) {
        logTwelveDataFailure(logger, normalizedSymbol, response)
        if (response.error?.code === 'provider_rate_limited' && response.retryAfterSeconds) {
          providerBlockedUntil = Date.now() + (response.retryAfterSeconds * 1000)
        }
        return {
          ...normalizeProviderError(response.error?.code ?? 'historical_data_unavailable', response.error?.message ?? 'historical data is unavailable', providerId),
          warnings: ['No approved free fallback provider returned genuine historical daily candles'],
          fallbackUsed: false,
          fallbackAttempts,
          durationMs: response.durationMs,
          retryAfterSeconds: response.retryAfterSeconds ?? null,
          statusCode: response.status === 429 ? 429 : undefined,
        }
      }
      const normalized = normalizeHistoricalDailyCandles(response.data, {
        symbol: normalizedSymbol,
        provider: response.provider,
        minimumCount: requestedCount,
      })
      logger.info('historical market data retrieved', {
        providerId: response.provider,
        symbol: normalizedSymbol,
        candleCount: normalized.candles.length,
        fallbackUsed: false,
        durationMs: response.durationMs,
        historyCompleteness: normalized.historyCompleteness,
      })
      const result = {
        ok: true,
        provider: response.provider,
        assetType: normalizeAssetType(options.assetType),
        data: normalized.candles,
        researchSource: captureResearchSource(response),
        receivedAt: response.receivedAt,
        durationMs: response.durationMs,
        candleCount: normalized.candles.length,
        historyCompleteness: normalized.historyCompleteness,
        warnings: normalized.warnings,
        invalidCandles: normalized.invalid,
        duplicateCount: normalized.duplicateCount,
        requestedCount,
        fallbackUsed: false,
        fallbackAttempts,
        cache: { state: 'MISS', cachedAt: null, ageMs: 0 },
        credits: response.credits,
      }
      historicalCache.set(cacheKey, { cachedAt: Date.now(), response: result })
      return result
      })()
      historicalInFlight.set(cacheKey, request)
      try {
        return await request
      } finally {
        historicalInFlight.delete(cacheKey)
      }
    },

    async getMarketStatus() {
      const now = new Date()
      const day = now.getDay()
      const minutes = now.getHours() * 60 + now.getMinutes()
      const open = 9 * 60 + 30
      const close = 16 * 60
      const isOpen = day >= 1 && day <= 5 && minutes >= open && minutes < close

      return {
        ok: true,
        provider: providerId,
        data: {
          status: isOpen ? 'open' : 'closed',
          isOpen,
          session: 'us_regular',
          timestamp: now.toISOString(),
        },
        receivedAt: new Date().toISOString(),
      }
    },
  }
}

export function toMarketServiceQuote(providerResponse, symbol) {
  if (providerResponse?.ok) {
    return toServiceQuote(providerResponse)
  }

  const normalizedSymbol = String(symbol ?? '').trim().toUpperCase()
  const provenance = normalizeMarketDataProvenance({ provider: providerResponse?.provider ?? 'unknown', available: false, warningCodes: [providerResponse?.error?.code ?? 'MARKET_DATA_UNAVAILABLE'] })
  return {
    symbol: normalizedSymbol,
    price: 0,
    open: 0,
    high: 0,
    low: 0,
    previousClose: 0,
    change: 0,
    changePercent: 0,
    volume: 0,
    provider: providerResponse?.provider ?? 'unknown',
    updatedAt: null,
    sourceObservedAt: null,
    health: {
      status: 'degraded',
      available: false,
      provider: providerResponse?.provider ?? 'unknown',
    },
    provenance,
  }
}
