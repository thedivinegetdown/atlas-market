import { normalizeHistoricalInterval } from './historicalCandleNormalizer.js'
import { normalizeSourceObservationTimestamp } from './marketNormalizer.js'
import { recordHostedTwelveDataCooldown, requiresSharedTwelveDataBudget, reserveHostedTwelveDataCredits } from './dashboardCreditReservation.js'

const DEFAULT_TIMEOUT_MS = 4000
const APPROVED_HISTORY_SIZE = 260

function normalizedProviderIdentity(value) {
  const exchange = typeof value?.exchange === 'string' ? value.exchange.trim().toUpperCase() : ''
  const compatibleMics = Array.isArray(value?.compatibleMics)
    ? value.compatibleMics.map((mic) => String(mic).trim().toUpperCase()).filter(Boolean)
    : []
  const responseExchanges = Array.isArray(value?.responseExchanges)
    ? value.responseExchanges.map((item) => String(item).trim().toUpperCase()).filter(Boolean) : []
  return exchange && compatibleMics.length ? { exchange, compatibleMics, responseExchanges } : null
}

function canonicalSymbol(value) {
  return String(value ?? '').trim().toUpperCase().split(':')[0]
}

function providerIdentityMatches(payload, identity) {
  if (!identity) return true
  const exchange = String(payload?.exchange ?? '').trim().toUpperCase()
  const mic = String(payload?.mic_code ?? '').trim().toUpperCase()
  return (exchange === identity.exchange || identity.responseExchanges?.includes(exchange)) && identity.compatibleMics.includes(mic)
}

function retryAfterSeconds(response) {
  const value = response?.headers?.get?.('retry-after')
  if (!value) return null
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds)
  const timestamp = Date.parse(value)
  return Number.isNaN(timestamp) ? null : Math.max(0, Math.ceil((timestamp - Date.now()) / 1000))
}

function headerValue(response, names) {
  for (const name of names) {
    const value = response?.headers?.get?.(name)
    if (value) return value
  }
  return null
}

function creditHeaders(response) {
  const used = headerValue(response, ['api-credits-used', 'x-api-credits-used', 'x-credits-used'])
  const remaining = headerValue(response, ['api-credits-left', 'api-credits-remaining', 'x-api-credits-left', 'x-credits-left', 'x-ratelimit-remaining'])
  const limit = headerValue(response, ['api-credits-limit', 'x-api-credits-limit', 'x-ratelimit-limit'])
  return {
    used: used ? Number(used) : null,
    remaining: remaining ? Number(remaining) : null,
    limit: limit ? Number(limit) : null,
  }
}

function resetMetadata(response) {
  const value = headerValue(response, ['ratelimit-reset', 'x-ratelimit-reset', 'x-rate-limit-reset'])
  if (!value) return { resetAt: null, resetSeconds: null }
  const numeric = Number(value)
  if (Number.isFinite(numeric)) {
    const resetAt = numeric > 1_000_000_000 ? new Date(numeric * 1000) : null
    return {
      resetAt: resetAt && !Number.isNaN(resetAt.getTime()) ? resetAt.toISOString() : null,
      resetSeconds: resetAt ? Math.max(0, Math.ceil((resetAt.getTime() - Date.now()) / 1000)) : Math.max(0, Math.ceil(numeric)),
    }
  }
  const resetAt = new Date(value)
  return {
    resetAt: Number.isNaN(resetAt.getTime()) ? null : resetAt.toISOString(),
    resetSeconds: Number.isNaN(resetAt.getTime()) ? null : Math.max(0, Math.ceil((resetAt.getTime() - Date.now()) / 1000)),
  }
}

function quotaScope(value) {
  const normalized = String(value ?? '').toLowerCase()
  if (/daily|per[ -]?day|day quota/.test(normalized)) return 'daily'
  if (/minute|per[ -]?minute|per[ -]?min|minute quota/.test(normalized)) return 'minute'
  return 'unknown'
}

