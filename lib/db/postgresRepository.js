import { createPgPoolClient } from './pgClient.js'
import { runMigrations } from './migrations.js'
import { eventBus as defaultEventBus } from '../core/eventBus.js'
import { RESEARCH_OBSERVATION_DOMAIN } from '../intelligence/researchObservationContract.js'

export const DATABASE_PERSISTENCE_INITIALIZED_EVENT = 'system.databasePersistence.initialized'

const STORE_TABLES = Object.freeze({
  workspaceConfigurations: 'atlas_workspace_configurations',
  workspaceSessions: 'atlas_workspace_sessions',
  systemEvents: 'atlas_system_events',
  enterpriseAuditRecords: 'atlas_enterprise_audit_records',
  operatorActions: 'atlas_operator_actions',
  governedReviewPreparations: 'atlas_governed_review_preparations',
})

function getNowIso(now = new Date()) {
  const date = new Date(now)
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
}

function assertParameterized(text, params) {
  const normalized = String(text ?? '')
  const placeholders = normalized.match(/\$\d+/g) ?? []
  if (placeholders.length > 0 && (!Array.isArray(params) || params.length === 0)) {
    throw new Error('Parameterized query requires a params array.')
  }
  if (params !== undefined && !Array.isArray(params)) {
    throw new Error('Query params must be an array.')
  }
}

export function normalizePersistenceError(error, fallbackCode = 'database_operation_failed') {
  return {
    ok: false,
    error: {
      code: error?.code && typeof error.code === 'string' ? error.code : fallbackCode,
      message: 'database operation failed',
    },
  }
}

export function createDatabaseAdapter({ client } = {}) {
  const databaseClient = client ?? createPgPoolClient()
  return {
    connected: databaseClient.connected === true,
    async query(text, params = []) {
      assertParameterized(text, params)
      return databaseClient.query(text, params)
    },
    async transaction(callback) {
      if (!databaseClient.connected) {
        return callback({
          query: async () => ({ rows: [], rowCount: 0 }),
        })
      }

      const connection = await databaseClient.connect()
      try {
        await connection.query('BEGIN')
        const result = await callback(connection)
        await connection.query('COMMIT')
        return result
      } catch (error) {
        await connection.query('ROLLBACK')
        throw error
      } finally {
        connection.release()
      }
    },
    async healthCheck() {
      if (!databaseClient.connected) {
        return { status: 'disabled', connected: false, localFallback: true }
      }
      const result = await databaseClient.query('SELECT 1 AS ok', [])
      return { status: 'healthy', connected: true, rows: result.rows?.length ?? 0, localFallback: false }
    },
    async end() {
      await databaseClient.end?.()
    },
  }
}

