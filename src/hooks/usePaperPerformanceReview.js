import { useCallback, useEffect, useRef, useState } from 'react'
import { workspaceApiClient } from '../api/workspaceApiClient.js'

export function usePaperReport(request, { asOf, enabled = true, fallback }) {
  const [result, setResult] = useState(null)
  const requestId = useRef(0)
  const refresh = useCallback(async () => {
    if (!enabled) return null
    const id = ++requestId.current
    setResult({ asOf, value: null, isLoading: true, error: null })
    try {
      const value = await request({ asOf })
      if (id === requestId.current) setResult({ asOf, value, isLoading: false, error: null })
      return value
    } catch (cause) {
      if (id === requestId.current) setResult({ asOf, value: null, isLoading: false,
        error: cause instanceof Error ? cause.message : fallback })
      return null
    }
  }, [asOf, enabled, fallback, request])

  useEffect(() => {
    if (!enabled) return undefined
    const timer = setTimeout(() => void refresh(), 0)
    return () => {
      clearTimeout(timer)
      requestId.current += 1
    }
  }, [enabled, refresh])

  const visible = enabled && result?.asOf === asOf ? result : null
  return { value: visible?.value ?? null, isLoading: visible?.isLoading ?? enabled, error: visible?.error ?? null, refresh }
}

const loadPerformance = (options) => workspaceApiClient.getPaperPerformanceReview(options)

export function usePaperPerformanceReview(options = {}) {
  const { value, ...state } = usePaperReport(loadPerformance, { ...options, fallback: 'Unable to load paper performance review' })
  return { review: value, ...state }
}
