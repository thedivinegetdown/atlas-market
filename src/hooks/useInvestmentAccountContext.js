import { useCallback, useEffect, useRef, useState } from 'react'
import { workspaceApiClient } from '../api/workspaceApiClient.js'

function message(error, fallback) {
  return error instanceof Error ? error.message : fallback
}

export function useInvestmentAccountContext(decisionDomain) {
  const [context, setContext] = useState(null)
  const [error, setError] = useState(null)
  const [saveResult, setSaveResult] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const requestSequence = useRef(0)
  const saveInFlight = useRef(false)

  const refresh = useCallback(async () => {
    const requestId = ++requestSequence.current
    setContext(null)
    setError(null)
    setLoading(true)
    try {
      const result = await workspaceApiClient.getInvestmentAccountContext(decisionDomain)
      if (requestSequence.current === requestId && result?.decisionDomain === decisionDomain) setContext(result)
    } catch (loadError) {
      if (requestSequence.current === requestId) setError(message(loadError, 'Investment account context is unavailable'))
    } finally {
      if (requestSequence.current === requestId) setLoading(false)
    }
  }, [decisionDomain])

  useEffect(() => {
    const request = globalThis.setTimeout(() => void refresh(), 0)
    return () => globalThis.clearTimeout(request)
  }, [refresh])

  const save = useCallback(async (snapshot) => {
    if (saveInFlight.current) return null
    saveInFlight.current = true
    setSaving(true)
    setError(null)
    setSaveResult(null)
    try {
      const result = await workspaceApiClient.saveInvestmentAccountContext({ decisionDomain, asOfDate: snapshot.asOfDate, fractionalPlanningSymbols: snapshot.fractionalPlanningSymbols,
        vtiTargetAllocationPercent: snapshot.vtiTargetAllocationPercent,
        cashUsd: snapshot.cashUsd, totalContributionsUsd: snapshot.totalContributionsUsd, holdings: snapshot.holdings })
      if (result?.savedRecord) setContext((current) => ({ ...(current ?? {}), decisionDomain, accountId: result.accountId, latest: result.savedRecord }))
      setSaveResult(result)
      return result
    } catch (saveError) {
      setError(message(saveError, 'Investment account Save Review failed'))
      throw saveError
    } finally {
      saveInFlight.current = false
      setSaving(false)
    }
  }, [decisionDomain])

  return { context, error, saveResult, loading, saving, refresh, save }
}
