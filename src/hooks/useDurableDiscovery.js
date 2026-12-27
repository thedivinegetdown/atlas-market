import { useEffect, useRef, useState } from 'react'
import { workspaceApiClient } from '../api/workspaceApiClient.js'

export function useDurableDiscovery(identityKey) {
  const [server, setServer] = useState(null)
  const [serverIdentity, setServerIdentity] = useState(null)
  const [error, setError] = useState(null)
  const [busyIdentity, setBusyIdentity] = useState(null)
  const generation = useRef(0)
  const pending = useRef(null)
  useEffect(() => {
    if (!identityKey) return
    let disposed = false
    let timer
    async function poll() {
      if (disposed) return
      if (pending.current?.identityKey !== identityKey) {
        const request = ++generation.current
        try {
          const result = await workspaceApiClient.getDurableDiscovery()
          if (!disposed && generation.current === request) { setServer(result); setServerIdentity(identityKey) }
          if (result.mode === 'BROWSER') return
        } catch { /* Direct browser screening is independently gated by the server. */ }
      }
      if (!disposed) timer = setTimeout(poll, 15_000)
    }
    void poll()
    return () => { disposed = true; clearTimeout(timer); generation.current += 1 }
  }, [identityKey])

  async function control(operation, parameters) {
    if (!identityKey || pending.current?.identityKey === identityKey) return
    const request = ++generation.current
    const marker = { identityKey, request }
    pending.current = marker
    setBusyIdentity(identityKey)
    setError(null)
    try {
      const result = await workspaceApiClient.controlDurableDiscovery(operation, parameters)
      if (generation.current === request) setServer(previous => ({ ...previous,
        ...(Object.hasOwn(result, 'run') ? { run: result.run } : {}),
        ...(result.financialRevalidation ? { financialRevalidation: result.financialRevalidation } : {}),
        ...(operation === 'authorize-sec-budget' ? { secBudgetAdjustment: result.secBudgetAdjustment } : {}),
        ...(result.notificationMonitoring ? { notificationMonitoring: result.notificationMonitoring } : {}),
        ...(previous?.weeklyRecurring && ['start', 'cancel', 'disable'].includes(operation) ? { runnerAuthorized: false, secBudgetAdjustmentAvailable: false, secBudgetAdjustment: null, nextExpectedExecution: null, notificationMonitoring: { ...previous.notificationMonitoring, enabled: false } } : {}) }))
      return result
    } catch (failure) {
      if (generation.current === request) setError({ identityKey, message: failure instanceof Error ? failure.message : 'Server discovery is unavailable.' })
    } finally {
      if (pending.current === marker) { pending.current = null; setBusyIdentity(null) }
    }
  }
  return { server: serverIdentity === identityKey ? server : null, error: error && error.identityKey === identityKey ? error.message : null, busy: Boolean(identityKey && busyIdentity === identityKey), control }
}