function createStore(database, storeName) {
  const tableName = STORE_TABLES[storeName]
  if (!tableName) throw new Error(`Unsupported persistence store: ${storeName}`)
  // Research observations have their own strictly scoped read path. Exclude
  // them before pagination so they cannot displace existing operator actions.
  const researchFilter = storeName === 'operatorActions'
    ? ` AND COALESCE(payload->>'decisionDomain', '') <> '${RESEARCH_OBSERVATION_DOMAIN}'` : ''

  // This table is not a generic JSON document store.  Its lifecycle fields are
  // deliberately physical columns because the active-record constraint, expiry
  // scan, and compare-and-swap claim all operate on them.
  if (storeName === 'governedReviewPreparations') {
    return createGovernedReviewPreparationStore(database, tableName, storeName)
  }

  return {
    storeName,
    tableName,
    async upsert(id, payload) {
      if (!database.connected) return { ok: true, disabled: true, data: { id, payload } }
      const result = await database.query(
        `INSERT INTO ${tableName} (id, payload, updated_at) VALUES ($1, $2, NOW())
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
         RETURNING id, payload`,
        [id, payload],
      )
      return { ok: true, data: result.rows?.[0] ?? { id, payload } }
    },
    async upsertScoped(id, payload, tenantContext = {}) {
      if (!database.connected) return { ok: true, disabled: true, data: { id, payload, tenantContext } }
      const result = await database.query(
        `INSERT INTO ${tableName} (id, payload, organization_id, team_workspace_id, user_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
         WHERE ${tableName}.organization_id = EXCLUDED.organization_id
           AND COALESCE(${tableName}.team_workspace_id, '') = COALESCE(EXCLUDED.team_workspace_id, '')
           AND ${tableName}.user_id = EXCLUDED.user_id
         RETURNING id, payload, organization_id, team_workspace_id, user_id`,
        [id, payload, tenantContext.organizationId, tenantContext.teamWorkspaceId ?? null, tenantContext.userId],
      )
      if (!result.rows?.[0]) {
        const error = new Error('Tenant-scoped record ownership does not match.')
        error.code = 'tenant_scope_conflict'
        throw error
      }
      return { ok: true, data: result.rows[0] }
    },
    async list({ limit = 50 } = {}) {
      if (!database.connected) return []
      const result = await database.query(`SELECT id, payload FROM ${tableName}${researchFilter ? ` WHERE TRUE${researchFilter}` : ''} ORDER BY updated_at DESC LIMIT $1`, [limit])
      return result.rows ?? []
    },
    async listScoped({ limit = 50, organizationId, teamWorkspaceId = null, userId = null } = {}) {
      if (!database.connected) return []
      const userFilter = userId ? ' AND user_id = $3' : ''
      const teamLimitPlaceholder = userId ? '$4' : '$3'
      const unassignedLimitPlaceholder = userId ? '$3' : '$2'
      const result = teamWorkspaceId
        ? await database.query(
          `SELECT id, payload, organization_id, team_workspace_id, user_id FROM ${tableName}
           WHERE organization_id = $1 AND team_workspace_id = $2${userFilter}${researchFilter}
           ORDER BY updated_at DESC LIMIT ${teamLimitPlaceholder}`,
          userId ? [organizationId, teamWorkspaceId, userId, limit] : [organizationId, teamWorkspaceId, limit],
        )
        : await database.query(
          `SELECT id, payload, organization_id, team_workspace_id, user_id FROM ${tableName}
           WHERE organization_id = $1 AND (team_workspace_id IS NULL OR team_workspace_id = '')${userId ? ' AND user_id = $2' : ''}${researchFilter}
           ORDER BY updated_at DESC LIMIT ${unassignedLimitPlaceholder}`,
          userId ? [organizationId, userId, limit] : [organizationId, limit],
        )
      return result.rows ?? []
    },
    async get(id) {
      if (!database.connected) return null
      const result = await database.query(`SELECT id, payload FROM ${tableName} WHERE id = $1${researchFilter}`, [id])
      return result.rows?.[0] ?? null
    },
    async getScoped(id, tenantContext = {}) {
      if (!database.connected) return null
      const userFilter = tenantContext.userId ? ' AND user_id = $4' : ''
      const result = await database.query(
        `SELECT id, payload, organization_id, team_workspace_id, user_id FROM ${tableName}
         WHERE id = $1 AND organization_id = $2 AND COALESCE(team_workspace_id, '') = COALESCE($3, '')${userFilter}${researchFilter}`,
        tenantContext.userId
          ? [id, tenantContext.organizationId, tenantContext.teamWorkspaceId ?? '', tenantContext.userId]
          : [id, tenantContext.organizationId, tenantContext.teamWorkspaceId ?? ''],
      )
      return result.rows?.[0] ?? null
    },
    async conditionalUpdateScoped(id, updates, expected, tenantContext = {}) {
      if (!database.connected) return false
      // Build WHERE clause from expected conditions
      const conditions = []
      const params = [id, tenantContext.organizationId, tenantContext.teamWorkspaceId ?? '']
      let paramIndex = 4
      for (const [key, value] of Object.entries(expected)) {
        conditions.push(`${key} = $${paramIndex}`)
        params.push(value)
        paramIndex++
      }
      if (tenantContext.userId) {
        conditions.push(`user_id = $${paramIndex}`)
        params.push(tenantContext.userId)
        paramIndex++
      }
      const whereClause = conditions.join(' AND ')
      // Build SET clause
      const setClauses = []
      for (const [key, value] of Object.entries(updates)) {
        setClauses.push(`${key} = $${paramIndex}`)
        params.push(value)
        paramIndex++
      }
      setClauses.push('updated_at = NOW()')
      const setClause = setClauses.join(', ')
      const result = await database.query(
        `UPDATE ${tableName} SET ${setClause} WHERE id = $1 AND organization_id = $2 AND COALESCE(team_workspace_id, '') = COALESCE($3, '')${tenantContext.userId ? ' AND user_id = $4' : ''} AND ${whereClause}`,
        params
      )
      return (result.rowCount ?? 0) > 0
    },
  }
}

