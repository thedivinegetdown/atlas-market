import { createHash, randomUUID } from 'node:crypto'
import { FINANCIAL_REVALIDATION_SYMBOLS } from './financialRevalidationContract.js'

export const FINANCIAL_VERIFICATION_VERSION = 'issuer-financial-verification-v1'
const MAX_RECEIPT_BYTES = 256 * 1024

function scopePrefix(scope) {
  if (!scope?.organizationId || !scope?.userId || scope.teamWorkspaceId != null) return null
  const identity = createHash('sha256').update(JSON.stringify([scope.organizationId, scope.userId])).digest('hex')
  return FINANCIAL_VERIFICATION_VERSION + ':' + identity + ':'
}

// These are immutable, scoped records in the existing provider-state table.
// The restricted worker only accesses the gate and exact discovery-page IDs.
export function createFinancialRevalidationRepository(database) {
  return {
    async list(scope) {
      const prefix = scopePrefix(scope)
      if (!prefix || !database?.connected) return []
      const { rows } = await database.query(`SELECT DISTINCT ON (payload->>'symbol') payload
        FROM atlas_investment_discovery_provider_state
        WHERE id LIKE $1 AND claim_token IS NULL AND payload->>'version'=$2
          AND payload->>'organizationId'=$3 AND payload->>'userId'=$4
          AND payload->>'symbol' = ANY($5::text[])
        ORDER BY payload->>'symbol', updated_at DESC, id DESC`,
      [prefix + '%', FINANCIAL_VERIFICATION_VERSION, scope.organizationId, scope.userId, FINANCIAL_REVALIDATION_SYMBOLS])
      return rows.map(row => row.payload)
    },

    async append(scope, receipt, gateToken) {
      const prefix = scopePrefix(scope)
      if (!prefix || !database?.connected || !FINANCIAL_REVALIDATION_SYMBOLS.includes(receipt.symbol)) return false
      const payload = { ...receipt, version: FINANCIAL_VERIFICATION_VERSION, organizationId: scope.organizationId, userId: scope.userId }
      if (Buffer.byteLength(JSON.stringify(payload)) > MAX_RECEIPT_BYTES) return false
      const { rows } = await database.query(`INSERT INTO atlas_investment_discovery_provider_state (id,payload,expires_at,claim_token,updated_at)
        SELECT $1,$2,$3,NULL,statement_timestamp()
        WHERE EXISTS(SELECT 1 FROM atlas_investment_discovery_provider_state
          WHERE id='discovery-worker-gate-v1' AND claim_token=$4 AND expires_at>statement_timestamp())
        RETURNING id`, [prefix + receipt.symbol + ':' + randomUUID(), payload, receipt.expiresAt, gateToken])
      return rows.length === 1
    },
  }
}
