import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { workspaceApiClient } from '../api/workspaceApiClient.js'
import { createPollingSubscription } from '../../lib/market/pollingSubscription.js'
import {
  getWatchlistSecurities,
  normalizeWatchlistGroup,
  RESEARCH_ONLY_SECURITIES,
  WATCHLIST_GROUPS,
} from '../../lib/market/longTermWatchlist.js'

const defaultSymbols = getWatchlistSecurities(WATCHLIST_GROUPS.CORE).map((item) => item.symbol)
const emptyQuotes = []
const PROVIDER_MINUTE_MS = 60 * 1000

function getErrorMessage(error) {
  return error instanceof Error ? error.message : 'Unable to load market data'
}

function getMockOnlyMessage(response, quotes) {
  if (!quotes.length || !quotes.every((quote) => quote?.provenance?.dataStatus === 'MOCK')) return null
  const issue = response?.marketDataIssue
  const base = 'Live Watchlist quotes were not acquired. Mock-only fallback is shown and is not current market evidence.'
  if (!issue) return `${base} Provider failure details are unavailable.`
  if (issue.code === 'provider_rate_limited') {
    return issue.quotaScope === 'daily'
      ? `${base} Twelve Data reported a daily quota limit.`
      : `${base} Twelve Data reported provider rate limiting.`
  }
  if (issue.classification === 'AUTHENTICATION') return `${base} Twelve Data authentication was unavailable.`
  if (issue.classification === 'TIMEOUT') return `${base} The Twelve Data request timed out.`
  if (issue.classification === 'NETWORK') return `${base} The Twelve Data request failed in transport.`
  if (issue.classification === 'PROVIDER_ERROR') return `${base} Twelve Data returned an unusable provider response.`
  return `${base} Provider failure classification: unavailable.`
}

function mergeGroupQuotes(current, next, group) {
  const groupSymbols = new Set(getWatchlistSecurities(group).map((item) => item.symbol))
  return [...current.filter((quote) => !groupSymbols.has(quote.symbol)), ...next]
}

