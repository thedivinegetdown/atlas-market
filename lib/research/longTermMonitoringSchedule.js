import { createHash, randomUUID } from 'node:crypto'
import { LONG_TERM_PORTFOLIO_SYMBOLS } from '../intelligence/longTermPortfolioPricing.js'

const KIND = 'long-term-owner-monitor-schedule-v1'
const DAY = 86_400_000
const LEASE = 180_000
const MAX_BATCH = 3
const CHECK_DEMAND = Object.freeze({
  fundamentals: Object.freeze({ maxQuoteRequests: 0, maxSecRequests: 3 }),
  valuation: Object.freeze({ maxQuoteRequests: 1, maxSecRequests: 2 }),
  concentration: Object.freeze({ maxQuoteRequests: 3, maxSecRequests: 0 }),
  fund_allocation: Object.freeze({ maxQuoteRequests: 3, maxSecRequests: 0 }),
})

export function getLongTermMonitoringCheckTypes(allowance) {
  return Object.keys(CHECK_DEMAND).filter((type) => !allowance || (CHECK_DEMAND[type].maxQuoteRequests <= allowance.quotesPerMinute
    && CHECK_DEMAND[type].maxSecRequests <= allowance.secPerMinute))
}

function validScope(scope) {
  return Boolean(scope?.organizationId && scope.userId && scope.accountId === 'fidelity-roth-ira'
    && scope.decisionDomain === 'LONG_TERM_INVESTMENT')
}

function validJob({ scope, symbol, checkType } = {}) {
  return Boolean(validScope(scope) && LONG_TERM_PORTFOLIO_SYMBOLS.includes(symbol)
    && Object.hasOwn(CHECK_DEMAND, checkType) && (symbol === 'VTI') === (checkType === 'fund_allocation'))
}

function sameScope(left, right) {
  return left?.organizationId === right.organizationId && left?.userId === right.userId
    && (left?.teamWorkspaceId ?? null) === (right.teamWorkspaceId ?? null)
}

function hasClaimAuthority(authorized, scope) {
  return sameScope(authorized?.tenantContext, scope) && authorized?.user?.id === scope.userId
    && ['owner', 'admin'].includes(authorized.role)
}

