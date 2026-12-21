import { readDiscoveryApproval } from './discoveryActivation.js'

export function isWeeklyDiscoveryConfigured(env) {
  try { return JSON.parse(env?.ATLAS_DISCOVERY_APPROVAL ?? '{}')?.weeklyRecurring === true } catch { return false }
}

export function readWeeklyDiscoveryApproval(env, now = Date.now()) {
  const approval = readDiscoveryApproval(env, now)
  const allowance = approval?.providerAllowance
  return isWeeklyDiscoveryConfigured(env) && approval && !env.ATLAS_LONG_TERM_MONITOR_APPROVAL
    && allowance.quotesPerMinute === 0 && allowance.quotesPerDay === 0 && allowance.secPerMinute === 2 && allowance.secPerDay === 220
    && Date.parse(approval.expiresAt) - now <= 14 * 86_400_000 ? approval : null
}
