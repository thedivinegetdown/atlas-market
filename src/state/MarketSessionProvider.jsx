import { useCallback, useMemo, useRef } from 'react'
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

  const readResearchScreenProgress = useCallback(() => {
    const snapshot = screeningRef.current
    return identityKey && snapshot?.identityKey === identityKey ? snapshot.progress : null
  }, [identityKey])

  const writeResearchScreenProgress = useCallback((progress) => {
    if (!identityKey || !['registered', 'top100'].includes(progress?.universe)) return false
    screeningRef.current = { identityKey, progress }
    return true
  }, [identityKey])

  const readWatchlist = useCallback(() => {
    const snapshot = snapshotRef.current
    if (!identityKey || snapshot?.identityKey !== identityKey || !isReusableWatchlistSnapshot(snapshot)) return null
    return snapshot
  }, [identityKey])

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
  }), [identityKey, readQuote, readWatchlist, selectWatchlistSymbol, writeWatchlist, readResearchScreenProgress, writeResearchScreenProgress])

  return <MarketSessionContext.Provider value={value}>{children}</MarketSessionContext.Provider>
}
