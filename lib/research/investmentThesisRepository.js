import { createHash } from 'node:crypto'
import { createDatabaseAdapter } from '../db/postgresRepository.js'

const KIND = 'long-term-investment-thesis-version-v1'

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
  return value
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

function normalizedScope(scope = {}) {
  const result = {
    organizationId: String(scope.organizationId ?? '').trim(),
    teamWorkspaceId: scope.teamWorkspaceId ? String(scope.teamWorkspaceId).trim() : null,
    userId: String(scope.userId ?? '').trim(),
    accountId: String(scope.accountId ?? '').trim(),
    decisionDomain: String(scope.decisionDomain ?? '').trim(),
  }
  if (!result.organizationId || !result.userId || !result.accountId || result.decisionDomain !== 'LONG_TERM_INVESTMENT') {
    throw new Error('Complete long-term tenant, user and account scope is required.')
  }
  return result
}

export function createInvestmentThesisRepository({ database } = {}) {
  const adapter = database ?? createDatabaseAdapter()
  return {
    async saveReviewedVersion({ thesis, scope, reviewedByUserId, reviewedAt, reviewConfirmed } = {}) {
      const tenant = normalizedScope(scope)
      if (!adapter.connected) return { ok: false, code: 'investment_thesis_persistence_unavailable' }
      if (reviewConfirmed !== true || reviewedByUserId !== tenant.userId) return { ok: false, code: 'human_save_review_required' }
      if (thesis?.status !== 'DRAFT_EVIDENCE_ONLY' || thesis?.symbol == null || !reviewedAt || Number.isNaN(Date.parse(reviewedAt))) {
        return { ok: false, code: 'investment_thesis_version_invalid' }
      }
      const { createdAt: ignoredCreatedAt, ...stableThesis } = thesis
      void ignoredCreatedAt
      const contentFingerprint = fingerprint(stableThesis)
      const versionId = `investment-thesis-${fingerprint({ tenant, symbol: thesis.symbol, contentFingerprint }).slice(0, 32)}`
      const payload = Object.freeze({ kind: KIND, versionId, contentFingerprint, symbol: thesis.symbol, accountId: tenant.accountId,
        decisionDomain: tenant.decisionDomain, reviewedByUserId, reviewedAt, thesis })
      const result = await adapter.query(
        `INSERT INTO atlas_operator_actions
          (id, status, severity, payload, organization_id, team_workspace_id, user_id, created_at, updated_at)
         VALUES ($1, 'saved', 'information', $2, $3, $4, $5, $6, $6)
         ON CONFLICT (id) DO NOTHING
         RETURNING id, payload, created_at`,
        [versionId, payload, tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, reviewedAt],
      )
      if (result.rows?.[0]) return { ok: true, idempotent: false, version: result.rows[0] }
      const existing = await adapter.query(
        `SELECT id, payload, created_at FROM atlas_operator_actions
         WHERE id = $1 AND organization_id = $2 AND COALESCE(team_workspace_id, '') = COALESCE($3, '') AND user_id = $4`,
        [versionId, tenant.organizationId, tenant.teamWorkspaceId, tenant.userId],
      )
      return existing.rows?.[0]
        ? { ok: true, idempotent: true, version: existing.rows[0] }
        : { ok: false, code: 'investment_thesis_scope_conflict' }
    },

    async listVersionHistory({ symbol, scope, limit = 25 } = {}) {
      const tenant = normalizedScope(scope)
      if (!adapter.connected) return []
      const boundedLimit = Math.max(1, Math.min(100, Number(limit) || 25))
      const result = await adapter.query(
        `SELECT id, payload, created_at FROM atlas_operator_actions
         WHERE organization_id = $1 AND COALESCE(team_workspace_id, '') = COALESCE($2, '') AND user_id = $3
           AND payload->>'kind' = $4 AND payload->>'accountId' = $5 AND payload->>'decisionDomain' = $6
           AND payload->>'symbol' = $7
         ORDER BY created_at DESC, id DESC LIMIT $8`,
        [tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, KIND, tenant.accountId, tenant.decisionDomain,
          String(symbol ?? '').trim().toUpperCase(), boundedLimit],
      )
      return result.rows ?? []
    },
  }
}