export function useWatchlist({
  initialQuotes = emptyQuotes,
  initialSymbol = defaultSymbols[0],
  initialGroup = WATCHLIST_GROUPS.CORE,
  initialNextRefreshAt = null,
  pollingIntervalMs = null,
  autoLoad = true,
  onSnapshot,
  providerMinuteMs = PROVIDER_MINUTE_MS,
} = {}) {
  const normalizedInitialGroup = normalizeWatchlistGroup(initialGroup) ?? WATCHLIST_GROUPS.CORE
  const [quotes, setQuotes] = useState(initialQuotes)
  const [selectedSymbol, setSelectedSymbol] = useState(initialSymbol)
  const [selectedGroup, setSelectedGroup] = useState(normalizedInitialGroup)
  const [isLoading, setIsLoading] = useState(autoLoad && initialQuotes.length === 0)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState(null)
  const [nextRefreshAt, setNextRefreshAt] = useState(Number(initialNextRefreshAt) || 0)
  const [isPacing, setIsPacing] = useState(Boolean(Number(initialNextRefreshAt)))
  const autoLoadStarted = useRef(false)

  const fetchQuotes = useCallback(async (group = selectedGroup, refresh = false) => {
    const normalizedGroup = normalizeWatchlistGroup(group)
    if (!normalizedGroup) return []
    if (Date.now() < nextRefreshAt) {
      setError('Provider pacing is active. Wait for the next provider minute before refreshing another Watchlist group.')
      return []
    }
    setIsPacing(false)

    const reservedUntil = Date.now() + providerMinuteMs
    setIsRefreshing(true)
    setError(null)

    try {
      const response = await workspaceApiClient.getWatchlist(normalizedGroup, { refresh })
      if (response.acquisition?.mode === 'PASSIVE') return []
      const nextGroupQuotes = response.quotes ?? []
      const pacedUntil = (response.acquisition?.plannedSymbols?.length ?? 0) > 0 ? reservedUntil : nextRefreshAt
      if (pacedUntil > nextRefreshAt) {
        setNextRefreshAt(pacedUntil)
        setIsPacing(true)
      }
      const groupSecurities = getWatchlistSecurities(normalizedGroup)
      const nextSelectedSymbol = groupSecurities.some((item) => item.symbol === selectedSymbol)
        ? selectedSymbol
        : groupSecurities[0]?.symbol ?? selectedSymbol
      setQuotes((current) => {
        const mergedQuotes = mergeGroupQuotes(current, nextGroupQuotes, normalizedGroup)
        onSnapshot?.({ quotes: mergedQuotes, selectedSymbol: nextSelectedSymbol, selectedGroup: normalizedGroup, nextRefreshAt: pacedUntil })
        return mergedQuotes
      })
      setSelectedSymbol(nextSelectedSymbol)
      setError(getMockOnlyMessage(response, nextGroupQuotes))
      return nextGroupQuotes
    } catch (fetchError) {
      setNextRefreshAt(reservedUntil)
      setIsPacing(true)
      setError(getErrorMessage(fetchError))
      return []
    } finally {
      setIsLoading(false)
      setIsRefreshing(false)
    }
  }, [nextRefreshAt, onSnapshot, providerMinuteMs, selectedGroup, selectedSymbol])

  useEffect(() => {
    const remaining = nextRefreshAt - Date.now()
    const timeoutId = setTimeout(() => setIsPacing(false), Math.max(0, remaining))
    return () => clearTimeout(timeoutId)
  }, [nextRefreshAt])

  useEffect(() => {
    if (initialQuotes.length > 0 || !autoLoad || autoLoadStarted.current) return
    autoLoadStarted.current = true

    if (pollingIntervalMs) {
      const subscription = createPollingSubscription({
        intervalMs: pollingIntervalMs,
        fetcher: () => fetchQuotes(selectedGroup),
        onError: (subscriptionError) => setError(getErrorMessage(subscriptionError)),
      })
      subscription.start()
      return () => subscription.stop()
    }

    let active = true
    void Promise.resolve().then(() => active && fetchQuotes(selectedGroup))
    return () => { active = false }
  }, [autoLoad, fetchQuotes, initialQuotes, pollingIntervalMs, selectedGroup])

  const selectedQuote = useMemo(() => {
    return quotes.find((quote) => quote.symbol === selectedSymbol) ?? null
  }, [quotes, selectedSymbol])

  const selectSymbol = useCallback((symbol) => {
    if (symbol) {
      setSelectedSymbol(symbol)
      onSnapshot?.({ quotes, selectedSymbol: symbol, selectedGroup, nextRefreshAt })
    }
  }, [nextRefreshAt, onSnapshot, quotes, selectedGroup])

  const selectGroup = useCallback((group) => {
    const normalizedGroup = normalizeWatchlistGroup(group)
    if (!normalizedGroup) return
    const firstSymbol = getWatchlistSecurities(normalizedGroup)[0]?.symbol
    setSelectedGroup(normalizedGroup)
    if (firstSymbol) setSelectedSymbol(firstSymbol)
    onSnapshot?.({ quotes, selectedSymbol: firstSymbol, selectedGroup: normalizedGroup, nextRefreshAt })
  }, [nextRefreshAt, onSnapshot, quotes])

  return {
    quotes,
    selectedSymbol,
    setSelectedSymbol: selectSymbol,
    selectedQuote,
    selectedGroup,
    setSelectedGroup: selectGroup,
    securities: getWatchlistSecurities(selectedGroup),
    researchOnly: RESEARCH_ONLY_SECURITIES,
    isLoading,
    isRefreshing,
    isPacing,
    nextRefreshAt,
    error,
    refresh: () => fetchQuotes(selectedGroup, true),
  }
}
