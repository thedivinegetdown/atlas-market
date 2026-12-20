import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createPostgresRepository } from '../lib/db/postgresRepository.js'
import { createLongTermHoldingMonitoringWorker } from '../netlify/functions/long-term-fundamental-monitor.js'
import { createLongTermMonitoringAuthorityResolver, readLongTermMonitoringApproval } from '../lib/research/longTermMonitoringActivation.js'

export async function runApprovedLongTermHoldingMonitor({ env = process.env, clock = () => new Date().toISOString(),
  repositoryFactory = createPostgresRepository, workerFactory = createLongTermHoldingMonitoringWorker } = {}) {
  const approval = readLongTermMonitoringApproval(env, Date.parse(clock()))
  if (!approval) return { status: 'DISABLED' }
  const repository = repositoryFactory()
  try {
    if (!repository?.connected) return { status: 'PERSISTENCE_UNAVAILABLE' }
    const worker = workerFactory({ repository, env, clock, schedulingEnabled: true, providerAllowance: approval.providerAllowance,
      resolveAuthority: createLongTermMonitoringAuthorityResolver({ repository, approval, clock }) })
    return await worker()
  } finally { await repository?.end?.() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runApprovedLongTermHoldingMonitor()
    console.log(JSON.stringify(result))
    if (result.status === 'PERSISTENCE_UNAVAILABLE' || result.failed > 0) process.exitCode = 1
  } catch {
    console.error(JSON.stringify({ status: 'MONITOR_BATCH_FAILED' }))
    process.exitCode = 1
  }
}
