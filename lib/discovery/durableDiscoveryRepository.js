import { createHash, randomUUID } from 'node:crypto'
import { newDiscoveryCycle } from './investmentDiscoveryCycle.js'
import { DISCOVERY_CYCLE_SEC_BUDGET } from './researchUniverse.js'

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
    async readyNotifications() {
      if (!database?.connected) return false
      return Boolean((await query(`SELECT id FROM atlas_schema_migrations WHERE id='202612210003_discovery_change_notifications'
        AND to_regclass('atlas_discovery_private.discovery_notification_baseline') IS NOT NULL
        AND EXISTS(SELECT FROM pg_trigger WHERE tgrelid=to_regclass('atlas_investment_discovery_runs')
          AND tgname='atlas_discovery_completion_notifications' AND tgenabled='O')`)).rows[0])
    },
    async notificationStatus(scope) {
      if (!scoped(scope)) return null
      const { rows: [row] } = await query(`SELECT b.enabled AND a.withdrawn_at IS NULL AND a.expires_at>statement_timestamp()
        AND a.approval_ref=b.approval_ref AND a.approval_ref=j.approval_ref AND a.run_id=j.run_id
        AND a.expires_at=j.authorization_expires_at AND a.expires_at=b.authorization_expires_at AND j.payload#>>'{schedule,enabled}'='true' AS enabled,
        b.last_completed_at,b.last_delivered FROM atlas_discovery_private.discovery_notification_baseline b
        JOIN atlas_investment_discovery_runs j ON j.id=b.job_id AND j.organization_id=b.organization_id AND j.user_id=b.user_id
        LEFT JOIN atlas_discovery_private.recurring_authorization a ON a.job_id=j.id AND a.organization_id=j.organization_id AND a.user_id=j.user_id
        WHERE b.job_id=$1 AND b.organization_id=$2 AND b.user_id=$3`, [scopeId(scope), scope.organizationId, scope.userId])
      return { enabled: row?.enabled === true, lastCompletedAt: date(row?.last_completed_at), lastDelivered: row?.last_delivered ?? 0 }
    },
    async controlNotifications({ scope, runId, approval, operation, ownerConfirmed }) {
      if (!scoped(scope) || ownerConfirmed !== true || !['enable-notifications','disable-notifications'].includes(operation)) return null
      return database.transaction(async client => {
        const params = [scopeId(scope), scope.organizationId, scope.userId, runId]
        const { rows: [grant] } = await client.query(`SELECT *,expires_at>statement_timestamp() AND withdrawn_at IS NULL
          AND capacity_month=date_trunc('month',statement_timestamp() AT TIME ZONE 'America/New_York')::date AS active
          FROM atlas_discovery_private.recurring_authorization WHERE singleton AND job_id=$1 AND organization_id=$2 AND user_id=$3 AND run_id=$4 FOR UPDATE`, params)
        const { rows: [job] } = await client.query(`SELECT j.* FROM atlas_investment_discovery_runs j
          JOIN atlas_organization_memberships m ON m.organization_id=j.organization_id AND m.user_id=j.user_id
          JOIN atlas_organizations o ON o.id=j.organization_id AND o.status='active'
          JOIN atlas_users u ON u.id=j.user_id AND u.provider='netlify-identity' AND u.id='netlify-identity:'||u.provider_subject
          WHERE j.id=$1 AND j.organization_id=$2 AND j.user_id=$3 AND j.run_id=$4 AND m.role='owner' AND m.status='active' AND m.revoked_at IS NULL
          FOR UPDATE OF j FOR SHARE OF m,o,u`, params)
        if (!job) return null
        if (operation === 'disable-notifications') {
          await client.query(`UPDATE atlas_discovery_private.discovery_notification_baseline SET enabled=false,disabled_at=statement_timestamp() WHERE job_id=$1 AND organization_id=$2 AND user_id=$3 AND enabled`, params.slice(0,3))
          return { enabled: false }
        }
        if (!grant?.active || grant.approval_ref !== approval?.reference || date(grant.expires_at) !== approval?.expiresAt
          || job.approval_ref !== grant.approval_ref || date(job.authorization_expires_at)!==date(grant.expires_at) || job.payload?.schedule?.enabled !== true || !['completed','queued','paused'].includes(job.status)) return null
        const { rows: [existing] } = await client.query(`SELECT enabled,approval_ref,authorization_expires_at FROM atlas_discovery_private.discovery_notification_baseline
          WHERE job_id=$1 AND organization_id=$2 AND user_id=$3 FOR UPDATE`, params.slice(0,3))
        if (existing?.enabled && existing.approval_ref===grant.approval_ref && date(existing.authorization_expires_at)===date(grant.expires_at)) return { enabled: true }
        // Pause/resume and other authorized controls can change the job timestamp.
        // The actual completed evidence timestamp is recorded inside the cycle.
        const completedAt = job.payload?.cycle?.updatedAt
        const seedAt = job.status==='completed' && Number.isSafeInteger(completedAt) && completedAt>0 && completedAt<=new Date(job.updated_at).getTime() ? new Date(completedAt).toISOString() : null
        // Explicit re-enrollment establishes a new baseline without replaying a disabled interval.
        const result = await client.query(`WITH seed AS (SELECT CASE WHEN $4::timestamptz IS NOT NULL AND $4::timestamptz<=statement_timestamp() THEN atlas_discovery_private.notification_candidates($5::jsonb,$6::jsonb) END AS snapshot)
          INSERT INTO atlas_discovery_private.discovery_notification_baseline(job_id,organization_id,user_id,enabled,approval_ref,authorization_expires_at,enabled_at,baseline_run_id,baseline_at,baseline)
          SELECT $1,$2,$3,true,$7,$9,statement_timestamp(),CASE WHEN snapshot IS NOT NULL THEN $8 END,CASE WHEN snapshot IS NOT NULL THEN $4::timestamptz END,snapshot
          FROM seed WHERE $9::timestamptz>statement_timestamp() AND (snapshot IS NULL OR octet_length(snapshot::text)<=2097152)
          ON CONFLICT(job_id) DO UPDATE SET enabled=true,approval_ref=EXCLUDED.approval_ref,authorization_expires_at=EXCLUDED.authorization_expires_at,enabled_at=EXCLUDED.enabled_at,disabled_at=NULL,baseline_run_id=EXCLUDED.baseline_run_id,
            baseline_at=EXCLUDED.baseline_at,baseline=EXCLUDED.baseline,last_completed_at=NULL,last_delivered=0
          WHERE discovery_notification_baseline.organization_id=EXCLUDED.organization_id AND discovery_notification_baseline.user_id=EXCLUDED.user_id RETURNING job_id`,
        [...params.slice(0,3),seedAt,JSON.stringify(job.payload.cycle),JSON.stringify(grant.manifest),grant.approval_ref,runId,grant.expires_at])
        return result.rows[0] ? { enabled: true } : null
      })
    },
    async weeklyAuthorization(scope, runId, now) {
      if (!scoped(scope) || !runId) return false
      const result = await query(`SELECT 1 FROM atlas_discovery_private.recurring_authorization
        WHERE singleton AND job_id=$1 AND organization_id=$2 AND user_id=$3 AND run_id=$4
          AND withdrawn_at IS NULL AND expires_at>$5`, [scopeId(scope), scope.organizationId, scope.userId, runId, now])
      return Boolean(result.rows[0])
    },
    async authorizeSecBudget({ scope, runId, approval, maxSecRequests, ownerConfirmed }) {
      const allowance = approval?.providerAllowance
      if (!database?.connected || !scoped(scope) || ownerConfirmed !== true || maxSecRequests !== DISCOVERY_CYCLE_SEC_BUDGET
        || allowance?.approved !== true || allowance.secPerMinute !== 2 || allowance.secPerDay !== maxSecRequests
        || allowance.quotesPerMinute !== 0 || allowance.quotesPerDay !== 0) return null
      return database.transaction(async client => {
        // Use the restricted RPC's lock order. Admission cannot race the Owner's
        // change, and other reservations serialize on the same global counter row.
        const { rows: [grant] } = await client.query(`SELECT g.expires_at, g.capacity_month, g.available_runner_minutes,
          g.available_neon_cu_hours, g.available_neon_transfer_mb, g.available_neon_storage_mb
          FROM atlas_discovery_private.recurring_authorization g
          WHERE singleton AND job_id=$1 AND organization_id=$2 AND user_id=$3 AND run_id=$4
            AND approval_ref=$5 AND expires_at=$6 AND withdrawn_at IS NULL AND expires_at>statement_timestamp()
            AND capacity_month=date_trunc('month',statement_timestamp() AT TIME ZONE 'America/New_York')::date
            AND capacity_verified_at<=statement_timestamp() AND capacity_verified_at>=issued_at-interval '1 day'
            AND (statement_timestamp() AT TIME ZONE 'UTC')::date-snapshot_date BETWEEN 0 AND 30
          FOR UPDATE`, [scopeId(scope), scope.organizationId, scope.userId, runId, approval.reference, approval.expiresAt])
        if (!grant) return null
        const { rows: [job] } = await client.query(`SELECT j.id FROM atlas_investment_discovery_runs j
          JOIN atlas_organization_memberships m ON m.organization_id=j.organization_id AND m.user_id=j.user_id
          JOIN atlas_organizations o ON o.id=j.organization_id AND o.status='active'
          JOIN atlas_users u ON u.id=j.user_id AND u.provider='netlify-identity' AND u.id='netlify-identity:'||u.provider_subject
          WHERE j.id=$1 AND j.organization_id=$2 AND j.user_id=$3 AND j.run_id=$4 AND j.approval_ref=$5
            AND j.authorization_expires_at=$6 AND j.authorization_expires_at>statement_timestamp()
            AND j.status IN ('queued','completed','paused') AND j.payload->>'ownerConfirmed'='true' AND j.payload->>'maxSecRequests'='220'
            AND j.payload#>>'{schedule,enabled}'='true' AND j.payload#>>'{schedule,frequencyHours}'='156'
            AND m.role='owner' AND m.status='active' AND m.revoked_at IS NULL
          FOR UPDATE OF j FOR SHARE OF m,o,u`, [scopeId(scope), scope.organizationId, scope.userId, runId, approval.reference, approval.expiresAt])
        if (!job) return null
        const { rows: [capacity] } = await client.query(`SELECT NOT EXISTS(SELECT 1 FROM atlas_discovery_private.recurring_execution
            WHERE deadline>statement_timestamp() OR week_start=date_trunc('week',statement_timestamp() AT TIME ZONE 'America/New_York')::date)
          AND COALESCE(sum(runner_minutes),0)+120<=LEAST(600,$2::integer)
          AND COALESCE(sum(neon_cu_hours),0)+4.2<=$3::numeric AND COALESCE(sum(transfer_mb),0)+350<=$4::integer
          AND $5::integer>=100 AS allowed FROM atlas_discovery_private.recurring_execution WHERE month_start=$1`,
        [grant.capacity_month, grant.available_runner_minutes, grant.available_neon_cu_hours, grant.available_neon_transfer_mb, grant.available_neon_storage_mb])
        if (!capacity?.allowed) return null
        const budgetId = 'long-term-monitor-provider-budget-v1'
        const { rows: [budget] } = await client.query(`SELECT payload,status,organization_id,user_id,team_workspace_id,
          updated_at<=statement_timestamp() AS clock_valid,
          floor(extract(epoch FROM statement_timestamp())/86400)::bigint::text AS current_day,
          floor(extract(epoch FROM statement_timestamp())/60)::bigint::text AS current_minute
          FROM atlas_operator_actions WHERE id=$1 FOR UPDATE`, [budgetId])
        // A new UTC day will use the existing worker's approved limits. Only a
        // valid, existing same-day reservation ever needs an explicit increase.
        if (!budget) return { status: 'NOT_REQUIRED' }
        const p = budget.payload
        if (budget.status !== 'active' || !budget.clock_valid || budget.organization_id != null || budget.user_id != null
          || budget.team_workspace_id != null || p?.kind !== budgetId || !Number.isSafeInteger(p.day)) return null
        const day = Number(budget.current_day)
        if (p.day < day) return { status: 'NOT_REQUIRED' }
        if (p.day !== day || !Array.isArray(p.limits) || p.limits.length !== 4
          || p.limits[0] !== 0 || p.limits[1] !== 2 || p.limits[2] !== 0 || !Number.isSafeInteger(p.limits[3])
          || p.limits[3] < 2 || p.limits[3] > maxSecRequests || !Number.isSafeInteger(p.daySec) || p.daySec < 0 || p.daySec > p.limits[3]
          || !Number.isSafeInteger(p.minute) || p.minute > Number(budget.current_minute) || Math.floor(p.minute/1440) !== day
          || !Number.isSafeInteger(p.minuteSec) || p.minuteSec < 0 || p.minuteSec > 2 || p.minuteSec > p.daySec
          || p.minuteQuotes !== 0 || p.dayQuotes !== 0) return null
        if (p.limits[3] === maxSecRequests) return { status: 'ALREADY_AUTHORIZED' }
        const auditId = 'discovery-sec-budget-' + createHash('sha256').update(JSON.stringify([scope.organizationId, scope.userId, runId, approval.reference, day, maxSecRequests])).digest('hex')
        const { rows: [audit] } = await client.query(`INSERT INTO atlas_enterprise_audit_records(id,category,severity,payload,organization_id,user_id,created_at,updated_at)
          SELECT $1,'discovery-sec-budget-approval','low',jsonb_build_object('id',$1::text,'category','discovery-sec-budget-approval',
            'severity','low','actor',$9::text,'source','long-term-discovery-jobs','summary','Owner confirmed an increase of the daily SEC research allowance.',
            'eventType','owner-sec-budget-increase','timestamp',statement_timestamp(),'runId',$2::text,
            'utcDay',$3::bigint,'previousSecPerDay',$4::integer,'approvedSecPerDay',$5::integer,'reservedSec',$6::integer,
            'authorizationExpiresAt',$7::timestamptz,'paperTrading',true,'liveOrders',false,'brokerageIntegration',false),$8,$9,statement_timestamp(),statement_timestamp()
          WHERE statement_timestamp()<$7::timestamptz AND floor(extract(epoch FROM statement_timestamp())/86400)::bigint=$3
          ON CONFLICT(id) DO NOTHING RETURNING id`, [auditId, runId, day, p.limits[3], maxSecRequests, p.daySec, grant.expires_at, scope.organizationId, scope.userId])
        if (!audit) return null
        // Preserve every counter, bucket, cooldown and non-SEC limit. If expiry
        // crosses between audit insertion and update, roll both writes back.
        const changed = await client.query(`UPDATE atlas_operator_actions SET payload=jsonb_set(payload,'{limits,3}',to_jsonb($2::integer)),updated_at=statement_timestamp()
          WHERE id=$1 AND statement_timestamp()<$3::timestamptz AND floor(extract(epoch FROM statement_timestamp())/86400)::bigint=$4 RETURNING id`,
        [budgetId, maxSecRequests, grant.expires_at, day])
        if (!changed.rows[0]) throw Error('SEC budget authorization expired during adjustment')
        return { status: 'INCREASED' }
      })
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
