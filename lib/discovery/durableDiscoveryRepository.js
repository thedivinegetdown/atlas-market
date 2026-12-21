import { createHash, randomUUID } from 'node:crypto'
import { newDiscoveryCycle } from './investmentDiscoveryCycle.js'

export const DISCOVERY_MIGRATION = '202612200001_owner_discovery_lifecycle'
export const RECURRING_DISCOVERY_MIGRATION = '202612210002_restricted_recurring_discovery_access'
const GATE = 'discovery-worker-gate-v1'
const LEASE_MS = 90_000
const endOfLease = now => new Date(Date.parse(now) + LEASE_MS).toISOString()
const scoped = scope => Boolean(scope?.organizationId && scope.userId && scope.teamWorkspaceId == null)
const scopeId = scope => 'discovery-' + createHash('sha256').update(JSON.stringify([scope.organizationId, scope.userId])).digest('hex').slice(0, 32)
const cacheId = (batch, snapshot) => `discovery-page-v1:${batch.universe}:${batch.targets[0].symbol}:${snapshot}`
const date = value => value == null ? null : new Date(value).toISOString()

function publicRun(row) {
  if (!row) return null
  return { runId: row.run_id, status: row.status, cycle: row.payload.cycle, schedule: row.payload.schedule,
    maxSecRequests: row.payload.maxSecRequests, authorizationExpiresAt: date(row.authorization_expires_at), dueAt: date(row.due_at), updatedAt: date(row.updated_at) }
}

