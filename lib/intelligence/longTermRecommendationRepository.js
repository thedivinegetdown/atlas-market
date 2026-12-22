import { createHash } from 'node:crypto'
import { createDatabaseAdapter } from '../db/postgresRepository.js'
import { hasAlignedResearchReference, isCurrentResearchMark } from './longTermRecommendationBenchmark.js'
import { getLongTermQuoteDeadline } from './longTermQuoteDeadline.js'
import { LONG_TERM_QUOTE_AGE_MS } from './longTermPortfolioPricing.js'
import { LONG_TERM_RECOMMENDATION_EVIDENCE_VERSION, LONG_TERM_REVIEWABLE_ACTIONS } from './longTermRecommendationEvidence.js'

import { isResearchObservationEvidence, isResearchObservationScope, RESEARCH_RECORD_KIND, RESEARCH_SAMPLE_KIND, RESEARCH_EVIDENCE_ONLY } from './researchObservationContract.js'

const KIND = 'long-term-recommendation-record-v1'
const OBSERVATION_KIND = 'long-term-recommendation-observation-v1'
const COVERAGE_DAYS = 90
const recordKind = tenant => isResearchObservationScope(tenant) ? RESEARCH_RECORD_KIND : KIND
const sampleKind = tenant => isResearchObservationScope(tenant) ? RESEARCH_SAMPLE_KIND : OBSERVATION_KIND

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function normalizedScope(scope = {}) {
  const tenant = { organizationId: String(scope.organizationId ?? '').trim(), teamWorkspaceId: scope.teamWorkspaceId ? String(scope.teamWorkspaceId).trim() : null,
    userId: String(scope.userId ?? '').trim(), accountId: String(scope.accountId ?? '').trim(), decisionDomain: String(scope.decisionDomain ?? '').trim() }
  if (!tenant.organizationId || !tenant.userId || (!isResearchObservationScope(tenant) && (tenant.accountId !== 'fidelity-roth-ira' || tenant.decisionDomain !== 'LONG_TERM_INVESTMENT'))) {
    throw new Error('Complete long-term recommendation tenant and account scope is required.')
  }
  return tenant
}

