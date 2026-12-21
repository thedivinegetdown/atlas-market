import { isSecIdentifyingUserAgent } from '../research/secEdgarClient.js'
import { readLongTermMonitoringApproval, createLongTermOrganizationOwnerAuthorityResolver } from '../research/longTermMonitoringActivation.js'
import { normalizeLongTermMonitoringProviderAllowance } from '../research/longTermMonitoringProviderBudget.js'

export const discoveryConfigured = env => typeof env?.ATLAS_DISCOVERY_APPROVAL === 'string' && env.ATLAS_DISCOVERY_APPROVAL.length > 0

export function readDiscoveryApproval(env = process.env, now = Date.now()) {
  if (!discoveryConfigured(env) || env.ATLAS_DISCOVERY_APPROVAL.length > 2048 || env.LIVE_BROKER_EXECUTION !== 'NEVER'
    || (env.TRADING_MODE ?? 'paper') !== 'paper' || !isSecIdentifyingUserAgent(env.SEC_USER_AGENT)) return null
  let value
  try { value = JSON.parse(env.ATLAS_DISCOVERY_APPROVAL) } catch { return null }
  if (value?.enabled !== true || typeof value.reference !== 'string' || !/^[\w.:-]{1,128}$/.test(value.reference)
    || typeof value.expiresAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value.expiresAt)
    || !(Date.parse(value.expiresAt) > now)) return null
  const allowance = normalizeLongTermMonitoringProviderAllowance(value.providerAllowance)
  if (!allowance || allowance.secPerMinute < 2 || allowance.secPerDay < 2) return null
  if (env.ATLAS_LONG_TERM_MONITOR_APPROVAL) {
    const monitor = readLongTermMonitoringApproval(env, now)
    if (!monitor || Object.keys(allowance).some(key => allowance[key] !== monitor.providerAllowance[key])) return null
  } else if (allowance.quotesPerMinute !== 0 || allowance.quotesPerDay !== 0) return null
  return { reference: value.reference, expiresAt: value.expiresAt, providerAllowance: allowance }
}

export function createDiscoveryAuthorityResolver({ repository, env = process.env, clock }) {
  return async scope => {
    const approval = readDiscoveryApproval(env, Date.parse(clock()))
    if (!approval) return null
    return createLongTermOrganizationOwnerAuthorityResolver({ repository, approval, clock })(scope)
  }
}
