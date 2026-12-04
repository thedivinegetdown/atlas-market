import { buildCanonicalPaperOutcomes } from '../../../lib/analytics/canonicalPaperOutcomes.js'
import { AppError } from '../../../lib/errors/appError.js'
import { normalizeSourceObservationTimestamp } from '../../../lib/market/marketNormalizer.js'
import { resolveCanonicalPaperLedgerRepository } from '../../../lib/opportunities/persistence/canonicalPaperLedgerRepository.js'

function reportCutoff(value) {
  if (value === undefined) return undefined
  const normalized = typeof value === 'string' && value.includes('T') ? normalizeSourceObservationTimestamp(value) : null
  if (normalized?.status !== 'VALID') throw new AppError('invalid_paper_performance_cutoff', 'Historical performance requires a valid cutoff timestamp.', {
    statusCode: 400, publicMessage: 'asOf must be an ISO 8601 timestamp with a time zone',
  })
  return normalized.value
}

export async function readPaperPerformanceMeasurement({ context, repository, ledgerRepository, env, asOf: requestedAsOf }) {
  const asOf = reportCutoff(requestedAsOf)
  const ledger = resolveCanonicalPaperLedgerRepository({ persistenceRepository: repository, ledgerRepository, env })
  const { executions, history } = typeof ledger.readExecutionHistory === 'function'
    ? await ledger.readExecutionHistory(context)
    : { executions: await ledger.listExecutions(context), history: { status: 'UNKNOWN', latest: null } }
  return { asOf, measurement: buildCanonicalPaperOutcomes(executions, { history, asOf }) }
}
