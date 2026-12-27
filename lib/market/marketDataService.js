import { ASSET_TYPES, getSymbolMetadata, normalizeAssetType } from '../assets/index.js'
import { serverLogger } from '../logging/logger.js'
import { createDefaultMarketDataProvider, toMarketServiceQuote } from './defaultMarketDataProvider.js'
import { MARKET_DATA_CAPABILITIES, normalizeProviderError } from './providerContract.js'
import { createMarketDataProviderRegistry } from './providerRegistry.js'
import { creditBudget } from './creditBudget.js'
import {
  getProviderIdentity,
  getWatchlistSecurities,
  isMarketDataBlockedSymbol,
  WATCHLIST_ACQUISITION_LIMIT,
  WATCHLIST_GROUPS,
} from './longTermWatchlist.js'

let marketDataDiagnostics = {
  lastSuccessfulSync: null,
  lastProvider: null,
  lastError: null,
}

function updateDiagnostics(nextDiagnostics) {
  marketDataDiagnostics = {
    ...marketDataDiagnostics,
    ...nextDiagnostics,
  }
}

export function getMarketDataDiagnostics() {
  return marketDataDiagnostics
}

export function createMarketDataService({
  finnhubApiKey = (typeof process !== 'undefined' ? process.env.FINNHUB_API_KEY : '') ?? '',
  twelveDataApiKey = (typeof process !== 'undefined' ? process.env.TWELVEDATA_API_KEY : '') ?? '',
  timeoutMs = 4000,
  registry = createMarketDataProviderRegistry(),
  logger = serverLogger,
  budget,
  fetchImpl,
} = {}) {
  const defaultProvider = createDefaultMarketDataProvider({
    finnhubApiKey,
    twelveDataApiKey,
    timeoutMs,
    logger,
    creditBudget: budget ?? (twelveDataApiKey ? creditBudget : undefined),
    fetchImpl,
  })
  registry.register(defaultProvider)

  async function callProvider(capability, callback, options = {}) {
    const assetType = normalizeAssetType(options.assetType)
    const provider = registry.selectProvider({ assetType, capability })
    if (!provider) {
      const error = normalizeProviderError('provider_unavailable', 'market data provider is unavailable', 'registry')
      updateDiagnostics({ lastError: error.error.message })
      return error
    }

    try {
      const result = await callback(provider)
      if (result?.ok) {
        updateDiagnostics({
          lastSuccessfulSync: new Date().toISOString(),
          lastProvider: result.provider ?? provider.metadata.id,
          lastError: null,
        })
      } else {
        updateDiagnostics({
          lastError: result?.error?.message ?? 'market data request failed',
        })
      }
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : 'market data provider failed'
      logger.warn('market data provider failure', {
        providerId: provider.metadata.id,
        assetType,
        capability,
        message,
      })
      updateDiagnostics({ lastError: message })
      return normalizeProviderError('provider_failed', 'market data provider failed', provider.metadata.id)
    }
  }

  return {
    registry,

    getWatchlistQuotes(options = {}) {
      const group = options.group ?? WATCHLIST_GROUPS.CORE
      const securities = getWatchlistSecurities(group)
      if (securities.length > WATCHLIST_ACQUISITION_LIMIT) {
        return Promise.resolve(securities.map(({ symbol }) => toMarketServiceQuote(
          normalizeProviderError('credit_minute_budget_exceeded', 'watchlist acquisition exceeds the bounded provider allowance', 'atlas-default'),
          symbol,
        )))
      }
      const quoteIdentities = Object.fromEntries(securities
        .filter((item) => item.providerIdentity)
        .map((item) => [item.symbol, item.providerIdentity]))
      return this.getQuotes(securities.map((item) => item.symbol), { ...options, quoteIdentities })
    },

    async getQuote(symbol, options = {}) {
      const metadata = getSymbolMetadata(symbol, options.assetType)
      if (isMarketDataBlockedSymbol(metadata.symbol)) {
        return toMarketServiceQuote(normalizeProviderError(
          'market_data_identity_unverified',
          'market data identity is not qualified for acquisition',
          'atlas-default',
        ), metadata.symbol)
      }
      const providerIdentity = getProviderIdentity(metadata.symbol)
      const response = await callProvider(
        MARKET_DATA_CAPABILITIES.QUOTES,
        (provider) => provider.getQuote(metadata.symbol, {
          ...options,
          assetType: metadata.assetType,
          ...(providerIdentity ? { providerIdentity } : {}),
        }),
        { ...options, assetType: metadata.assetType }
      )

      const quote = toMarketServiceQuote(response, metadata.symbol)
      logger.info('market data quote resolved', {
        providerId: quote.provenance?.provider ?? quote.provider,
        symbol: metadata.symbol,
        dataStatus: quote.provenance?.dataStatus ?? 'UNKNOWN',
        fallbackUsed: quote.provenance?.fallbackUsed ?? false,
      })
      return quote
    },

    async getQuotes(symbols = [], options = {}) {
      const assetType = normalizeAssetType(options.assetType ?? ASSET_TYPES.EQUITY)
      const allowedSymbols = symbols.filter((symbol) => !isMarketDataBlockedSymbol(symbol))
      const blockedSymbols = symbols.filter((symbol) => isMarketDataBlockedSymbol(symbol))
      if (!allowedSymbols.length) {
        return blockedSymbols.map((symbol) => toMarketServiceQuote(normalizeProviderError(
          'market_data_identity_unverified',
          'market data identity is not qualified for acquisition',
          'atlas-default',
        ), symbol))
      }
      const response = await callProvider(
        MARKET_DATA_CAPABILITIES.QUOTES,
        (provider) => provider.getQuotes(allowedSymbols, { ...options, assetType }),
        { ...options, assetType }
      )

      if (options.strictResearchQuotes) return response

      const quotes = response?.ok
        ? allowedSymbols.map((symbol) => response.data.find((quote) => quote.symbol === symbol)
          ?? toMarketServiceQuote(normalizeProviderError(
            'provider_identity_unavailable',
            'provider quote identity is unavailable or inconsistent',
            response.provider ?? 'atlas-default',
          ), symbol))
        : await Promise.all(allowedSymbols.map((symbol) => this.getQuote(symbol, options)))
      return [...quotes, ...blockedSymbols.map((symbol) => toMarketServiceQuote(normalizeProviderError(
        'market_data_identity_unverified',
        'market data identity is not qualified for acquisition',
        'atlas-default',
      ), symbol))]
    },

    getCandles(symbol, options = {}) {
      const metadata = getSymbolMetadata(symbol, options.assetType)
      if (isMarketDataBlockedSymbol(metadata.symbol)) {
        return Promise.resolve(normalizeProviderError(
          'market_data_identity_unverified',
          'market data identity is not qualified for acquisition',
          'atlas-default',
        ))
      }
      const providerIdentity = getProviderIdentity(metadata.symbol)
      return callProvider(
        MARKET_DATA_CAPABILITIES.CANDLES,
        (provider) => provider.getCandles(metadata.symbol, {
          ...options,
          assetType: metadata.assetType,
          ...(providerIdentity ? { providerIdentity } : {}),
        }),
        { ...options, assetType: metadata.assetType }
      )
    },

    getMarketStatus(options = {}) {
      return callProvider(
        MARKET_DATA_CAPABILITIES.MARKET_STATUS,
        (provider) => provider.getMarketStatus(options),
        options
      )
    },
  }
}
