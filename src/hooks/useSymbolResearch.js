import { useCallback, useEffect, useRef, useState } from 'react'
import { workspaceApiClient } from '../api/workspaceApiClient.js'
import { isReusableQuoteEvidence } from '../state/marketSessionState.js'

function message(error, fallback) {
  return error instanceof Error ? error.message : fallback
}

export function useSymbolResearch({ symbol, initialOverview = null, initialQuote = null, initialScanner = null, initialFundamentalEvidence = null, initialFilingDocumentEvidence = null, initialQuarterlyFilingDocumentEvidence = null, initialInvestmentThesisHistory = [], autoLoad = true, includeCompanyResearch = true, includeThesisHistory = includeCompanyResearch, includeMarketResearch = true } = {}) {
  const reusableQuote = isReusableQuoteEvidence(initialQuote ?? initialOverview?.quote, symbol)
    ? initialQuote ?? initialOverview.quote
    : null
  const [overview, setOverview] = useState(() => reusableQuote
    ? { ...(initialOverview ?? {}), quote: reusableQuote }
    : initialOverview)
  const [scanner, setScanner] = useState(initialScanner)
  const [fundamentalEvidence, setFundamentalEvidence] = useState(initialFundamentalEvidence)
  const [filingDocumentEvidence, setFilingDocumentEvidence] = useState(initialFilingDocumentEvidence)
  const [quarterlyFilingDocumentEvidence, setQuarterlyFilingDocumentEvidence] = useState(initialQuarterlyFilingDocumentEvidence)
  const [investmentThesisHistory, setInvestmentThesisHistory] = useState(initialInvestmentThesisHistory)
  const [overviewError, setOverviewError] = useState(null)
  const [scannerError, setScannerError] = useState(null)
  const [fundamentalError, setFundamentalError] = useState(null)
  const [investmentThesisHistoryError, setInvestmentThesisHistoryError] = useState(null)
  const [investmentThesisSaveError, setInvestmentThesisSaveError] = useState(null)
  const [investmentThesisSaveResult, setInvestmentThesisSaveResult] = useState(null)
  const [savingInvestmentThesis, setSavingInvestmentThesis] = useState(false)
  const [loading, setLoading] = useState(autoLoad)
  const [marketLoading, setMarketLoading] = useState(false)
  const requestSequence = useRef(0)
  const marketSequence = useRef(0)
  const investmentThesisSaveInFlight = useRef(false)

  const refreshMarket = useCallback(async () => {
    if (!symbol) return
    const requestId = ++marketSequence.current
    setMarketLoading(true)
    setOverviewError(null)
    setScannerError(null)
    const [overviewResult, scannerResult] = await Promise.allSettled([
      workspaceApiClient.getResearchHistory(symbol, { skipQuote: Boolean(reusableQuote) }),
      workspaceApiClient.getGovernedReviewPreparationStatus(),
    ])
    if (marketSequence.current !== requestId) return
    if (overviewResult.status === 'fulfilled') {
      setOverview(reusableQuote
        ? { ...overviewResult.value, quote: reusableQuote }
        : overviewResult.value)
    }
    else setOverviewError(message(overviewResult.reason, 'Symbol market evidence is unavailable'))
    if (scannerResult.status === 'fulfilled') setScanner(scannerResult.value)
    else setScannerError(message(scannerResult.reason, 'Stored Scanner evidence is unavailable'))
    setMarketLoading(false)
  }, [reusableQuote, symbol])

  const refreshFiling = useCallback(async () => {
    if (!symbol || !includeCompanyResearch) { setLoading(false); return }
    const requestId = ++requestSequence.current
    setLoading(true)
    setFundamentalError(null)
    setInvestmentThesisHistoryError(null)
    const [fundamentalResult, thesisHistoryResult] = await Promise.allSettled([
      includeMarketResearch ? workspaceApiClient.getFundamentalResearchEvidence(symbol)
        : workspaceApiClient.getFundamentalResearchEvidence(symbol, { includeQuarterly: true }),
      includeThesisHistory ? workspaceApiClient.getInvestmentThesisVersions(symbol) : null,
    ])
    if (requestSequence.current !== requestId) return
    if (fundamentalResult.status === 'fulfilled') {
      setFundamentalEvidence(fundamentalResult.value?.fundamentalEvidence ?? null)
      setFilingDocumentEvidence(fundamentalResult.value?.filingDocumentEvidence ?? null)
      setQuarterlyFilingDocumentEvidence(fundamentalResult.value?.quarterlyFilingDocumentEvidence ?? null)
    }
    else setFundamentalError(message(fundamentalResult.reason, 'Fundamental evidence is unavailable'))
    if (thesisHistoryResult.status === 'fulfilled') setInvestmentThesisHistory(thesisHistoryResult.value?.versions ?? [])
    else setInvestmentThesisHistoryError(message(thesisHistoryResult.reason, 'Investment thesis history is unavailable'))
    setLoading(false)
  }, [includeCompanyResearch, includeThesisHistory, includeMarketResearch, symbol])

  const saveReviewedInvestmentThesis = useCallback(async ({ reviewFingerprint, assumptionProfileVersion } = {}) => {
    if (!symbol || !includeThesisHistory || investmentThesisSaveInFlight.current) return null
    investmentThesisSaveInFlight.current = true
    setSavingInvestmentThesis(true)
    setInvestmentThesisSaveError(null)
    setInvestmentThesisSaveResult(null)
    try {
      const result = await workspaceApiClient.saveReviewedInvestmentThesis({ symbol, reviewFingerprint, assumptionProfileVersion })
      if (result?.savedVersion) {
        setInvestmentThesisHistory((current) => [result.savedVersion, ...current.filter((item) => item.id !== result.savedVersion.id)])
      }
      setInvestmentThesisSaveResult(result)
      return result
    } catch (error) {
      setInvestmentThesisSaveError(message(error, 'Investment thesis Save Review failed'))
      throw error
    } finally {
      investmentThesisSaveInFlight.current = false
      setSavingInvestmentThesis(false)
    }
  }, [includeThesisHistory, symbol])

  useEffect(() => {
    if (!autoLoad) return undefined
    const request = globalThis.setTimeout(() => {
      void refreshFiling()
      if (includeMarketResearch) void refreshMarket()
    }, 0)
    return () => {
      globalThis.clearTimeout(request)
      requestSequence.current += 1
      marketSequence.current += 1
    }
  }, [autoLoad, includeMarketResearch, refreshFiling, refreshMarket])

  return { overview, scanner, fundamentalEvidence, filingDocumentEvidence, quarterlyFilingDocumentEvidence, investmentThesisHistory, overviewError, scannerError, fundamentalError,
    investmentThesisHistoryError, investmentThesisSaveError, investmentThesisSaveResult, savingInvestmentThesis,
    saveReviewedInvestmentThesis, loading, marketLoading, refreshMarket, refreshFiling }
}
