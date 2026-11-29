import { getFundamentalIdentity } from '../market/longTermWatchlist.js'
import { buildFundamentalEvidencePacket } from './fundamentalEvidencePacket.js'
import { createSecEdgarClient } from './secEdgarClient.js'
import { buildFilingDocumentEvidence } from './filingDocumentEvidence.js'

export function createFundamentalEvidenceService({ secClient = createSecEdgarClient(), clock = () => new Date().toISOString() } = {}) {
  return {
    async read(symbol) {
      const normalized = String(symbol ?? '').trim().toUpperCase()
      const identity = getFundamentalIdentity(normalized)
      if (!identity) return buildFundamentalEvidencePacket({ symbol: normalized, identity: null, acquisition: {}, generatedAt: clock() })
      const acquisition = await secClient.readIssuer(identity)
      return buildFundamentalEvidencePacket({ symbol: normalized, identity, acquisition, generatedAt: clock() })
    },
    async readAnnualFilingEvidence(symbol) {
      const normalized = String(symbol ?? '').trim().toUpperCase()
      const identity = getFundamentalIdentity(normalized)
      if (!identity) return buildFilingDocumentEvidence({ identity: null, filing: null, documentResult: { ok: false, code: 'sec_identity_invalid' } })
      const acquisition = await secClient.readIssuer(identity)
      const packet = buildFundamentalEvidencePacket({ symbol: normalized, identity, acquisition, generatedAt: clock() })
      const filing = packet.filings?.latest10K ?? null
      if (!filing || typeof secClient.readFilingDocument !== 'function') {
        return buildFilingDocumentEvidence({ identity, filing, documentResult: { ok: false, code: filing ? 'sec_filing_transport_unavailable' : 'sec_filing_unavailable' } })
      }
      const documentResult = await secClient.readFilingDocument(identity, filing)
      return buildFilingDocumentEvidence({ identity, filing, documentResult })
    },
  }
}
