import { creditBudget } from './creditBudget.js'
import { WATCHLIST_ACQUISITION_LIMIT } from './longTermWatchlist.js'

const budgetId = 'dashboard-twelvedata-budget-v1'
const budgetSql = `WITH clock AS (
  SELECT statement_timestamp() AS now, floor(extract(epoch FROM statement_timestamp()) / 60)::bigint AS minute,
    floor(extract(epoch FROM statement_timestamp()) / 86400)::bigint AS day
)
INSERT INTO atlas_operator_actions AS budget (id, status, severity, payload, created_at, updated_at)
SELECT $1, 'active', 'information', jsonb_build_object('minute',minute,'day',day,'minuteCredits',$2::int,'dayCredits',$2::int,
  'evaluationUntil', now + CASE WHEN $5::boolean THEN interval '12 seconds' ELSE interval '0 seconds' END), now, now FROM clock
ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at,
  payload = EXCLUDED.payload || jsonb_build_object(
    'evaluationUntil', CASE WHEN $5::boolean THEN EXCLUDED.payload->'evaluationUntil' ELSE budget.payload->'evaluationUntil' END,
    'minuteCredits', $2::int + CASE WHEN budget.payload->'minute' = EXCLUDED.payload->'minute' THEN (budget.payload->>'minuteCredits')::int ELSE 0 END,
    'dayCredits', $2::int + CASE WHEN budget.payload->'day' = EXCLUDED.payload->'day' THEN (budget.payload->>'dayCredits')::int ELSE 0 END)
WHERE budget.status = 'active' AND budget.updated_at <= EXCLUDED.updated_at
  AND budget.organization_id IS NULL AND budget.team_workspace_id IS NULL AND budget.user_id IS NULL
  AND (NOT $5::boolean OR COALESCE((budget.payload->>'evaluationUntil')::timestamptz, 'epoch'::timestamptz) <= EXCLUDED.updated_at)
  AND (budget.payload->'minute' < EXCLUDED.payload->'minute' OR (budget.payload->>'minuteCredits')::int + $2 <= $3)
  AND (budget.payload->'day' < EXCLUDED.payload->'day' OR (budget.payload->>'dayCredits')::int + $2 <= $4)
RETURNING budget.id`

// The reservation commits before provider dispatch. Failed HTTP attempts
// retain their reservation because the provider may have charged them.
export async function reserveDashboardCredits(database, credits, evaluation = false) {
  const { minuteLimit, dailyLimit } = creditBudget.inspect()
  const minuteCeiling = Math.min(minuteLimit, WATCHLIST_ACQUISITION_LIMIT)
  if (!database?.connected || !Number.isSafeInteger(credits) || credits < 1 || credits > Math.min(minuteCeiling, dailyLimit)) return false
  const result = await database.query(budgetSql, [budgetId, credits, minuteCeiling, dailyLimit, evaluation])
  return result.rows?.[0]?.id === budgetId
}