function createGovernedReviewPreparationStore(database, tableName, storeName) {
  const scopeMatches = (alias = tableName) => `${alias}.organization_id = EXCLUDED.organization_id
           AND COALESCE(${alias}.team_workspace_id, '') = COALESCE(EXCLUDED.team_workspace_id, '')
           AND ${alias}.user_id = EXCLUDED.user_id`
  const preparationFields = (payload = {}, tenantContext = {}) => {
    const createdAt = payload.createdAt ?? getNowIso()
    const updatedAt = payload.updatedAt ?? createdAt
    if (!payload.expiresAt) throw new Error('Governed review preparation requires expiresAt.')
    if (!tenantContext.organizationId || !tenantContext.userId) {
      throw new Error('Governed review preparation requires organization and user scope.')
    }
    return {
      organizationId: tenantContext.organizationId,
      teamWorkspaceId: tenantContext.teamWorkspaceId ?? null,
      userId: tenantContext.userId,
      status: payload.status ?? 'pending',
      createdAt,
      updatedAt,
      expiresAt: payload.expiresAt,
      attempt: Number.isInteger(payload.attempt) ? payload.attempt : 0,
      claimToken: payload.claimToken ?? null,
    }
  }
  const mapRecord = (row) => row ? {
    ...row,
    payload: row.payload,
  } : null

  return {
    storeName,
    tableName,
    async upsert(id, payload) {
      return this.upsertScoped(id, payload, payload.tenantContext)
    },
    async findCurrentScoped(tenantContext = {}) {
      if (!database.connected) throw new Error('Preparation storage is unavailable.')
      if (!tenantContext.organizationId || !tenantContext.userId) throw new Error('Preparation scope is required.')
      const result = await database.query(
        `SELECT id, payload, organization_id, team_workspace_id, user_id, status,
           created_at, updated_at, expires_at, attempt, claim_token
         FROM ${tableName}
         WHERE organization_id = $1 AND COALESCE(team_workspace_id, '') = COALESCE($2, '')
           AND user_id = $3
         ORDER BY CASE WHEN status IN ('pending', 'running') AND expires_at > NOW() THEN 0 ELSE 1 END,
           updated_at DESC LIMIT 1`,
        [tenantContext.organizationId, tenantContext.teamWorkspaceId ?? '', tenantContext.userId],
      )
      return mapRecord(result.rows?.[0])
    },
    async findByIdempotencyKeyScoped(idempotencyKey, tenantContext = {}) {
      if (!database.connected) throw new Error('Preparation storage is unavailable.')
      if (!tenantContext.organizationId || !tenantContext.userId || !idempotencyKey) throw new Error('Preparation scope and request identity are required.')
      const result = await database.query(
        `SELECT id, payload, organization_id, team_workspace_id, user_id, status,
           created_at, updated_at, expires_at, attempt, claim_token
         FROM ${tableName}
         WHERE organization_id = $1 AND COALESCE(team_workspace_id, '') = COALESCE($2, '')
           AND user_id = $3 AND payload->>'idempotencyKey' = $4
         LIMIT 1`,
        [tenantContext.organizationId, tenantContext.teamWorkspaceId ?? '', tenantContext.userId, idempotencyKey],
      )
      return mapRecord(result.rows?.[0])
    },
    async expireElapsedScoped(tenantContext = {}) {
      if (!database.connected) throw new Error('Preparation storage is unavailable.')
      if (!tenantContext.organizationId || !tenantContext.userId) throw new Error('Preparation scope is required.')
      const result = await database.query(
        `UPDATE ${tableName}
         SET status = 'expired', payload = payload || '{"status":"expired"}'::jsonb, updated_at = NOW()
         WHERE organization_id = $1 AND COALESCE(team_workspace_id, '') = COALESCE($2, '')
           AND user_id = $3 AND status IN ('pending', 'running') AND expires_at <= NOW()
         RETURNING id`,
        [tenantContext.organizationId, tenantContext.teamWorkspaceId ?? '', tenantContext.userId],
      )
      return result.rowCount ?? result.rows?.length ?? 0
    },
    async upsertScoped(id, payload, tenantContext = {}) {
      if (!database.connected) return { ok: true, disabled: true, data: { id, payload, tenantContext } }
      const fields = preparationFields(payload, tenantContext)
      const result = await database.query(
        `INSERT INTO ${tableName} (
           id, organization_id, team_workspace_id, user_id, status, payload,
           created_at, updated_at, expires_at, attempt, claim_token
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           payload = EXCLUDED.payload,
           updated_at = EXCLUDED.updated_at,
           expires_at = EXCLUDED.expires_at,
           attempt = EXCLUDED.attempt,
           claim_token = EXCLUDED.claim_token
         WHERE ${scopeMatches()}
         RETURNING id, payload, organization_id, team_workspace_id, user_id, status,
           created_at, updated_at, expires_at, attempt, claim_token`,
        [id, fields.organizationId, fields.teamWorkspaceId, fields.userId, fields.status, payload,
          fields.createdAt, fields.updatedAt, fields.expiresAt, fields.attempt, fields.claimToken],
      )
      if (!result.rows?.[0]) {
        const error = new Error('Tenant-scoped record ownership does not match.')
        error.code = 'tenant_scope_conflict'
        throw error
      }
      return { ok: true, data: mapRecord(result.rows[0]) }
    },
    async listScoped({ limit = 50, organizationId, teamWorkspaceId = null, userId = null } = {}) {
      if (!database.connected) return []
      const userFilter = userId ? ' AND user_id = $3' : ''
      const limitPlaceholder = userId ? '$4' : '$3'
      const result = await database.query(
        `SELECT id, payload, organization_id, team_workspace_id, user_id, status,
           created_at, updated_at, expires_at, attempt, claim_token
         FROM ${tableName}
         WHERE organization_id = $1 AND COALESCE(team_workspace_id, '') = COALESCE($2, '')${userFilter}
         ORDER BY updated_at DESC LIMIT ${limitPlaceholder}`,
        userId ? [organizationId, teamWorkspaceId ?? '', userId, limit] : [organizationId, teamWorkspaceId ?? '', limit],
      )
      return result.rows ?? []
    },
    async getScoped(id, tenantContext = {}) {
      if (!database.connected) return null
      const result = await database.query(
        `SELECT id, payload, organization_id, team_workspace_id, user_id, status,
           created_at, updated_at, expires_at, attempt, claim_token
         FROM ${tableName}
         WHERE id = $1 AND organization_id = $2
           AND COALESCE(team_workspace_id, '') = COALESCE($3, '')
           AND user_id = $4`,
        [id, tenantContext.organizationId, tenantContext.teamWorkspaceId ?? '', tenantContext.userId],
      )
      return mapRecord(result.rows?.[0])
    },
    async recordClaimDiagnosticsScoped(id, diagnostics, tenantContext = {}) {
      if (!database.connected) return false
      if (!tenantContext.organizationId || !tenantContext.userId) return false
      const result = await database.query(
        `UPDATE ${tableName} SET
           payload = payload || jsonb_build_object('claimDiagnostics', $5::jsonb),
           updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
           AND COALESCE(team_workspace_id, '') = COALESCE($3, '') AND user_id = $4
         RETURNING id`,
        [id, tenantContext.organizationId, tenantContext.teamWorkspaceId ?? '', tenantContext.userId, diagnostics],
      )
      return (result.rowCount ?? result.rows?.length ?? 0) > 0
    },
    async conditionalUpdateScoped(id, updates, expected, tenantContext = {}) {
      if (!database.connected) return false
      if (!tenantContext.organizationId || !tenantContext.userId) return false
      const hasClaimToken = Object.hasOwn(updates, 'claimToken')
      const result = await database.query(
        `UPDATE ${tableName} SET
           status = COALESCE($5, status),
           attempt = COALESCE($6, attempt),
           claim_token = CASE WHEN $7 THEN $8 ELSE claim_token END,
           expires_at = COALESCE($9, expires_at),
           payload = payload || $10::jsonb,
           updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
           AND COALESCE(team_workspace_id, '') = COALESCE($3, '') AND user_id = $4
           AND ($11::text IS NULL OR status = $11)
           AND ($12::text IS NULL OR claim_token IS NOT DISTINCT FROM $12)
         RETURNING id`,
        [id, tenantContext.organizationId, tenantContext.teamWorkspaceId ?? '', tenantContext.userId,
          updates.status ?? null, Number.isInteger(updates.attempt) ? updates.attempt : null,
          hasClaimToken, updates.claimToken ?? null, updates.expiresAt ?? null, updates,
          expected.status ?? null, expected.claimToken ?? null],
      )
      return (result.rowCount ?? result.rows?.length ?? 0) > 0
    },
  }
}

