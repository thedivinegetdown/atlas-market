const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const SCOPE_ID = /^[\w.:-]{1,128}$/
const UTC_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/
const MAX_CONFIG_CHARACTERS = 2_048

function localOrigin(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (LOCAL_HOSTS.has(url.hostname) && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.origin
  } catch { /* Invalid local origin. */ }
  return null
}

export function readLocalInvestmentResearchPilot(env, requestUrl) {
  const raw = env?.ATLAS_LOCAL_INVESTMENT_RESEARCH_PILOT
  if (typeof raw !== 'string' || raw.length > MAX_CONFIG_CHARACTERS || (env.NETLIFY === 'true' && env.NETLIFY_DEV !== 'true')) return null
  const origin = localOrigin(env.URL)
  if (!origin || localOrigin(requestUrl) !== origin) return null

  let settings
  try { settings = JSON.parse(raw) } catch { return null }
  if (!settings || settings.enabled !== true || settings.cpuOnlyLocalRuntimeApproved !== true) return null
  const { reference, organizationId, ownerUserId, expiresAt, timeoutMs, maxOutputTokens, dailyRequests, monthlyRequests,
    model, digest, port, dossierTimeoutMs, cpuThreads } = settings
  if (![reference, organizationId, ownerUserId].every((id) => typeof id === 'string' && SCOPE_ID.test(id))
    || typeof expiresAt !== 'string' || !UTC_TIMESTAMP.test(expiresAt)
    || !Number.isSafeInteger(port) || port < 1024 || port > 65535 || port === 11434
    || ![dailyRequests, monthlyRequests].every(value=>Number.isSafeInteger(value) && value >= 1 && value <= 12)) return null
  if (dossierTimeoutMs !== undefined && (!Number.isSafeInteger(dossierTimeoutMs) || dossierTimeoutMs < 1 || dossierTimeoutMs > 60_000)) return null
  if (cpuThreads !== undefined && (dossierTimeoutMs === undefined || !Number.isSafeInteger(cpuThreads) || cpuThreads < 2 || cpuThreads > 8)) return null
  const expiration = Date.parse(expiresAt)
  const normalizedExpiration = expiresAt.includes('.') ? expiresAt : `${expiresAt.slice(0, -1)}.000Z`
  if (!Number.isFinite(expiration) || new Date(expiration).toISOString() !== normalizedExpiration) return null
  // One pilot cannot consume a new monthly allowance by crossing a UTC month.
  const now = new Date()
  if (expiration > now.getTime() && normalizedExpiration.slice(0,7) !== now.toISOString().slice(0,7)) return null

  // The existing model adapter and scoped runtime validate the digest, port, expiration and usage caps.
  return { approval: { enabled: true, reference, organizationId, ownerUserId, provider: 'ollama-local', model,
    expiresAt, timeoutMs, maxOutputTokens, dailyRequests, monthlyRequests, dossierTimeoutMs },
  ollama: { cpuOnlyLocalRuntimeApproved: true, model, digest, port, retainDedicatedModel: dossierTimeoutMs !== undefined, ...(cpuThreads === undefined ? {} : { cpuThreads }) } }
}