export function createLongTermMonitoringScheduleRepository({ database } = {}) {
  return {
    async list({ scope } = {}) {
      if (!database?.connected || !validScope(scope)) return null
      const result = await database.query(
        `SELECT id, status, payload->>'symbol' AS symbol, payload->>'checkType' AS "checkType",
          payload->>'nextRunAt' AS "nextRunAt", payload->>'lastOutcome' AS "lastOutcome", updated_at AS "updatedAt"
         FROM atlas_operator_actions
         WHERE payload->>'kind' = $1 AND organization_id = $2 AND team_workspace_id IS NOT DISTINCT FROM $3
           AND user_id = $4 AND payload #>> '{scope,accountId}' = $5 AND payload #>> '{scope,decisionDomain}' = $6
           AND status IN ('active', 'running', 'disabled')
         ORDER BY updated_at DESC, id DESC LIMIT 25`,
        [KIND, scope.organizationId, scope.teamWorkspaceId ?? null, scope.userId, scope.accountId, scope.decisionDomain],
      )
      return (result.rows ?? []).map(({ id, status, symbol, checkType, nextRunAt, lastOutcome, updatedAt }) => ({
        id, status, symbol, checkType, nextRunAt, lastOutcome, updatedAt,
      }))
    },
    async enroll({ scope, symbol, checkType, ownerConfirmed, now } = {}) {
      if (!database?.connected || ownerConfirmed !== true || !validJob({ scope, symbol, checkType }) || !Number.isFinite(Date.parse(now))) return null
      const identity = [scope.organizationId, scope.teamWorkspaceId ?? null, scope.userId, scope.accountId, symbol, checkType]
      const id = 'long-term-monitor-' + createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 32)
      const payload = { kind: KIND, scope, symbol, checkType, ownerConfirmed: true, nextRunAt: new Date(Date.parse(now) + DAY).toISOString() }
      const result = await database.query(
        `INSERT INTO atlas_operator_actions
          (id, status, severity, payload, organization_id, team_workspace_id, user_id, created_at, updated_at)
          VALUES ($1, 'active', 'information', $2, $3, $4, $5, $6, $6)
          ON CONFLICT (id) DO UPDATE SET status = 'active', payload = EXCLUDED.payload, updated_at = EXCLUDED.updated_at
          WHERE atlas_operator_actions.status = 'disabled' AND atlas_operator_actions.payload->>'kind' = 'long-term-owner-monitor-schedule-v1'
            AND atlas_operator_actions.organization_id = EXCLUDED.organization_id
            AND atlas_operator_actions.team_workspace_id IS NOT DISTINCT FROM EXCLUDED.team_workspace_id
            AND atlas_operator_actions.user_id = EXCLUDED.user_id RETURNING id`,
        [id, payload, scope.organizationId, scope.teamWorkspaceId ?? null, scope.userId, now],
      )
      return result.rows?.[0] ?? null
    },
    async withdraw({ id, scope, now } = {}) {
      if (!database?.connected || !id || !validScope(scope) || !Number.isFinite(Date.parse(now))) return false
      const result = await database.query(
        `UPDATE atlas_operator_actions SET status = 'disabled', updated_at = $6,
          payload = (payload - 'leaseToken' - 'leaseUntil') || '{"ownerConfirmed":false}'::jsonb
          WHERE id = $1 AND payload->>'kind' = $2 AND organization_id = $3
          AND team_workspace_id IS NOT DISTINCT FROM $4 AND user_id = $5
          AND payload #>> '{scope,accountId}' = $7 AND payload #>> '{scope,decisionDomain}' = $8 RETURNING id`,
        [id, KIND, scope.organizationId, scope.teamWorkspaceId ?? null, scope.userId, now, scope.accountId, scope.decisionDomain],
      )
      return Boolean(result.rows?.[0])
    },
    async claimDue({ now, leaseUntil } = {}) {
      if (!database?.connected) return []
      const token = randomUUID()
      const result = await database.query(
        `WITH due AS (
          SELECT id FROM atlas_operator_actions
          WHERE payload->>'kind' = $1 AND payload->>'nextRunAt' <= $2::text
            AND (status = 'active' OR (status = 'running' AND payload->>'leaseUntil' <= $2::text))
          ORDER BY payload->>'nextRunAt', id LIMIT $3 FOR UPDATE SKIP LOCKED
        )
        UPDATE atlas_operator_actions item SET status = 'running', updated_at = $2::text::timestamptz,
          payload = item.payload || jsonb_build_object('leaseToken', $4::text, 'leaseUntil', $5::text)
        FROM due WHERE item.id = due.id
        RETURNING item.id, item.organization_id, item.team_workspace_id, item.user_id, item.payload`,
        [KIND, now, MAX_BATCH, token, leaseUntil],
      )
      return (result.rows ?? []).map((row) => ({ id: row.id, token, scope: {
        organizationId: row.organization_id, teamWorkspaceId: row.team_workspace_id, userId: row.user_id,
        accountId: row.payload?.scope?.accountId, decisionDomain: row.payload?.scope?.decisionDomain,
      }, symbol: row.payload?.symbol, checkType: row.payload?.checkType,
      ownerConfirmed: row.payload?.ownerConfirmed === true && sameScope(row.payload.scope, {
        organizationId: row.organization_id, teamWorkspaceId: row.team_workspace_id, userId: row.user_id,
      }) }))
    },
    async isCurrent({ claim, now } = {}) {
      if (!database?.connected) return false
      const result = await database.query(
        `SELECT id FROM atlas_operator_actions
          WHERE id = $1 AND payload->>'kind' = $2 AND payload->>'leaseToken' = $3 AND status = 'running'
          AND payload->>'leaseUntil' > $4::text AND payload->>'ownerConfirmed' = 'true'
          AND organization_id = $5 AND team_workspace_id IS NOT DISTINCT FROM $6 AND user_id = $7`,
        [claim.id, KIND, claim.token, now, claim.scope.organizationId, claim.scope.teamWorkspaceId ?? null, claim.scope.userId],
      )
      return Boolean(result.rows?.[0])
    },
    async finish({ claim, now, nextRunAt, outcome, disabled } = {}) {
      if (!database?.connected) return false
      const result = await database.query(
        `UPDATE atlas_operator_actions SET status = $4, updated_at = $5::text::timestamptz,
          payload = (payload - 'leaseToken' - 'leaseUntil') || jsonb_build_object('nextRunAt', $6::text, 'lastOutcome', $7::text)
          WHERE id = $1 AND payload->>'kind' = $2 AND payload->>'leaseToken' = $3 AND status = 'running'
          AND payload->>'leaseUntil' > $5::text
          AND organization_id = $8 AND team_workspace_id IS NOT DISTINCT FROM $9 AND user_id = $10 RETURNING id`,
        [claim.id, KIND, claim.token, disabled ? 'disabled' : 'active', now, nextRunAt, outcome, claim.scope.organizationId,
          claim.scope.teamWorkspaceId ?? null, claim.scope.userId],
      )
      return Boolean(result.rows?.[0])
    },
  }
}