function sanitizedMessageCategory({ errorCode, httpStatus, message, quotaScope: quotaScopeValue }) {
  const normalizedMessage = String(message ?? '').toLowerCase()
  if (quotaScopeValue === 'daily' || quotaScope(normalizedMessage) === 'daily') return 'DAILY_QUOTA'
  if (errorCode === 'provider_rate_limited' || httpStatus === 429) return 'RATE_LIMIT'
  if (errorCode === 'missing_api_key' || httpStatus === 401 || httpStatus === 403 || /api key|auth|credential/.test(normalizedMessage)) return 'AUTH'
  if (errorCode === 'unsupported_interval' || errorCode === 'unsupported_history_size' || errorCode === 'unsupported_history_range' || /invalid request|bad request|invalid symbol/.test(normalizedMessage)) return 'INVALID_REQUEST'
  if (errorCode === 'provider_timeout' || errorCode === 'timeout') return 'TIMEOUT'
  if (errorCode === 'request_failed' && httpStatus == null) return 'NETWORK'
  if (errorCode === 'provider_response_error' || errorCode === 'malformed_provider_response' || httpStatus != null) return 'PROVIDER_ERROR'
  return 'UNKNOWN'
}

function normalizedErrorClass(errorCode, category) {
  if (category === 'RATE_LIMIT' || category === 'DAILY_QUOTA') return 'RATE_LIMITED'
  if (category === 'AUTH') return 'AUTHENTICATION'
  if (category === 'INVALID_REQUEST') return 'INVALID_REQUEST'
  if (category === 'NETWORK') return 'NETWORK'
  if (category === 'TIMEOUT') return 'TIMEOUT'
  if (category === 'PROVIDER_ERROR') return 'PROVIDER_ERROR'
  return errorCode ? 'UNKNOWN' : 'UNKNOWN'
}

function createFailure({ operation, response, payload, errorCode, message, retryAfter = null }) {
  const httpStatus = Number.isInteger(response?.status) ? response.status : null
  const providerErrorCode = Number.isFinite(Number(payload?.code)) ? Number(payload.code) : null
  const scope = quotaScope(payload?.quota_scope ?? payload?.meta?.quota_scope ?? headerValue(response, ['ratelimit-scope', 'x-ratelimit-scope', 'x-rate-limit-scope']) ?? message)
  const sanitizedMessageCategoryValue = sanitizedMessageCategory({ errorCode, httpStatus, message, quotaScope: scope })
  return {
    operation,
    provider: 'twelvedata',
    httpStatus,
    providerErrorCode,
    normalizedErrorCode: errorCode,
    normalizedErrorClass: normalizedErrorClass(errorCode, sanitizedMessageCategoryValue),
    quotaScope: scope,
    retryAfterSeconds: retryAfter,
    ...resetMetadata(response),
    sanitizedMessageCategory: sanitizedMessageCategoryValue,
  }
}