export function createLongTermRecommendationRepository({ database } = {}) {
  const adapter = database ?? createDatabaseAdapter()
  return {
    researchObservationAvailable: adapter.connected === true,
    async saveReviewed({ evidence, scope, reviewedByUserId, reviewedAt, reviewConfirmed, expectedReviewFingerprint } = {}) {
      const tenant = normalizedScope(scope)
      if (!adapter.connected) return { ok: false, code: 'long_term_recommendation_persistence_unavailable' }
      if (reviewConfirmed !== true || reviewedByUserId !== tenant.userId) return { ok: false, code: 'human_save_review_required' }
      if (isResearchObservationScope(tenant) || evidence?.version !== LONG_TERM_RECOMMENDATION_EVIDENCE_VERSION || evidence?.eligibility !== 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW'
        || evidence?.accountId !== tenant.accountId || evidence?.decisionDomain !== tenant.decisionDomain
        || evidence?.reviewFingerprint !== expectedReviewFingerprint || !reviewedAt || Number.isNaN(Date.parse(reviewedAt))) {
        return { ok: false, code: 'long_term_recommendation_record_invalid' }
      }
      const stale = { ok:false, code:'long_term_recommendation_review_stale' }
      const quote = evidence.sources?.price
      const reviewedTime = Date.parse(reviewedAt)
      const quoteTime = Date.parse(quote?.asOf)
      const evidenceDeadline = getLongTermQuoteDeadline(evidence.sources)
      if (evidenceDeadline == null || !Number.isFinite(quoteTime) || quoteTime>reviewedTime || quote?.dataStatus!=='LIVE') return stale
      let deadline = Math.min(evidenceDeadline,quoteTime+LONG_TERM_QUOTE_AGE_MS)
      if (evidence.benchmark?.status==='CAPTURED_AT_SAVE_REVIEW') {
        const benchmark=evidence.benchmark.mark
        if (!isCurrentResearchMark('VTI',benchmark,reviewedAt) || Math.abs(Date.parse(benchmark.asOf)-quoteTime)>LONG_TERM_QUOTE_AGE_MS) return stale
        deadline=Math.min(deadline,Date.parse(benchmark.asOf)+LONG_TERM_QUOTE_AGE_MS)
      }
      if (!(reviewedTime<=deadline) || !(Date.parse(evidence.observedAt)<=reviewedTime)) return stale
      if (typeof adapter.transaction!=='function') return {ok:false,code:'long_term_recommendation_persistence_unavailable'}
      const id = `long-term-recommendation-${fingerprint({ tenant, reviewFingerprint: evidence.reviewFingerprint }).slice(0, 32)}`
      const payload = Object.freeze({ kind: KIND, id, accountId: tenant.accountId, decisionDomain: tenant.decisionDomain,
        symbol: evidence.symbol, reviewedByUserId, reviewedAt, evidence })
      try {
        return await adapter.transaction(async client=>{
          const inserted = await client.query(
            `INSERT INTO atlas_operator_actions
              (id, status, severity, payload, organization_id, team_workspace_id, user_id, created_at, updated_at)
             SELECT $1, 'saved', 'information', $2::jsonb, $3, $4, $5, $6::timestamptz, $6::timestamptz
             WHERE clock_timestamp() >= $6::timestamptz AND clock_timestamp() <= $7::timestamptz
             ON CONFLICT (id) DO NOTHING RETURNING id, payload, created_at, clock_timestamp() AS persisted_at`,
            [id, payload, tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, reviewedAt,new Date(deadline).toISOString()],
          )
          if (inserted.rows?.[0]) {
            const {persisted_at,...record}=inserted.rows[0]
            // A blocked uniqueness claim or table lock can span the expiry.
            // Roll back any newly inserted record if the evidence expired during insertion.
            const persistedTime=new Date(persisted_at).getTime()
            if (!(persistedTime>=reviewedTime && persistedTime<=deadline)) throw Object.assign(new Error('review evidence expired at persistence'),{code:stale.code})
            return { ok:true,idempotent:false,record }
          }
          const existing = await client.query(
            `SELECT id, payload, created_at FROM atlas_operator_actions
             WHERE id = $1 AND organization_id = $2 AND COALESCE(team_workspace_id, '') = COALESCE($3, '') AND user_id = $4`,
            [id, tenant.organizationId, tenant.teamWorkspaceId, tenant.userId],
          )
          return existing.rows?.[0] ? { ok:true,idempotent:true,record:existing.rows[0] } : stale
        })
      } catch(error) {
        if (error?.code===stale.code) return stale
        throw error
      }
    },

    async saveResearchBaseline({ evidence, scope, reviewedByUserId, reviewedAt, reviewConfirmed } = {}) {
      const tenant = normalizedScope(scope)
      if (!adapter.connected || !isResearchObservationScope(tenant) || !isResearchObservationEvidence(evidence)
        || reviewedByUserId !== tenant.userId || reviewConfirmed !== true || !evidence.symbol
        || evidence.research?.symbol !== evidence.symbol || evidence.research?.stage !== 'RESEARCH_QUALIFIED'
        || evidence.observedAt !== reviewedAt || !Number.isFinite(Date.parse(reviewedAt))
        || !(Date.parse(evidence.research?.expiresAt) > Date.parse(reviewedAt))) return null
      const comparative = evidence.requireAlignedBenchmark === true
      if (comparative && !hasAlignedResearchReference(evidence, reviewedAt)) return { code: 'research_comparative_quotes_required' }
      // One immutable research baseline per issuer and tenant. A repeated start
      // cannot choose a more favorable historical reference price.
      const id = 'long-term-research-' + fingerprint({ tenant, symbol: evidence.symbol }).slice(0, 32)
      const payload = { kind: RESEARCH_RECORD_KIND, id, accountId: tenant.accountId, decisionDomain: tenant.decisionDomain,
        symbol: evidence.symbol, reviewedByUserId, reviewedAt, evidence }
      const parameters = [id, payload, tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, reviewedAt]
      if (comparative) parameters.push(new Date(Math.min(Date.parse(evidence.sources.price.asOf),
        Date.parse(evidence.benchmark.mark.asOf)) + LONG_TERM_QUOTE_AGE_MS).toISOString(), evidence.research.expiresAt)
      // Check the database clock inside the atomic insert, after acquisition and application validation.
      const inserted = await adapter.query(
        'INSERT INTO atlas_operator_actions (id, status, severity, payload, organization_id, team_workspace_id, user_id, created_at, updated_at) '
        + (comparative ? "SELECT $1, 'saved', 'information', $2::jsonb, $3, $4, $5, $6::timestamptz, $6::timestamptz WHERE clock_timestamp() >= $6::timestamptz AND clock_timestamp() <= $7::timestamptz AND clock_timestamp() < $8::timestamptz "
          : "VALUES ($1, 'saved', 'information', $2, $3, $4, $5, $6, $6) ")
        + 'ON CONFLICT (id) DO NOTHING RETURNING id, payload, created_at', parameters,
      )
      if (inserted.rows?.[0]) return { idempotent: false, record: inserted.rows[0] }
      const saved = await this.findReviewed({ recordId: id, symbol: evidence.symbol, scope: tenant })
      if (comparative && saved && !hasAlignedResearchReference(saved.payload?.evidence)) return { code: 'research_comparative_baseline_conflict' }
      if (comparative && !saved) return { code: 'research_comparative_quotes_required' }
      return saved ? { idempotent: true, record: saved } : null
    },

    async listResearchBaselines({ scope } = {}) {
      const tenant = normalizedScope(scope)
      if (!adapter.connected || !isResearchObservationScope(tenant)) return []
      const { rows } = await adapter.query(
        'SELECT id, payload, created_at FROM atlas_operator_actions '
        + "WHERE organization_id = $1 AND COALESCE(team_workspace_id, '') = COALESCE($2, '') AND user_id = $3 "
        + "AND payload->>'kind' = $4 AND payload->>'accountId' = $5 AND payload->>'decisionDomain' = $6 ORDER BY created_at DESC, id DESC LIMIT 200",
        [tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, RESEARCH_RECORD_KIND, tenant.accountId, tenant.decisionDomain],
      )
      return rows ?? []
    },

    async listHistory({ symbol, scope, limit = 25 } = {}) {
      const tenant = normalizedScope(scope)
      if (!adapter.connected) return []
      const boundedLimit = Math.max(1, Math.min(100, Number(limit) || 25))
      const result = await adapter.query(
        `SELECT id, payload, created_at FROM atlas_operator_actions
         WHERE organization_id = $1 AND COALESCE(team_workspace_id, '') = COALESCE($2, '') AND user_id = $3
           AND payload->>'kind' = $4 AND payload->>'accountId' = $5 AND payload->>'decisionDomain' = $6
           AND payload->>'symbol' = $7
         ORDER BY created_at DESC, id DESC LIMIT $8`,
        [tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, recordKind(tenant), tenant.accountId, tenant.decisionDomain,
          String(symbol ?? '').trim().toUpperCase(), boundedLimit],
      )
      return result.rows ?? []
    },

    async readReviewCoverage({ scope, asOf } = {}) {
      const tenant = normalizedScope(scope)
      const cutoff = Date.parse(asOf)
      if (!adapter.connected || isResearchObservationScope(tenant) || !Number.isFinite(cutoff)) return null
      const through = new Date(cutoff).toISOString()
      const from = new Date(cutoff - COVERAGE_DAYS * 86_400_000).toISOString()
      const { rows } = await adapter.query(
        `WITH scoped_records AS (
           SELECT id, payload, created_at FROM atlas_operator_actions
           WHERE organization_id = $1 AND COALESCE(team_workspace_id, '') = COALESCE($2, '') AND user_id = $3
             AND payload->>'accountId' = $4 AND payload->>'decisionDomain' = $5
             AND payload->>'kind' IN ($6, $7) AND created_at BETWEEN $8 AND $9
         ), reviewed AS (
           SELECT r.payload #>> '{evidence,decision,recommendation}' AS action,
             EXISTS (SELECT 1 FROM scoped_records o
               WHERE o.payload->>'kind' = $7 AND o.payload->>'recordId' = r.id
                 AND o.payload->>'symbol' = r.payload->>'symbol' AND o.created_at >= r.created_at
                 AND o.payload #>> '{observation,status}' IN ('COMPARISON_AVAILABLE', 'TARGET_ONLY')) AS observed
           FROM scoped_records r WHERE r.payload->>'kind' = $6
         )
         SELECT action, COUNT(*)::integer AS saved, COUNT(*) FILTER (WHERE observed)::integer AS observed
         FROM reviewed GROUP BY action`,
        [tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, tenant.accountId, tenant.decisionDomain, KIND, OBSERVATION_KIND, from, through],
      )
      const byAction = new Map(rows.map((row) => [row.action, row]))
      const counts = LONG_TERM_REVIEWABLE_ACTIONS.map((action) => ({
        action, saved: byAction.get(action)?.saved ?? 0, observed: byAction.get(action)?.observed ?? 0,
      }))
      const unclassified = rows.filter(({ action }) => !LONG_TERM_REVIEWABLE_ACTIONS.includes(action)).reduce((total, row) => total + row.saved, 0)
      return { from, through, windowDays: COVERAGE_DAYS, counts, unclassified }
    },

    async findReviewed({ recordId, symbol, scope } = {}) {
      const tenant = normalizedScope(scope)
      if (!adapter.connected) return null
      const { rows } = await adapter.query(
        'SELECT id, payload, created_at FROM atlas_operator_actions '
        + "WHERE id = $1 AND organization_id = $2 AND COALESCE(team_workspace_id, '') = COALESCE($3, '') AND user_id = $4 "
        + "AND payload->>'kind' = $5 AND payload->>'accountId' = $6 AND payload->>'decisionDomain' = $7 AND payload->>'symbol' = $8",
        [recordId, tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, recordKind(tenant), tenant.accountId, tenant.decisionDomain, symbol],
      )
      return rows?.[0] ?? null
    },

    async saveObservation({ recommendationRecord, observation, scope } = {}) {
      const tenant = normalizedScope(scope)
      const record = recommendationRecord?.payload
      const research = isResearchObservationScope(tenant)
      const sourceTime = Date.parse(research ? observation?.observedAt : observation?.marks?.target?.asOf)
      const permittedStatus = ['COMPARISON_AVAILABLE', 'TARGET_ONLY', ...(research ? [RESEARCH_EVIDENCE_ONLY] : [])]
      if (!adapter.connected || !recommendationRecord?.id || !Number.isFinite(sourceTime) || record?.kind !== recordKind(tenant)
        || record.accountId !== tenant.accountId || record.decisionDomain !== tenant.decisionDomain || record.symbol !== observation?.symbol
        || !permittedStatus.includes(observation?.status)
        || (research && (!isResearchObservationEvidence(record.evidence) || observation.researchOnly !== true
          || !(sourceTime - Date.parse(record.reviewedAt) >= 86_400_000)))) return null
      // Every append is bound to an existing scoped immutable baseline, even if
      // a caller accidentally supplies a record obtained from another tenant.
      const persisted = await this.findReviewed({ recordId: recommendationRecord.id, symbol: record.symbol, scope: tenant })
      if (!persisted || persisted.payload?.reviewedAt!==record.reviewedAt
        || persisted.payload?.evidence?.reviewFingerprint!==record.evidence?.reviewFingerprint
        || persisted.payload?.evidence?.observedAt!==record.evidence?.observedAt) return null
      const observationDate = new Date(sourceTime).toISOString().slice(0, 10)
      const recordId = recommendationRecord.id
      const id = (research ? 'long-term-research-forward-' : 'long-term-forward-') + fingerprint({ tenant, recordId, observationDate }).slice(0, 32)
      const payload = { kind: sampleKind(tenant), recordId, observationDate, accountId: tenant.accountId,
        decisionDomain: tenant.decisionDomain, symbol: observation.symbol, observation }
      const inserted = await adapter.query(
        'INSERT INTO atlas_operator_actions (id, status, severity, payload, organization_id, team_workspace_id, user_id, created_at, updated_at) '
        + "VALUES ($1, 'saved', 'information', $2, $3, $4, $5, $6, $6) ON CONFLICT (id) DO NOTHING RETURNING id, payload, created_at",
        [id, payload, tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, observation.observedAt],
      )
      if (inserted.rows?.[0]) return { idempotent: false, record: inserted.rows[0] }
      const saved = await adapter.query(
        'SELECT id, payload, created_at FROM atlas_operator_actions '
        + "WHERE id = $1 AND organization_id = $2 AND COALESCE(team_workspace_id, '') = COALESCE($3, '') AND user_id = $4 "
        + "AND payload->>'kind' = $5 AND payload->>'accountId' = $6 AND payload->>'decisionDomain' = $7 AND payload->>'recordId' = $8",
        [id, tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, sampleKind(tenant), tenant.accountId, tenant.decisionDomain, recordId],
      )
      return saved.rows?.[0] ? { idempotent: true, record: saved.rows[0] } : null
    },

    async listObservations({ recordId, symbol, scope } = {}) {
      const tenant = normalizedScope(scope)
      if (!adapter.connected) return []
      const { rows } = await adapter.query(
        'SELECT id, payload, created_at FROM atlas_operator_actions '
        + "WHERE organization_id = $1 AND COALESCE(team_workspace_id, '') = COALESCE($2, '') AND user_id = $3 "
        + "AND payload->>'kind' = $4 AND payload->>'accountId' = $5 AND payload->>'decisionDomain' = $6 "
        + "AND payload->>'symbol' = $7 AND payload->>'recordId' = $8 ORDER BY created_at DESC, id DESC LIMIT " + (isResearchObservationScope(tenant) ? '370' : '25'),
        [tenant.organizationId, tenant.teamWorkspaceId, tenant.userId, sampleKind(tenant), tenant.accountId, tenant.decisionDomain, symbol, recordId],
      )
      return rows ?? []
    },
  }
}
