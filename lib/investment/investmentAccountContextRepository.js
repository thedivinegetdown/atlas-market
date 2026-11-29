import { createHash } from 'node:crypto'
import { createDatabaseAdapter } from '../db/postgresRepository.js'

const KIND = 'investment-account-context-v1'

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
  return value
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

function normalizedScope(scope = {}) {
  const result = { organizationId: String(scope.organizationId ?? '').trim(), teamWorkspaceId: scope.teamWorkspaceId ? String(scope.teamWorkspaceId).trim() : null,
    userId: String(scope.userId ?? '').trim(), accountId: String(scope.accountId ?? '').trim(), decisionDomain: String(scope.decisionDomain ?? '').trim() }
  if (!result.organizationId || !result.userId || !result.accountId || !['LONG_TERM_INVESTMENT', 'SWING_TRADE'].includes(result.decisionDomain)) {
    throw new Error('Complete investment tenant, user, account and domain scope is required.')
  }
  return result
}

export function createInvestmentAccountContextRepository({ database } = {}) {
  const adapter = database ?? createDatabaseAdapter()
  return {
    async saveSnapshot({ snapshot, scope, reviewedByUserId, reviewedAt, reviewConfirmed } = {}) {
      const tenant = normalizedScope(scope)
      if (!adapter.connected) return { ok: false, code: 'investment_account_persistence_unavailable' }
      if (reviewConfirmed !== true || reviewedByUserId !== tenant.userId) return { ok: false, code: 'human_save_review_required' }
      if (snapshot?.version !== 'owner-portfolio-input-v1' || snapshot.accountId !== tenant.accountId || snapshot.decisionDomain !== tenant.decisionDomain
        || snapshot.evidenceClassification !== 'OWNER_REPORTED_UNVERIFIED' || !reviewedAt || Number.isNaN(Date.parse(reviewedAt))) {
        return { ok: false, code: 'investment_account_snapshot_invalid' }
      }
      const contentFingerprint = fingerprint(snapshot)
      const id = `investment-account-context-${fingerprint({ tenant, contentFingerprint }).slice(0, 32)}`
      const payload = Object.freeze({ kind: KIND, id, contentFingerprint, accountId: tenant.accountId, decisionDomain: tenant.decisionDomain,
        reviewedByUserId, reviewedAt, snapshot })
      const inserted = await adapter.query(
        `INSERT INTO atlas_operator_actions
          (id, status, severity, payload, organization_id, team_workspace_id, user_id, created_at, updated_at)
         VALUES ($1, 'saved', 'information', $2, $3, $4, $5, $6, $6)
         ON CONFLICT (id) DO NOTHING RETURNING id, payload, created_at`,
        [id, payload, tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, reviewedAt],
      )
      if (inserted.rows?.[0]) return { ok: true, idempotent: false, record: inserted.rows[0] }
      const existing = await adapter.query(
        `SELECT id, payload, created_at FROM atlas_operator_actions
         WHERE id = $1 AND organization_id = $2 AND COALESCE(team_workspace_id, '') = COALESCE($3, '') AND user_id = $4`,
        [id, tenant.organizationId, tenant.teamWorkspaceId, tenant.userId],
      )
      return existing.rows?.[0] ? { ok: true, idempotent: true, record: existing.rows[0] }
        : { ok: false, code: 'investment_account_scope_conflict' }
    },

    async getLatest({ scope } = {}) {
      const tenant = normalizedScope(scope)
      if (!adapter.connected) return null
      const result = await adapter.query(
        `SELECT id, payload, created_at FROM atlas_operator_actions
         WHERE organization_id = $1 AND COALESCE(team_workspace_id, '') = COALESCE($2, '') AND user_id = $3
           AND payload->>'kind' = $4 AND payload->>'accountId' = $5 AND payload->>'decisionDomain' = $6
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, KIND, tenant.accountId, tenant.decisionDomain],
      )
      return result.rows?.[0] ?? null
    },
  }
}