async function responsePayload(response) {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export function createTwelveDataClient({ apiKey, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch,
  reserveCredits, recordCooldown, env = typeof process === 'undefined' ? {} : process.env } = {}) {
  const hosted = requiresSharedTwelveDataBudget(env)
  const reserve = reserveCredits ?? (hosted ? reserveHostedTwelveDataCredits : null)
  const cooldown = recordCooldown ?? (hosted ? recordHostedTwelveDataCooldown : null)

  async function account(operation, credits, request) {
    let reservedCredits = 0
    let submittedRequests = 0
    let budgetDenied = false
    const result = await request(async (url, init) => {
      if (reserve) {
        let allowed = false
        try { allowed = await reserve(credits) } catch { /* Fail closed without exposing storage details. */ }
        if (!allowed) { budgetDenied = true; throw new Error('provider_budget_unavailable') }
        reservedCredits = credits
      }
      if (init.signal?.aborted) throw new DOMException('Timed out before provider dispatch', 'AbortError')
      submittedRequests += 1
      return fetchImpl(url, init)
    })
    if (cooldown && (result.rateLimited || result.failure?.normalizedErrorCode === 'provider_rate_limited')) {
      try { await cooldown(result.failure?.retryAfterSeconds) } catch { /* Existing local cooldown and upstream quota still apply. */ }
    }
    const usage = { reservedCredits, submittedRequests, confirmedCredits: null, providerReportedWindowUsed: result.credits?.used ?? null }
    return budgetDenied ? { ok: false, provider: 'twelvedata', error: { code: 'provider_budget_unavailable', message: 'Shared provider capacity unavailable' },
      status: 429, failure: createFailure({ operation, errorCode: 'provider_rate_limited', retryAfter: 60 }), usage }
      : { ...result, usage }
  }
  return {
    getQuote(symbol, options = {}) { return account('quote', 1, async dispatch => {
      if (!apiKey) {
        return { ok: false, error: 'missing_api_key', provider: 'twelvedata', failure: createFailure({ operation: 'quote', errorCode: 'missing_api_key' }) }
      }

      const normalizedSymbol = canonicalSymbol(symbol)
      const providerIdentity = normalizedProviderIdentity(options.providerIdentity)
      const params = new URLSearchParams({ symbol: normalizedSymbol, apikey: apiKey })
      if (options.strictResearchQuote) params.set('interval', '1min')
      if (providerIdentity) {
        params.set('exchange', providerIdentity.exchange)
        params.set('mic_code', providerIdentity.compatibleMics[0])
      }

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

      try {
        const response = await dispatch(`https://api.twelvedata.com/quote?${params}`, {
          signal: controller.signal,
        })

        if (!response.ok) {
          const payload = await responsePayload(response)
          const errorCode = Number(payload?.code) === 429 || response.status === 429 ? 'provider_rate_limited' : 'request_failed'
          return { ok: false, error: errorCode, provider: 'twelvedata', status: response.status, failure: createFailure({ operation: 'quote', response, payload, errorCode, message: payload?.message, retryAfter: retryAfterSeconds(response) }) }
        }

        const payload = await responsePayload(response)
        if (payload?.status === 'error' || Number(payload?.code) >= 400) {
          const rateLimited = Number(payload?.code) === 429
          const errorCode = rateLimited ? 'provider_rate_limited' : 'provider_response_error'
          return {
            ok: false,
            provider: 'twelvedata',
            status: Number(payload?.code) || 400,
            error: errorCode,
            failure: createFailure({ operation: 'quote', response, payload, errorCode, message: payload?.message, retryAfter: retryAfterSeconds(response) }),
          }
        }
        const quote = payload?.quote ?? payload?.data?.[0] ?? payload ?? {}
        if (canonicalSymbol(quote.symbol ?? (providerIdentity ? null : normalizedSymbol)) !== normalizedSymbol || !providerIdentityMatches(quote, providerIdentity)
          || (options.strictResearchQuote && (!providerIdentity || quote.currency !== 'USD'))) {
          return { ok: false, error: 'provider_identity_mismatch', provider: 'twelvedata', failure: createFailure({ operation: 'quote', response, errorCode: 'provider_identity_mismatch' }) }
        }
        const price = Number(quote.close ?? quote.price)
        if (!Number.isFinite(price) || price <= 0) {
          return { ok: false, error: 'malformed_provider_response', provider: 'twelvedata', failure: createFailure({ operation: 'quote', response, errorCode: 'malformed_provider_response' }) }
        }
        const receivedAt = new Date().toISOString()
        const sourceTimestamp = quoteObservation(quote, options.strictResearchQuote)
        return {
          ok: true,
          provider: 'twelvedata',
          receivedAt,
          credits: creditHeaders(response),
          data: {
            symbol: normalizedSymbol,
            exchange: quote.exchange ?? null,
            mic: quote.mic_code ?? null,
            currency: typeof quote.currency === 'string' ? quote.currency : null,
            securityType: quote.type ?? null,
            price,
            bid: quote.bid,
            ask: quote.ask,
            bidSize: quote.bid_size ?? quote.bidSize,
            askSize: quote.ask_size ?? quote.askSize,
            open: quote.open,
            high: quote.high,
            low: quote.low,
            previousClose: quote.previous_close,
            change: quote.change,
            changePercent: quote.percent_change,
            volume: quote.volume,
            updatedAt: sourceTimestamp.value,
            sourceObservedAt: sourceTimestamp.value,
            sourceTimestampStatus: sourceTimestamp.status,
            ...researchQuoteFields(quote, options.strictResearchQuote),
          },
        }
      } catch (error) {
        return {
          ok: false,
          error: error?.name === 'AbortError' ? 'timeout' : 'request_failed',
          provider: 'twelvedata',
          failure: createFailure({ operation: 'quote', errorCode: error?.name === 'AbortError' ? 'timeout' : 'request_failed' }),
        }
      } finally { clearTimeout(timeoutId) }
    }) },

    getQuotes(symbols = [], options = {}) { return account('quote_batch', symbols.length, async dispatch => {
      if (!apiKey) {
        return { ok: false, error: { code: 'missing_api_key', message: 'Twelve Data API key is not configured' }, provider: 'twelvedata', failure: createFailure({ operation: 'quote_batch', errorCode: 'missing_api_key' }) }
      }
      if (!symbols.length) return { ok: true, provider: 'twelvedata', data: [], receivedAt: new Date().toISOString() }

      const descriptors = symbols.map((value) => {
        const symbol = canonicalSymbol(value)
        const providerIdentity = normalizedProviderIdentity(options.quoteIdentities?.[symbol])
        return {
          symbol,
          providerIdentity,
          requestSymbol: providerIdentity ? `${symbol}:${providerIdentity.exchange}` : symbol,
        }
      })
      const descriptorBySymbol = new Map(descriptors.map((item) => [item.symbol, item]))
      const descriptorByRequest = new Map(descriptors.map((item) => [item.requestSymbol, item]))

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

      try {
        const symbolsParam = descriptors.map((item) => encodeURIComponent(item.requestSymbol)).join(',')
        const interval = options.strictResearchQuotes ? '&interval=1min' : ''
        const response = await dispatch(`https://api.twelvedata.com/quote?symbol=${symbolsParam}${interval}&apikey=${apiKey}`, {
          signal: controller.signal,
        })

        if (!response.ok) {
          const payload = await responsePayload(response)
          const errorCode = Number(payload?.code) === 429 || response.status === 429 ? 'provider_rate_limited' : 'request_failed'
          return { ok: false, error: errorCode, provider: 'twelvedata', status: response.status, failure: createFailure({ operation: 'quote_batch', response, payload, errorCode, message: payload?.message, retryAfter: retryAfterSeconds(response) }) }
        }

        const payload = await responsePayload(response)
        if (payload?.status === 'error' || Number(payload?.code) >= 400) {
          const rateLimited = Number(payload?.code) === 429
          const errorCode = rateLimited ? 'provider_rate_limited' : 'provider_response_error'
          return {
            ok: false,
            provider: 'twelvedata',
            status: Number(payload?.code) || 400,
            error: errorCode,
            failure: createFailure({ operation: 'quote_batch', response, payload, errorCode, message: payload?.message, retryAfter: retryAfterSeconds(response) }),
          }
        }

        const hasSingleQuote = payload && !Array.isArray(payload?.data) && typeof payload === 'object' && payload.symbol && (payload.price || payload.close)
        const keyedQuotes = payload && typeof payload === 'object' && !Array.isArray(payload)
          ? Object.entries(payload).flatMap(([key, quote]) => {
            const requestKey = key.trim().toUpperCase()
            const descriptor = descriptorByRequest.get(requestKey) ?? descriptorBySymbol.get(canonicalSymbol(requestKey))
            if (!descriptor || !quote || typeof quote !== 'object' || Array.isArray(quote)
              || quote.status === 'error' || Number(quote.code) >= 400) return []
            const responseSymbol = canonicalSymbol(quote.symbol ?? (options.strictResearchQuotes ? null : descriptor.symbol))
            return responseSymbol === descriptor.symbol ? [{ quote: { ...quote, symbol: descriptor.symbol }, descriptor }] : []
          })
          : []
        const quotes = Array.isArray(payload?.data)
          ? payload.data.map((quote) => ({ quote, descriptor: descriptorBySymbol.get(canonicalSymbol(quote?.symbol)) }))
          : payload?.quote
            ? [{ quote: payload.quote, descriptor: descriptorBySymbol.get(canonicalSymbol(payload.quote?.symbol)) ?? descriptors[0] }]
            : hasSingleQuote
              ? [{ quote: payload, descriptor: descriptorBySymbol.get(canonicalSymbol(payload.symbol)) ?? descriptors[0] }]
              : keyedQuotes
        const receivedAt = new Date().toISOString()
        const identityIssues = []
        const rateLimited = (Array.isArray(payload?.data) ? payload.data : Object.values(payload ?? {}))
          .some(value => Number(value?.code) === 429)
        const data = quotes.map(({ quote, descriptor }) => {
          if (!descriptor || canonicalSymbol(quote?.symbol) !== descriptor.symbol || !providerIdentityMatches(quote, descriptor.providerIdentity)
            || (options.strictResearchQuotes && (!descriptor.providerIdentity || quote?.currency !== 'USD'))) {
            identityIssues.push({ symbol: descriptor?.symbol ?? canonicalSymbol(quote?.symbol), code: 'provider_identity_mismatch' })
            return null
          }
          const price = Number(quote.close ?? quote.price)
          if (!Number.isFinite(price) || price <= 0) return null
          if (quote.status === 'error' || Number(quote.code) >= 400) return null
          const sourceTimestamp = quoteObservation(quote, options.strictResearchQuotes)
          return {
            symbol: descriptor.symbol,
            exchange: quote.exchange ?? null,
            mic: quote.mic_code ?? null,
            currency: quote.currency ?? null,
            ...(descriptor.providerIdentity && quote.currency ? { instrumentIdentity: {
              exchange: quote.exchange.trim().toUpperCase(), mic: quote.mic_code.trim().toUpperCase(), currency: quote.currency,
            } } : {}),
            ...researchQuoteFields(quote, options.strictResearchQuotes),
            securityType: quote.type ?? null,
            price,
            bid: quote.bid,
            ask: quote.ask,
            bidSize: quote.bid_size ?? quote.bidSize,
            askSize: quote.ask_size ?? quote.askSize,
            open: quote.open,
            high: quote.high,
            low: quote.low,
            previousClose: quote.previous_close,
            change: quote.change,
            changePercent: quote.percent_change,
            volume: quote.volume,
            updatedAt: sourceTimestamp.value,
            sourceObservedAt: sourceTimestamp.value,
            sourceTimestampStatus: sourceTimestamp.status,
          }
        }).filter(Boolean)
        const returnedSymbols = new Set(data.map((quote) => quote.symbol))
        for (const descriptor of descriptors) {
          if (!returnedSymbols.has(descriptor.symbol) && !identityIssues.some((issue) => issue.symbol === descriptor.symbol)) {
            identityIssues.push({ symbol: descriptor.symbol, code: 'provider_quote_missing' })
          }
        }

        return {
          ok: true,
          provider: 'twelvedata',
          receivedAt,
          credits: creditHeaders(response),
          rateLimited,
          data: options.strictResearchQuotes ? data.filter(quote => quotes.filter(item => item.descriptor?.symbol === quote.symbol).length === 1) : data,
          identityIssues,
        }
      } catch (error) {
        return {
          ok: false,
          error: error?.name === 'AbortError' ? 'timeout' : 'request_failed',
          provider: 'twelvedata',
          failure: createFailure({ operation: 'quote_batch', errorCode: error?.name === 'AbortError' ? 'timeout' : 'request_failed' }),
        }
      } finally {
        clearTimeout(timeoutId)
      }
    }) },

    getCandles(symbol, options = {}) { return account('historical', 1, async dispatch => {
      if (!apiKey) return { ok: false, error: { code: 'missing_api_key', message: 'Twelve Data API key is not configured' }, provider: 'twelvedata', failure: createFailure({ operation: 'historical', errorCode: 'missing_api_key' }) }
      const interval = normalizeHistoricalInterval(options.interval)
      if (!interval) {
        return { ok: false, error: { code: 'unsupported_interval', message: 'Twelve Data historical candles support only daily intervals in Atlas' }, provider: 'twelvedata' }
      }
      const requestedSize = Number(options.limit ?? options.outputsize ?? APPROVED_HISTORY_SIZE)
      if (requestedSize !== APPROVED_HISTORY_SIZE) {
        return { ok: false, error: { code: 'unsupported_history_size', message: `Atlas historical requests require exactly ${APPROVED_HISTORY_SIZE} daily candles` }, provider: 'twelvedata' }
      }
      if (options.startDate || options.endDate || options.start || options.end || options.range) {
        return { ok: false, error: { code: 'unsupported_history_range', message: 'Custom historical ranges are not supported' }, provider: 'twelvedata' }
      }
      const outputsize = APPROVED_HISTORY_SIZE
      const normalizedSymbol = canonicalSymbol(symbol)
      const providerIdentity = normalizedProviderIdentity(options.providerIdentity)
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs)
      const startedAt = Date.now()
      try {
        const params = new URLSearchParams({
          symbol: normalizedSymbol,
          interval,
          outputsize: String(outputsize),
          order: 'asc',
          adjust: 'splits',
          apikey: apiKey,
        })
        if (providerIdentity) {
          params.set('exchange', providerIdentity.exchange)
          params.set('mic_code', providerIdentity.compatibleMics[0])
        }
        const response = await dispatch(`https://api.twelvedata.com/time_series?${params}`, { signal: controller.signal })
        clearTimeout(timeoutId)
        if (response.status === 429) {
          const payload = await responsePayload(response)
          const retryAfter = retryAfterSeconds(response)
          return { ok: false, provider: 'twelvedata', status: 429, retryAfterSeconds: retryAfter, durationMs: Date.now() - startedAt, error: { code: 'provider_rate_limited', message: 'Twelve Data rate limit reached' }, failure: createFailure({ operation: 'historical', response, payload, errorCode: 'provider_rate_limited', message: payload?.message, retryAfter }) }
        }
        if (!response.ok) {
          const payload = await responsePayload(response)
          const errorCode = Number(payload?.code) === 429 ? 'provider_rate_limited' : 'request_failed'
          const retryAfter = retryAfterSeconds(response)
          return { ok: false, provider: 'twelvedata', status: response.status, durationMs: Date.now() - startedAt, error: { code: errorCode, message: 'Twelve Data historical request failed' }, failure: createFailure({ operation: 'historical', response, payload, errorCode, message: payload?.message, retryAfter }) }
        }
        const payload = await responsePayload(response)
        if (payload?.status === 'error' || Number(payload?.code) >= 400) {
          const rateLimited = Number(payload?.code) === 429
          const errorCode = rateLimited ? 'provider_rate_limited' : 'provider_response_error'
          const retryAfter = retryAfterSeconds(response)
          return {
            ok: false,
            provider: 'twelvedata',
            status: Number(payload?.code) || 400,
            durationMs: Date.now() - startedAt,
            error: {
              code: errorCode,
              message: rateLimited ? 'Twelve Data rate limit reached' : 'Twelve Data rejected the historical request',
            },
            failure: createFailure({ operation: 'historical', response, payload, errorCode, message: payload?.message, retryAfter }),
          }
        }
        if (!Array.isArray(payload?.values)) {
          return { ok: false, provider: 'twelvedata', durationMs: Date.now() - startedAt, error: { code: 'malformed_provider_response', message: 'Twelve Data historical response is malformed' }, failure: createFailure({ operation: 'historical', response, errorCode: 'malformed_provider_response' }) }
        }
        const responseSymbol = canonicalSymbol(payload?.meta?.symbol)
        const responseIdentityInvalid = providerIdentity
          ? responseSymbol !== normalizedSymbol || !providerIdentityMatches(payload?.meta, providerIdentity)
          : responseSymbol && responseSymbol !== normalizedSymbol
        if (responseIdentityInvalid) {
          return { ok: false, provider: 'twelvedata', durationMs: Date.now() - startedAt, error: { code: 'provider_identity_mismatch', message: 'Twelve Data historical identity did not match the requested security' }, failure: createFailure({ operation: 'historical', response, errorCode: 'provider_identity_mismatch' }) }
        }
        return {
          ok: true,
          provider: 'twelvedata',
          data: payload.values,
          metadata: payload.meta ?? {},
          requestedCount: outputsize,
          durationMs: Date.now() - startedAt,
          receivedAt: new Date().toISOString(),
          credits: creditHeaders(response),
        }
      } catch (error) {
        clearTimeout(timeoutId)
        return {
          ok: false,
          provider: 'twelvedata',
          durationMs: Date.now() - startedAt,
          error: {
            code: error?.name === 'AbortError' ? 'provider_timeout' : 'request_failed',
            message: error?.name === 'AbortError' ? 'Twelve Data historical request timed out' : 'Twelve Data historical request failed',
          },
          failure: createFailure({ operation: 'historical', errorCode: error?.name === 'AbortError' ? 'provider_timeout' : 'request_failed' }),
        }
      }
    }) },
  }
}

function quoteObservation(quote, strict) {
  return normalizeSourceObservationTimestamp(strict ? quote.last_quote_at : quote.last_quote_at ?? quote.timestamp ?? quote.datetime)
}

function researchQuoteFields(quote, strict) {
  return strict ? { researchQuote: true, delayed: quote.is_delayed === true || quote.delayed === true,
    marketOpen: quote.is_market_open === true, priceBasis: 'AS_TRADED_AT_OBSERVATION' } : {}
}
