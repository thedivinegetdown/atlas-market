import { creditBudget } from './creditBudget.js'
import { WATCHLIST_ACQUISITION_LIMIT } from './longTermWatchlist.js'

const budgetId = 'dashboard-twelvedata-budget-v1'
const recentMinuteEvents = `(
  SELECT COALESCE(jsonb_agg(event), '[]'::jsonb)
  FROM jsonb_array_elements(COALESCE(NULLIF(budget.payload->'minuteEvents', 'null'::jsonb), jsonb_build_array(
    jsonb_build_object('at', budget.updated_at, 'credits', (budget.payload->>'minuteCredits')::int)))) AS recent(event)
  WHERE (event->>'at')::timestamptz > EXCLUDED.updated_at - interval '60 seconds'
)`
const budgetSql = `WITH clock AS (
  SELECT statement_timestamp() AS now, floor(extract(epoch FROM statement_timestamp()) / 60)::bigint AS minute,
    floor(extract(epoch FROM statement_timestamp()) / 86400)::bigint AS day
)
INSERT INTO atlas_operator_actions AS budget (id, status, severity, payload, created_at, updated_at)
SELECT $1, 'active', 'information', jsonb_build_object('minute',minute,'day',day,'minuteCredits',$2::int,'dayCredits',$2::int,
  'evaluationUntil', now + CASE WHEN $5::boolean THEN interval '12 seconds' ELSE interval '0 seconds' END,
  'minuteEvents', CASE WHEN $2::int > 0 THEN jsonb_build_array(jsonb_build_object('at',now,'credits',$2::int)) ELSE '[]'::jsonb END), now, now FROM clock
ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at,
  payload = EXCLUDED.payload || jsonb_build_object(
    'providerCooldownUntil', budget.payload->'providerCooldownUntil',
    'evaluationUntil', CASE WHEN $5::boolean THEN EXCLUDED.payload->'evaluationUntil' ELSE budget.payload->'evaluationUntil' END,
    'minuteCredits', $2::int + CASE WHEN budget.payload->'minute' = EXCLUDED.payload->'minute' THEN (budget.payload->>'minuteCredits')::int ELSE 0 END,
    'minuteEvents', ${recentMinuteEvents} || (EXCLUDED.payload->'minuteEvents'),
    'dayCredits', $2::int + CASE WHEN budget.payload->'day' = EXCLUDED.payload->'day' THEN (budget.payload->>'dayCredits')::int ELSE 0 END)
WHERE budget.status = 'active' AND budget.updated_at <= EXCLUDED.updated_at
  AND budget.organization_id IS NULL AND budget.team_workspace_id IS NULL AND budget.user_id IS NULL
  AND COALESCE((budget.payload->>'providerCooldownUntil')::timestamptz, 'epoch'::timestamptz) <= EXCLUDED.updated_at
  AND (NOT $5::boolean OR COALESCE((budget.payload->>'evaluationUntil')::timestamptz, 'epoch'::timestamptz) <= EXCLUDED.updated_at)
  AND $2::int + (SELECT COALESCE(sum((event->>'credits')::int),0) FROM jsonb_array_elements(${recentMinuteEvents}) AS recent(event)) <= $3
  AND (budget.payload->'day' < EXCLUDED.payload->'day' OR (budget.payload->>'dayCredits')::int + $2 <= $4)
RETURNING budget.id`

// The reservation commits before provider dispatch. Failed HTTP attempts
// retain their reservation because the provider may have charged them.
export async function reserveDashboardCredits(database, credits, evaluation = false) {
  const { minuteLimit, dailyLimit } = creditBudget.inspect()
  const minuteCeiling = Math.min(minuteLimit, WATCHLIST_ACQUISITION_LIMIT)
  if (!database?.connected || !Number.isSafeInteger(credits) || credits < (evaluation ? 0 : 1) || credits > Math.min(minuteCeiling, dailyLimit)) return false
  const result = await database.query(budgetSql, [budgetId, credits, minuteCeiling, dailyLimit, evaluation])
  return result.rows?.[0]?.id === budgetId
}

export function requiresSharedTwelveDataBudget(env) {
  return env?.NODE_ENV === 'production' || Boolean(env?.AWS_LAMBDA_FUNCTION_NAME)
    || (env?.NETLIFY === 'true' && env?.NETLIFY_DEV !== 'true')
}

export async function reserveHostedTwelveDataCredits(credits) {
  if (import.meta.env?.SSR === false) return false
  const { createPgPoolClient } = await import('../db/pgClient.js')
  return reserveDashboardCredits(createPgPoolClient(), credits)
}

export async function recordTwelveDataCooldown(database, seconds) {
  if (!database?.connected) return
  const delay = Math.max(60, Math.min(86_400, Number.isFinite(seconds) ? Math.ceil(seconds) : 60))
  await database.query(`UPDATE atlas_operator_actions SET payload = payload || jsonb_build_object('providerCooldownUntil', GREATEST(
    COALESCE((payload->>'providerCooldownUntil')::timestamptz,'epoch'::timestamptz), statement_timestamp() + $2::int * interval '1 second'))
    WHERE id=$1 AND status='active' AND organization_id IS NULL AND team_workspace_id IS NULL AND user_id IS NULL`, [budgetId, delay])
}

export async function recordHostedTwelveDataCooldown(seconds) {
  if (import.meta.env?.SSR === false) return
  const { createPgPoolClient } = await import('../db/pgClient.js')
  return recordTwelveDataCooldown(createPgPoolClient(), seconds)
}
