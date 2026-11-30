import { FUNDAMENTAL_SUPPORT_STATES, getFundamentalResearchIdentity } from './fundamentalIssuerRegistry.js'
import { buildFundamentalEvidencePacket } from './fundamentalEvidencePacket.js'
import { createSecEdgarClient } from './secEdgarClient.js'
import { buildFilingDocumentEvidence } from './filingDocumentEvidence.js'

export function createFundamentalEvidenceService({ secClient = createSecEdgarClient(), clock = () => new Date().toISOString() } = {}) {
  async function readPacket(symbol) {
    const normalized = String(symbol ?? '').trim().toUpperCase()
    const identity = getFundamentalResearchIdentity(normalized)
    if (!identity) return { identity: null, acquisition: {}, packet: buildFundamentalEvidencePacket({ symbol: normalized, identity: null, acquisition: {}, generatedAt: clock() }) }
    const acquisition = await secClient.readIssuer(identity)
    return { identity, acquisition, packet: buildFundamentalEvidencePacket({ symbol: normalized, identity, acquisition, generatedAt: clock() }) }
  }

  async function readDocumentEvidence(identity, packet, acquisition) {
    if (identity?.supportState === FUNDAMENTAL_SUPPORT_STATES.ANNUAL_RESEARCH_SUPPORTED) return null
    const filing = packet.filings?.latest10K ?? null
    const rateLimited = [acquisition?.submissions, acquisition?.companyFacts]
      .some((result) => ['sec_rate_limited', 'sec_rate_limited_without_retry'].includes(result?.code))
    if (rateLimited) return buildFilingDocumentEvidence({ identity, filing, documentResult: { ok: false, code: 'sec_rate_limited_without_retry' } })
    if (!filing || typeof secClient.readFilingDocument !== 'function') {
      return buildFilingDocumentEvidence({ identity, filing, documentResult: { ok: false, code: filing ? 'sec_filing_transport_unavailable' : 'sec_filing_unavailable' } })
    }
    const documentResult = await secClient.readFilingDocument(identity, filing)
    return buildFilingDocumentEvidence({ identity, filing, documentResult })
  }

  return {
    async read(symbol) {
      return (await readPacket(symbol)).packet
    },
    async readAnnualFilingEvidence(symbol) {
      const { identity, acquisition, packet } = await readPacket(symbol)
      return readDocumentEvidence(identity, packet, acquisition)
    },
    async readResearchEvidence(symbol) {
      const { identity, acquisition, packet } = await readPacket(symbol)
      return { fundamentalEvidence: packet, filingDocumentEvidence: await readDocumentEvidence(identity, packet, acquisition) }
    },
  }
}
