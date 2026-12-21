import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createPostgresRepository } from '../lib/db/postgresRepository.js'
import { readDiscoveryApproval } from '../lib/discovery/discoveryActivation.js'
import { createDurableDiscoveryWorker } from '../lib/discovery/durableDiscoveryWorker.js'
import { isWeeklyDiscoveryConfigured } from '../lib/discovery/recurringDiscoveryActivation.js'

export async function runApprovedDiscovery({ env = process.env, clock = () => new Date().toISOString(),
  repositoryFactory = createPostgresRepository, workerFactory = createDurableDiscoveryWorker } = {}) {
  if (isWeeklyDiscoveryConfigured(env) || !readDiscoveryApproval(env, Date.parse(clock()))) return { status: 'DISABLED' }
  const repository = repositoryFactory()
  try {
    if (!repository?.connected) return { status: 'PERSISTENCE_UNAVAILABLE' }
    return await workerFactory({ repository, env, clock })()
  } finally { await repository?.end?.() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runApprovedDiscovery()
    console.log(JSON.stringify(result))
    if (['PERSISTENCE_UNAVAILABLE', 'FAILED'].includes(result.status)) process.exitCode = 1
  } catch {
    console.error(JSON.stringify({ status: 'DISCOVERY_BATCH_FAILED' }))
    process.exitCode = 1
  }
}
