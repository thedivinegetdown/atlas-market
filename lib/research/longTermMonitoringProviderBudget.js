const ID = 'long-term-monitor-provider-budget-v1'

// One deployment-wide row holds counters, limits and cooldown. PostgreSQL supplies a shared clock
// and serializes reservations across the workers that use this database.
const RESERVE = `WITH budget_clock AS (
  SELECT statement_timestamp() AS reserved_at,
    floor(extract(epoch FROM statement_timestamp()) / 60)::bigint AS minute_bucket,
    floor(extract(epoch FROM statement_timestamp()) / 86400)::bigint AS day_bucket
)
INSERT INTO atlas_operator_actions AS budget (id, status, severity, payload, created_at, updated_at)
SELECT $1, 'active', 'information', jsonb_build_object('kind', $1::text,
  'minute', minute_bucket, 'day', day_bucket,
  'limits', jsonb_build_array($4::bigint,$5::bigint,$6::bigint,$7::bigint),
  'minuteQuotes', $2::bigint, 'minuteSec', $3::bigint,
  'dayQuotes', $2::bigint, 'daySec', $3::bigint), reserved_at, reserved_at
FROM budget_clock WHERE TRUE
ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at,
  payload = EXCLUDED.payload || jsonb_build_object(
    'secCooldownUntil', budget.payload->'secCooldownUntil',
    'minuteQuotes', $2::bigint + CASE WHEN budget.payload->'minute' = EXCLUDED.payload->'minute' THEN (budget.payload->>'minuteQuotes')::bigint ELSE 0 END,
    'minuteSec', $3::bigint + CASE WHEN budget.payload->'minute' = EXCLUDED.payload->'minute' THEN (budget.payload->>'minuteSec')::bigint ELSE 0 END,
    'dayQuotes', $2::bigint + CASE WHEN budget.payload->'day' = EXCLUDED.payload->'day' THEN (budget.payload->>'dayQuotes')::bigint ELSE 0 END,
    'daySec', $3::bigint + CASE WHEN budget.payload->'day' = EXCLUDED.payload->'day' THEN (budget.payload->>'daySec')::bigint ELSE 0 END)
WHERE budget.payload->>'kind' = $1 AND budget.status = 'active' AND budget.updated_at <= EXCLUDED.updated_at
  AND budget.organization_id IS NULL AND budget.team_workspace_id IS NULL AND budget.user_id IS NULL
  AND (budget.payload->'limits' IS NULL OR budget.payload->'day' < EXCLUDED.payload->'day' OR budget.payload->'limits' = EXCLUDED.payload->'limits')
  AND ($3::bigint = 0 OR COALESCE((budget.payload->>'secCooldownUntil')::timestamptz, 'epoch'::timestamptz) <= EXCLUDED.updated_at)
  AND ($2::bigint = 0 OR budget.payload->'minute' < EXCLUDED.payload->'minute' OR (budget.payload->>'minuteQuotes')::bigint + $2 <= $4)
  AND ($3::bigint = 0 OR budget.payload->'minute' < EXCLUDED.payload->'minute' OR (budget.payload->>'minuteSec')::bigint + $3 <= $5)
  AND ($2::bigint = 0 OR budget.payload->'day' < EXCLUDED.payload->'day' OR (budget.payload->>'dayQuotes')::bigint + $2 <= $6)
  AND ($3::bigint = 0 OR budget.payload->'day' < EXCLUDED.payload->'day' OR (budget.payload->>'daySec')::bigint + $3 <= $7)
RETURNING budget.id`

function count(value, maximum = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= 0 && value <= maximum
}

export function normalizeLongTermMonitoringProviderAllowance(allowance) {
  const { quotesPerMinute, secPerMinute, quotesPerDay, secPerDay } = allowance ?? {}
  if (allowance?.approved !== true || ![quotesPerMinute, secPerMinute, quotesPerDay, secPerDay].every((limit) => count(limit))
    || quotesPerMinute > quotesPerDay || secPerMinute > secPerDay) return null
  return { approved: true, quotesPerMinute, secPerMinute, quotesPerDay, secPerDay }
}

export function createLongTermMonitoringProviderBudget({ database, allowance } = {}) {
  const normalized = normalizeLongTermMonitoringProviderAllowance(allowance)
  if (!normalized || typeof database?.query !== 'function') return null
  const { quotesPerMinute, secPerMinute, quotesPerDay, secPerDay } = normalized

  return async ({ maxQuoteRequests: quotes, maxSecRequests: sec } = {}) => {
    if (!database.connected || !count(quotes, 3) || !count(sec, 3) || quotes + sec === 0
      || quotes > quotesPerMinute || sec > secPerMinute) return { allowed: false }
    const result = await database.query(RESERVE, [ID, quotes, sec, quotesPerMinute, secPerMinute, quotesPerDay, secPerDay])
    return { allowed: result.rows?.[0]?.id === ID }
  }
}

// Use the existing deployment-wide reservation row so discovery and an approved
// scheduled holding monitor observe the same SEC rate-limit cooldown.
export async function recordLongTermSecCooldown(database, retryAfterSeconds) {
  if (!database?.connected || !Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds < 1) return false
  const result = await database.query(`UPDATE atlas_operator_actions SET updated_at = statement_timestamp(),
    payload = payload || jsonb_build_object('secCooldownUntil', GREATEST(
      COALESCE((payload->>'secCooldownUntil')::timestamptz, 'epoch'::timestamptz),
      statement_timestamp() + $2::bigint * interval '1 second'))
    WHERE id = $1 AND payload->>'kind' = $1 AND status = 'active'
      AND organization_id IS NULL AND team_workspace_id IS NULL AND user_id IS NULL RETURNING id`, [ID, retryAfterSeconds])
  return result.rows?.[0]?.id === ID
}