export async function runLongTermHoldingMonitorBatch({ enabled = false, schedules, resolveAuthority, monitor, repository,
  reserveProviderCapacity, clock = () => new Date().toISOString() } = {}) {
  const counts = { checked: 0, delivered: 0, failed: 0, skipped: 0 }
  if (enabled !== true || typeof schedules?.claimDue !== 'function' || typeof schedules?.finish !== 'function'
    || typeof schedules?.isCurrent !== 'function' || typeof resolveAuthority !== 'function'
    || typeof reserveProviderCapacity !== 'function' || typeof monitor !== 'function') return { status: 'DISABLED', ...counts }
  const now = clock()
  const claims = await schedules.claimDue({ now, leaseUntil: new Date(Date.parse(now) + LEASE).toISOString() })
  let secCooldownFailed = false
  for (const claim of claims.slice(0, MAX_BATCH)) {
    let outcome = 'FAILED'
    let disabled = false
    try {
      const authorized = claim.ownerConfirmed && validJob(claim) ? await resolveAuthority(claim.scope) : null
      if (!hasClaimAuthority(authorized, claim.scope)) {
        outcome = 'SKIPPED'
        disabled = true
      } else if (!(secCooldownFailed && CHECK_DEMAND[claim.checkType].maxSecRequests > 0) && await schedules.isCurrent({ claim, now: clock() }) && (await reserveProviderCapacity({
        scope: authorized.tenantContext, checkType: claim.checkType, symbol: claim.symbol,
        ...CHECK_DEMAND[claim.checkType],
      }))?.allowed === true) {
        const currentAuthority = await resolveAuthority(claim.scope)
        if (!hasClaimAuthority(currentAuthority, claim.scope)) {
          outcome = 'SKIPPED'
          disabled = true
        } else if (await schedules.isCurrent({ claim, now: clock() })) {
          const result = await monitor({ symbol: claim.symbol, checkType: ['valuation', 'concentration'].includes(claim.checkType) ? claim.checkType : undefined,
            tenantContext: currentAuthority.tenantContext, user: currentAuthority.user, repository, mode: 'scheduled',
            checkDelivery: async () => hasClaimAuthority(await resolveAuthority(claim.scope), claim.scope)
              && await schedules.isCurrent({ claim, now: clock() }) })
          if (result?.providerCooldownFailed) secCooldownFailed = true
          if (result?.ok === false) {
            outcome = result.statusCode === 422 ? 'SKIPPED' : 'FAILED'
          } else if (['created', 'duplicate', 'suppressed', 'NO_NOTIFICATION'].includes(result?.notificationStatus)) {
            outcome = result.notificationStatus
          }
        } else {
          outcome = 'SKIPPED'
        }
      } else outcome = 'SKIPPED'
    } catch { /* A failed check retains its normal cadence and does not bypass evidence gates. */ }
    const finishedAt = clock()
    const saved = await Promise.resolve().then(() => schedules.finish({ claim, now: finishedAt,
      nextRunAt: new Date(Date.parse(finishedAt) + DAY).toISOString(), outcome, disabled })).catch(() => false)
    if (!saved || outcome === 'FAILED') counts.failed += 1
    else if (outcome === 'SKIPPED') counts.skipped += 1
    else {
      counts.checked += 1
      if (outcome === 'created') counts.delivered += 1
    }
  }
  return { status: 'COMPLETED', ...counts }
}
