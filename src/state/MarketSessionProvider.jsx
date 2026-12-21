import { useCallback, useEffect, useMemo, useRef } from 'react'
import { createInvestmentDiscoveryCycle } from '../../lib/discovery/investmentDiscoveryCycle.js'
import { workspaceApiClient } from '../api/workspaceApiClient.js'
import {
  isReusableQuoteEvidence,
  isReusableWatchlistSnapshot,
  MarketSessionContext,
  normalizeMarketSessionSymbol,
} from './marketSessionState.js'

function immutableSnapshot(snapshot) {
  const quotes = snapshot.quotes.map((quote) => Object.freeze({
    ...quote,
    provenance: Object.freeze({ ...quote.provenance }),
  }))
  return Object.freeze({ ...snapshot, quotes: Object.freeze(quotes) })
}

export function MarketSessionProvider({ identityKey, children }) {
  const snapshotRef = useRef(null)
  const screeningRef = useRef(null)
  const comparisonDisclosuresRef = useRef(null)
  const discoveryCycle = useMemo(() => {
    let storage
    try { storage = typeof window === 'undefined' ? undefined : window.sessionStorage } catch { /* Session-memory fallback. */ }
    return createInvestmentDiscoveryCycle({ identityKey, storage,
      requestPage: (offset, universe, limit) => workspaceApiClient.screenInvestmentResearch(offset, universe, limit),
      withLock: async run => {
        if (typeof navigator !== 'undefined' && navigator.locks?.request) {
          return navigator.locks.request('atlas-owner-discovery-cycle', { ifAvailable: true }, lock => lock ? run() : undefined)
        }
        return run()
      },
      onProgress: ({ results, retryAt }) => {
        const previous = screeningRef.current?.identityKey === identityKey ? screeningRef.current.progress : null
        screeningRef.current = { identityKey, progress: { universe: previous?.universe ?? 'top100', results, retryAt, changes: previous?.changes ?? [] } }
      },
    })
  }, [identityKey])
  useEffect(() => {
    discoveryCycle.activate()
    return () => discoveryCycle.dispose()
  }, [discoveryCycle])

  const readResearchScreenProgress = useCallback(() => {
    const snapshot = screeningRef.current
    if (identityKey && snapshot?.identityKey === identityKey) return snapshot.progress
    const cycle = discoveryCycle.getSnapshot()
    return identityKey && cycle.status !== 'IDLE' ? { universe: 'top100', results: cycle.results, retryAt: cycle.retryAt } : null
  }, [identityKey, discoveryCycle])

  const writeResearchScreenProgress = useCallback((progress) => {
    const cycle = discoveryCycle.getSnapshot()
    if (!identityKey || cycle.status === 'RUNNING' || cycle.inFlight || !['registered', 'top100'].includes(progress?.universe)) return false
    screeningRef.current = { identityKey, progress }
    return true
  }, [identityKey, discoveryCycle])

  const readWatchlist = useCallback(() => {
    const snapshot = snapshotRef.current
    if (!identityKey || snapshot?.identityKey !== identityKey || !isReusableWatchlistSnapshot(snapshot)) return null
    return snapshot
  }, [identityKey])

  const readComparisonDisclosures = useCallback(() => {
    const snapshot = comparisonDisclosuresRef.current
    return identityKey && snapshot?.identityKey === identityKey ? snapshot.disclosures : {}
  }, [identityKey])

  const writeComparisonDisclosures = useCallback(disclosure => {
    if (!identityKey || !disclosure?.symbol) return
    comparisonDisclosuresRef.current = { identityKey, disclosures: { ...readComparisonDisclosures(), [disclosure.symbol]: disclosure } }
  }, [identityKey, readComparisonDisclosures])

  const writeWatchlist = useCallback(({ quotes, selectedSymbol, selectedGroup, nextRefreshAt } = {}) => {
    const reusableQuotes = (Array.isArray(quotes) ? quotes : []).filter((quote) => isReusableQuoteEvidence(quote))
    const requestedSymbol = normalizeMarketSessionSymbol(selectedSymbol)
    const reusableSelectedSymbol = reusableQuotes.some((quote) => normalizeMarketSessionSymbol(quote.symbol) === requestedSymbol)
      ? requestedSymbol
      : normalizeMarketSessionSymbol(reusableQuotes[0]?.symbol)
    const snapshot = { identityKey, quotes: reusableQuotes, selectedSymbol: reusableSelectedSymbol, selectedGroup, nextRefreshAt, capturedAt: new Date().toISOString() }
    if (!identityKey || !isReusableWatchlistSnapshot(snapshot)) return false
    snapshotRef.current = immutableSnapshot(snapshot)
    return true
  }, [identityKey])

  const selectWatchlistSymbol = useCallback((symbol) => {
    const snapshot = readWatchlist()
    const nextSymbol = normalizeMarketSessionSymbol(symbol)
    if (!snapshot || !snapshot.quotes.some((quote) => normalizeMarketSessionSymbol(quote.symbol) === nextSymbol)) return false
    snapshotRef.current = immutableSnapshot({ ...snapshot, selectedSymbol: nextSymbol })
    return true
  }, [readWatchlist])

  const readQuote = useCallback((symbol) => {
    const expectedSymbol = normalizeMarketSessionSymbol(symbol)
    const quote = readWatchlist()?.quotes.find((item) => normalizeMarketSessionSymbol(item?.symbol) === expectedSymbol)
    return isReusableQuoteEvidence(quote, expectedSymbol) ? quote : null
  }, [readWatchlist])

  const value = useMemo(() => ({
    identityKey,
    readQuote,
    readWatchlist,
    selectWatchlistSymbol,
    writeWatchlist,
    readResearchScreenProgress,
    writeResearchScreenProgress,
    readComparisonDisclosures,
    writeComparisonDisclosures,
    discoveryCycle,
  }), [identityKey, readQuote, readWatchlist, selectWatchlistSymbol, writeWatchlist, readResearchScreenProgress, writeResearchScreenProgress, readComparisonDisclosures, writeComparisonDisclosures, discoveryCycle])

  return <MarketSessionContext.Provider value={value}>{children}</MarketSessionContext.Provider>
}
