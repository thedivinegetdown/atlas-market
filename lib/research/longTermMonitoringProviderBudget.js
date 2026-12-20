const ID = 'long-term-monitor-provider-budget-v1'

// One deployment-wide row holds only counters. PostgreSQL supplies a shared clock
// and serializes reservations across the workers that use this database.
const RESERVE = `WITH budget_clock AS (
  SELECT statement_timestamp() AS reserved_at,
    floor(extract(epoch FROM statement_timestamp()) / 60)::bigint AS minute_bucket,
    floor(extract(epoch FROM statement_timestamp()) / 86400)::bigint AS day_bucket
)
INSERT INTO atlas_operator_actions AS budget (id, status, severity, payload, created_at, updated_at)
SELECT $1, 'active', 'information', jsonb_build_object('kind', $1::text,
  'minute', minute_bucket, 'day', day_bucket,
  'minuteQuotes', $2::bigint, 'minuteSec', $3::bigint,
  'dayQuotes', $2::bigint, 'daySec', $3::bigint), reserved_at, reserved_at
FROM budget_clock WHERE TRUE
ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at,
  payload = EXCLUDED.payload || jsonb_build_object(
    'minuteQuotes', $2::bigint + CASE WHEN budget.payload->'minute' = EXCLUDED.payload->'minute' THEN (budget.payload->>'minuteQuotes')::bigint ELSE 0 END,
    'minuteSec', $3::bigint + CASE WHEN budget.payload->'minute' = EXCLUDED.payload->'minute' THEN (budget.payload->>'minuteSec')::bigint ELSE 0 END,
    'dayQuotes', $2::bigint + CASE WHEN budget.payload->'day' = EXCLUDED.payload->'day' THEN (budget.payload->>'dayQuotes')::bigint ELSE 0 END,
    'daySec', $3::bigint + CASE WHEN budget.payload->'day' = EXCLUDED.payload->'day' THEN (budget.payload->>'daySec')::bigint ELSE 0 END)
WHERE budget.payload->>'kind' = $1 AND budget.status = 'active' AND budget.updated_at <= EXCLUDED.updated_at
  AND budget.organization_id IS NULL AND budget.team_workspace_id IS NULL AND budget.user_id IS NULL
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
