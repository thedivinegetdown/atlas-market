import { createHash } from 'node:crypto'

const REQUEST_CATEGORY = 'investment_research'
const USAGE_KIND = 'long-term-investment-ai-usage-v1'

function boundedInteger(value, max) {
  return Number.isSafeInteger(value) && value > 0 && value <= max
}

export function createInvestmentResearchUsageReservation({ database, clock = () => new Date().toISOString() } = {}) {
  return async ({ approvalReference, organizationId, userId, dailyRequests, monthlyRequests }) => {
    if (!database?.connected || !approvalReference || !organizationId || !userId
      || !boundedInteger(dailyRequests, 100) || !boundedInteger(monthlyRequests, 1_000)) return { reserved: false }
    const now = clock()
    const day = new Date(now).toISOString().slice(0, 10)
    const id = 'investment-ai-usage-' + createHash('sha256')
      .update(JSON.stringify([organizationId, userId, approvalReference, day.slice(0, 7)])).digest('hex')
    const payload = { kind: USAGE_KIND, day, daily: 1, monthly: 1 }
    const result = await database.query(
      `INSERT INTO atlas_operator_actions
        (id, status, severity, payload, organization_id, user_id, created_at, updated_at)
        VALUES ($1, 'active', 'information', $2, $3, $4, $5, $5)
        ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at,
          payload = atlas_operator_actions.payload || jsonb_build_object('day', $6::text,
            'daily', CASE WHEN atlas_operator_actions.payload->>'day' = $6::text
              THEN (atlas_operator_actions.payload->>'daily')::int + 1 ELSE 1 END,
            'monthly', (atlas_operator_actions.payload->>'monthly')::int + 1)
        WHERE atlas_operator_actions.payload->>'kind' = $7
          AND atlas_operator_actions.organization_id = EXCLUDED.organization_id AND atlas_operator_actions.user_id = EXCLUDED.user_id
          AND (atlas_operator_actions.payload->>'monthly')::int < $8
          AND (atlas_operator_actions.payload->>'day' < $6::text
            OR (atlas_operator_actions.payload->>'day' = $6::text AND (atlas_operator_actions.payload->>'daily')::int < $9))
        RETURNING id`,
      [id, payload, organizationId, userId, now, day, USAGE_KIND, monthlyRequests, dailyRequests],
    )
    return { reserved: Boolean(result.rows?.[0]) }
  }
}

export function createInvestmentResearchRuntime({ approval, provider, reserveUsage, clock = () => Date.now() } = {}) {
  if (approval?.enabled !== true || !approval.reference || !approval.organizationId || !approval.ownerUserId
    || !approval.model || !approval.provider || approval.provider !== provider?.provider || approval.model !== provider?.model
    || ['mock', 'disabled'].includes(provider.provider) || provider.enforcesStructuredOutputTokenCap !== true
    || typeof provider.generateStructured !== 'function' || typeof reserveUsage !== 'function'
    || !boundedInteger(approval.timeoutMs, 10_000) || !boundedInteger(approval.maxOutputTokens, 600)
    || (approval.dossierTimeoutMs !== undefined && (provider.provider !== 'ollama-local' || !boundedInteger(approval.dossierTimeoutMs, 60_000)))
    || !boundedInteger(approval.dailyRequests, 100) || !boundedInteger(approval.monthlyRequests, 1_000)
    || !Number.isFinite(Date.parse(approval.expiresAt))) return null

  const policy = Object.freeze({ ...approval })
  const expiry = Date.parse(policy.expiresAt)
  return Object.freeze({ enabled: true, get timeoutMs() { return Math.max(1, Math.min(policy.timeoutMs, expiry - clock())) },
    get dossierTimeoutMs() { return policy.dossierTimeoutMs === undefined ? undefined : Math.max(1, Math.min(policy.dossierTimeoutMs, expiry - clock())) }, provider: Object.freeze({
    provider: provider.provider, model: provider.model,
    async generateStructured(request) {
      // A reservation can precede financial evidence acquisition. Do not start
      // or accept model output after the actual approved window closes.
      if (!(clock()<expiry)) throw new Error('APPROVAL_EXPIRED')
      const response = await provider.generateStructured({ ...request, maxOutputTokens: policy.maxOutputTokens })
      if (!(clock()<expiry)) throw new Error('APPROVAL_EXPIRED')
      return response
    },
  }), async authorizeRequest({ tenantContext, requestCategory, maxInputCharacters }) {
    if (requestCategory !== REQUEST_CATEGORY || tenantContext?.organizationId !== policy.organizationId
      || tenantContext?.userId !== policy.ownerUserId || !(clock() < expiry)) return { allowed: false }
    const reservation = await reserveUsage({ approvalReference: policy.reference, organizationId: policy.organizationId,
      userId: policy.ownerUserId, provider: policy.provider, model: policy.model, dailyRequests: policy.dailyRequests,
      monthlyRequests: policy.monthlyRequests, maxOutputTokens: policy.maxOutputTokens, maxInputCharacters })
    return { allowed: reservation?.reserved === true }
  } })
}
