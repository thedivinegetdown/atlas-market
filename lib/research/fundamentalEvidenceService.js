import { getFundamentalIdentity } from '../market/longTermWatchlist.js'
import { buildFundamentalEvidencePacket } from './fundamentalEvidencePacket.js'
import { createSecEdgarClient } from './secEdgarClient.js'

export function createFundamentalEvidenceService({ secClient = createSecEdgarClient(), clock = () => new Date().toISOString() } = {}) {
  return {
    async read(symbol) {
      const normalized = String(symbol ?? '').trim().toUpperCase()
      const identity = getFundamentalIdentity(normalized)
      if (!identity) return buildFundamentalEvidencePacket({ symbol: normalized, identity: null, acquisition: {}, generatedAt: clock() })
      const acquisition = await secClient.readIssuer(identity)
      return buildFundamentalEvidencePacket({ symbol: normalized, identity, acquisition, generatedAt: clock() })
    },
  }
}
