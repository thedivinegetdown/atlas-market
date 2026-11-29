import { useCallback, useEffect, useRef, useState } from 'react'
import { workspaceApiClient } from '../api/workspaceApiClient.js'
import { isReusableQuoteEvidence } from '../state/marketSessionState.js'

function message(error, fallback) {
  return error instanceof Error ? error.message : fallback
}

export function useSymbolResearch({ symbol, initialOverview = null, initialQuote = null, initialScanner = null, initialFundamentalEvidence = null, autoLoad = true } = {}) {
  const reusableQuote = isReusableQuoteEvidence(initialQuote ?? initialOverview?.quote, symbol)
    ? initialQuote ?? initialOverview.quote
    : null
  const [overview, setOverview] = useState(() => reusableQuote
    ? { ...(initialOverview ?? {}), quote: reusableQuote }
    : initialOverview)
  const [scanner, setScanner] = useState(initialScanner)
  const [fundamentalEvidence, setFundamentalEvidence] = useState(initialFundamentalEvidence)
  const [overviewError, setOverviewError] = useState(null)
  const [scannerError, setScannerError] = useState(null)
  const [fundamentalError, setFundamentalError] = useState(null)
  const [loading, setLoading] = useState(autoLoad)
  const requestSequence = useRef(0)

  const refresh = useCallback(async () => {
    if (!symbol) return
    const requestId = requestSequence.current + 1
    requestSequence.current = requestId
    setLoading(true)
    setOverviewError(null)
    setScannerError(null)
    setFundamentalError(null)
    const [overviewResult, scannerResult, fundamentalResult] = await Promise.allSettled([
      workspaceApiClient.getResearchHistory(symbol, { skipQuote: Boolean(reusableQuote) }),
      workspaceApiClient.getGovernedReviewPreparationStatus(),
      workspaceApiClient.getFundamentalEvidence(symbol),
    ])
    if (requestSequence.current !== requestId) return
    if (overviewResult.status === 'fulfilled') {
      setOverview(reusableQuote
        ? { ...overviewResult.value, quote: reusableQuote }
        : overviewResult.value)
    }
    else setOverviewError(message(overviewResult.reason, 'Symbol market evidence is unavailable'))
    if (scannerResult.status === 'fulfilled') setScanner(scannerResult.value)
    else setScannerError(message(scannerResult.reason, 'Stored Scanner evidence is unavailable'))
    if (fundamentalResult.status === 'fulfilled') setFundamentalEvidence(fundamentalResult.value)
    else setFundamentalError(message(fundamentalResult.reason, 'Fundamental evidence is unavailable'))
    setLoading(false)
  }, [reusableQuote, symbol])

  useEffect(() => {
    if (!autoLoad) return undefined
    const request = globalThis.setTimeout(() => void refresh(), 0)
    return () => globalThis.clearTimeout(request)
  }, [autoLoad, refresh])

  return { overview, scanner, fundamentalEvidence, overviewError, scannerError, fundamentalError, loading, refresh }
}