export function createPostgresRepository({ database } = {}) {
  const adapter = database ?? createDatabaseAdapter()
  const stores = Object.fromEntries(Object.keys(STORE_TABLES).map((storeName) => [
    storeName,
    createStore(adapter, storeName),
  ]))

  return {
    connected: adapter.connected,
    stores,
    async query(text, params = []) {
      return adapter.query(text, params)
    },
    async initialize() {
      try {
        const migration = await runMigrations(adapter)
        const health = await adapter.healthCheck()
        return { ok: true, migration, health }
      } catch (error) {
        return normalizePersistenceError(error, 'database_initialization_failed')
      }
    },
    async healthCheck() {
      try {
        return await adapter.healthCheck()
      } catch (error) {
        return { status: 'degraded', connected: false, error: normalizePersistenceError(error).error }
      }
    },
    async transaction(callback) {
      return adapter.transaction(callback)
    },
    getStore(name) {
      return stores[name] ?? null
    },
    async end() {
      await adapter.end?.()
    },
  }
}

export async function initializeDatabasePersistence(input = {}, options = {}) {
  const eventBus = options.eventBus ?? defaultEventBus
  const emitEvent = options.emitEvent !== false
  const repository = options.repository ?? createPostgresRepository({
    database: options.database,
  })
  const initialization = await repository.initialize()
  const health = initialization.health ?? await repository.healthCheck()
  const result = {
    eventType: DATABASE_PERSISTENCE_INITIALIZED_EVENT,
    timestamp: options.timestamp ?? getNowIso(),
    paperTrading: true,
    liveOrders: false,
    brokerExecution: false,
    credentialsCommitted: false,
    connected: health.connected === true,
    localFallback: health.localFallback === true || initialization.migration?.disabled === true,
    databaseHealthCheck: health,
    migrationSummary: initialization.migration ?? { ok: false, applied: [], skipped: [] },
    repositoryStores: Object.keys(STORE_TABLES),
    parameterizedQueriesEnforced: true,
    transactionHelperAvailable: typeof repository.transaction === 'function',
    persistenceErrorNormalization: 'safe-public-error',
    status: initialization.ok === false ? 'blocked' : health.status === 'healthy' ? 'ready' : 'caution',
    summary: `Database persistence ${health.status ?? 'unknown'} with ${Object.keys(STORE_TABLES).length} repository stores and parameterized query enforcement.`,
    sourceEvents: {
      workspacePersistence: input.workspacePersistence?.eventType ?? null,
      enterpriseAuditTrail: input.enterpriseAuditTrail?.eventType ?? null,
      eventObservability: input.eventObservability?.eventType ?? null,
    },
  }

  if (emitEvent && eventBus?.emit) {
    eventBus.emit(DATABASE_PERSISTENCE_INITIALIZED_EVENT, result)
  }

  return result
}