export function createDurableDiscoveryRepository({ database } = {}) {
  const query = (sql, params = []) => database.query(sql, params)
  async function getRow(scope) {
    if (!database?.connected || !scoped(scope)) return null
    const result = await query(`SELECT * FROM atlas_investment_discovery_runs WHERE id=$1 AND organization_id=$2 AND user_id=$3`, [scopeId(scope), scope.organizationId, scope.userId])
    return result.rows[0] ?? null
  }
  return {
    async ready() {
      if (!database?.connected) return false
      const result = await query(`SELECT to_regclass('atlas_investment_discovery_runs') IS NOT NULL AND
        to_regclass('atlas_investment_discovery_provider_state') IS NOT NULL AND to_regclass('atlas_operator_actions') IS NOT NULL
        AND to_regclass('atlas_schema_migrations') IS NOT NULL AS ready`)
      if (!result.rows[0]?.ready) return false
      return Boolean((await query('SELECT id FROM atlas_schema_migrations WHERE id=$1', [DISCOVERY_MIGRATION])).rows[0])
    },
    async readyRecurring() {
      if (!await this.ready()) return false
      const result = await query(`SELECT id FROM atlas_schema_migrations WHERE id=$1
        AND to_regclass('atlas_discovery_private.recurring_authorization') IS NOT NULL
        AND to_regclass('atlas_discovery_private.recurring_execution') IS NOT NULL
        AND to_regprocedure('atlas_discovery_private.recurring_call(text,text,jsonb)') IS NOT NULL`, [RECURRING_DISCOVERY_MIGRATION])
      return Boolean(result.rows[0])
    },
    async get(scope) { return publicRun(await getRow(scope)) },
    async weeklyAuthorization(scope, runId, now) {
      if (!scoped(scope) || !runId) return false
      const result = await query(`SELECT 1 FROM atlas_discovery_private.recurring_authorization
        WHERE singleton AND job_id=$1 AND organization_id=$2 AND user_id=$3 AND run_id=$4
          AND withdrawn_at IS NULL AND expires_at>$5`, [scopeId(scope), scope.organizationId, scope.userId, runId, now])
      return Boolean(result.rows[0])
    },
    async start({ scope, expectedRunId, runId, approval, now, maxSecRequests, frequencyHours, ownerConfirmed }) {
      if (!scoped(scope) || ownerConfirmed !== true) return null
      const previous = await getRow(scope)
      if (previous?.run_id === runId) return publicRun(previous)
      if ((previous?.run_id ?? null) !== expectedRunId || (previous && !['completed', 'failed', 'cancelled', 'disabled'].includes(previous.status))) return null
      const payload = { ownerConfirmed: true, cycle: newDiscoveryCycle(previous?.payload?.cycle?.results ?? {}, Date.parse(now)),
        maxSecRequests, schedule: { enabled: frequencyHours != null, frequencyHours: frequencyHours ?? null } }
      const result = await query(`INSERT INTO atlas_investment_discovery_runs
        (id,organization_id,user_id,run_id,status,payload,approval_ref,authorization_expires_at,due_at,updated_at)
        VALUES ($1,$2,$3,$4,'queued',$5,$6,$7,$8,$8)
        ON CONFLICT (id) DO UPDATE SET run_id=EXCLUDED.run_id,status='queued',payload=EXCLUDED.payload,
          approval_ref=EXCLUDED.approval_ref,authorization_expires_at=EXCLUDED.authorization_expires_at,due_at=EXCLUDED.due_at,
          lease_until=NULL,claim_token=NULL,updated_at=EXCLUDED.updated_at
        WHERE atlas_investment_discovery_runs.organization_id=EXCLUDED.organization_id
          AND atlas_investment_discovery_runs.user_id=EXCLUDED.user_id AND atlas_investment_discovery_runs.run_id=$9
          AND atlas_investment_discovery_runs.status IN ('completed','failed','cancelled','disabled') RETURNING *`,
      [scopeId(scope), scope.organizationId, scope.userId, runId, payload, approval.reference, approval.expiresAt, now, expectedRunId])
      return publicRun(result.rows[0])
    },
    async control({ scope, runId, operation, now, approval, weeklyRecurring = false }) {
      if (!scoped(scope)) return null
      if (weeklyRecurring && ['cancel', 'disable'].includes(operation)) {
        return database.transaction(async client => {
          // Match the RPC lock ordering: grant first, then the scoped job.
          const params = [scopeId(scope), scope.organizationId, scope.userId, runId]
          await client.query(`SELECT singleton FROM atlas_discovery_private.recurring_authorization
            WHERE singleton AND job_id=$1 AND organization_id=$2 AND user_id=$3 AND run_id=$4 FOR UPDATE`, params)
          const scopedJobs = createDurableDiscoveryRepository({ database: { connected: true, query: (sql, values) => client.query(sql, values) } })
          const run = await scopedJobs.control({ scope, runId, operation, now, approval })
          if (run) await client.query(`UPDATE atlas_discovery_private.recurring_authorization SET withdrawn_at=statement_timestamp()
            WHERE singleton AND job_id=$1 AND organization_id=$2 AND user_id=$3 AND run_id=$4 AND withdrawn_at IS NULL`, params)
          return run
        })
      }
      const next = { pause: 'paused', resume: 'queued', cancel: 'cancelled', disable: 'disabled' }[operation]
      if (!next) return null
      const result = await query(`UPDATE atlas_investment_discovery_runs SET status=CASE WHEN $5='queued' AND payload->>'pausedFrom'='completed' THEN 'completed' ELSE $5 END,
        payload=CASE WHEN $5 IN ('cancelled','disabled') THEN jsonb_set(payload,'{schedule,enabled}','false'::jsonb)
          WHEN $5='paused' THEN jsonb_set(payload,'{pausedFrom}',to_jsonb(status))
          WHEN $5='queued' THEN payload - 'pausedFrom' ELSE payload END,
        claim_token=NULL,lease_until=NULL,updated_at=$6
        WHERE id=$1 AND organization_id=$2 AND user_id=$3 AND run_id=$4 AND (
          ($5='paused' AND (status IN ('queued','running') OR (status='completed' AND payload #>> '{schedule,enabled}'='true'))) OR
          ($5='queued' AND status='paused' AND approval_ref=$7 AND authorization_expires_at>$6::timestamptz) OR
          ($5 IN ('cancelled','disabled') AND status NOT IN ('cancelled','disabled'))) RETURNING *`,
      [scopeId(scope), scope.organizationId, scope.userId, runId, next, now, approval?.reference ?? null])
      return publicRun(result.rows[0])
    },
    async acquireGate(now) {
      const token = randomUUID()
      const result = await query(`INSERT INTO atlas_investment_discovery_provider_state (id,payload,expires_at,claim_token,updated_at)
        VALUES ($1,'{}',$2,$3,$4) ON CONFLICT (id) DO UPDATE SET expires_at=EXCLUDED.expires_at,claim_token=EXCLUDED.claim_token,updated_at=EXCLUDED.updated_at
        WHERE atlas_investment_discovery_provider_state.expires_at <= $4::timestamptz RETURNING id`, [GATE, endOfLease(now), token, now])
      return result.rows[0] ? token : null
    },
    async gateCurrent(token, now) {
      return Boolean((await query(`SELECT id FROM atlas_investment_discovery_provider_state WHERE id=$1 AND claim_token=$2 AND expires_at>$3`, [GATE, token, now])).rows[0])
    },
    async releaseGate(token, now, cooldownUntil = now) {
      await query(`UPDATE atlas_investment_discovery_provider_state SET expires_at=$3,claim_token=NULL,updated_at=$4 WHERE id=$1 AND claim_token=$2`, [GATE, token, cooldownUntil, now])
    },
    async claim(now) {
      const token = randomUUID()
      const result = await query(`WITH due AS (
        SELECT id,status AS previous_status FROM atlas_investment_discovery_runs WHERE due_at<=$1 AND
          (status='queued' OR (status='running' AND lease_until<=$1::timestamptz) OR (status='completed' AND payload #>> '{schedule,enabled}'='true'))
        ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
        UPDATE atlas_investment_discovery_runs AS job SET status='running',claim_token=$2,lease_until=$3,updated_at=$1
        FROM due WHERE job.id=due.id RETURNING job.*,due.previous_status`, [now, token, endOfLease(now)])
      const row = result.rows[0]
      return row ? { ...row, token, scope: { organizationId: row.organization_id, userId: row.user_id, teamWorkspaceId: null } } : null
    },
    async isCurrent(claim, now) {
      return Boolean((await query(`SELECT id FROM atlas_investment_discovery_runs WHERE id=$1 AND run_id=$2 AND claim_token=$3 AND status='running'
        AND lease_until>$4 AND authorization_expires_at>$4`, [claim.id, claim.run_id, claim.token, now])).rows[0])
    },
    async checkpoint(claim, payload, now, nextRunId = claim.run_id) {
      const result = await query(`UPDATE atlas_investment_discovery_runs SET payload=$4,run_id=$6,updated_at=$5
        WHERE id=$1 AND run_id=$2 AND claim_token=$3 AND status='running' AND lease_until>$5 AND authorization_expires_at>$5 RETURNING id`,
      [claim.id, claim.run_id, claim.token, payload, now, nextRunId])
      if (result.rows[0]) { claim.run_id = nextRunId; claim.payload = payload; return true }
      return false
    },
    async finish(claim, { status, payload, dueAt, now, requireAuthorization = true }) {
      const result = await query(`UPDATE atlas_investment_discovery_runs SET status=$4,payload=$5,due_at=$6,updated_at=$7,claim_token=NULL,lease_until=NULL
        WHERE id=$1 AND run_id=$2 AND claim_token=$3 AND status='running' AND lease_until>$7
          AND ($8::boolean=FALSE OR authorization_expires_at>$7) RETURNING id`, [claim.id, claim.run_id, claim.token, status, payload, dueAt, now, requireAuthorization])
      return Boolean(result.rows[0])
    },
    async readCache(batch, snapshot, now) {
      const result = await query(`SELECT payload FROM atlas_investment_discovery_provider_state WHERE id=$1 AND claim_token IS NULL AND expires_at>$2`, [cacheId(batch, snapshot), now])
      return result.rows[0]?.payload ?? null
    },
    async saveCache(batch, snapshot, page, expiresAt, gateToken, now) {
      const result = await query(`INSERT INTO atlas_investment_discovery_provider_state (id,payload,expires_at,updated_at)
        SELECT $1,$2,$3,$4 FROM atlas_investment_discovery_provider_state WHERE id=$5 AND claim_token=$6 AND expires_at>$4
        ON CONFLICT (id) DO UPDATE SET payload=EXCLUDED.payload,expires_at=EXCLUDED.expires_at,updated_at=EXCLUDED.updated_at
        RETURNING id`, [cacheId(batch, snapshot), page, expiresAt, now, GATE, gateToken])
      return Boolean(result.rows[0])
    },
  }
}
