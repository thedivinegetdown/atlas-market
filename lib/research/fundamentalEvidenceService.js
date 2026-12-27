import { FUNDAMENTAL_SUPPORT_STATES, getFundamentalResearchIdentity } from './fundamentalIssuerRegistry.js'
import { buildFundamentalEvidencePacket } from './fundamentalEvidencePacket.js'
import { createSecEdgarClient } from './secEdgarClient.js'
import { buildFilingDocumentEvidence } from './filingDocumentEvidence.js'
import { broadMarketProfile, getBroadMarketIdentity, getInvestmentAdvisoryIdentity } from './broadMarketUniverse.js'
import { getInvestmentResearchSuitability } from './investmentResearchSuitability.js'
import { getOperatingValuationAssumptions, getValuationAssumptions } from './valuationAssumptions.js'
import { buildValuationAnalysis } from './valuationEngine.js'
import { assessOperatingValuationEvidence, REVIEWED_EARNINGS_METHOD } from './operatingBusinessValuation.js'

export function createFundamentalEvidenceService({ secClient = createSecEdgarClient(), clock = () => new Date().toISOString(), operatingValuationProfile = getOperatingValuationAssumptions } = {}) {
  async function readPacket(symbol) {
    const normalized = String(symbol ?? '').trim().toUpperCase()
    const identity = getFundamentalResearchIdentity(normalized)
    if (!identity) return { identity: null, acquisition: {}, packet: buildFundamentalEvidencePacket({ symbol: normalized, identity: null, acquisition: {}, generatedAt: clock() }) }
    const acquisition = await secClient.readIssuer(identity)
    return { identity, acquisition, packet: buildFundamentalEvidencePacket({ symbol: normalized, identity, acquisition, generatedAt: clock() }) }
  }

  async function readDocumentEvidence(identity, packet, acquisition, filing = packet.filings?.latest10K ?? null) {
    if (identity?.supportState === FUNDAMENTAL_SUPPORT_STATES.ANNUAL_RESEARCH_SUPPORTED) return null
    const rateLimited = [acquisition?.submissions, acquisition?.companyFacts]
      .some((result) => ['sec_rate_limited', 'sec_rate_limited_without_retry'].includes(result?.code))
    if (rateLimited) return buildFilingDocumentEvidence({ identity, filing, documentResult: { ok: false, code: 'sec_rate_limited_without_retry' } })
    if (!packet.identity?.valid) return buildFilingDocumentEvidence({ identity, filing, documentResult: { ok: false, code: 'sec_filing_identity_invalid' } })
    if (!filing || typeof secClient.readFilingDocument !== 'function') {
      return buildFilingDocumentEvidence({ identity, filing, documentResult: { ok: false, code: filing ? 'sec_filing_transport_unavailable' : 'sec_filing_unavailable' } })
    }
    const documentResult = await secClient.readFilingDocument(identity, filing)
    return buildFilingDocumentEvidence({ identity, filing, documentResult, submissionEvidence: acquisition.submissions })
  }

  return {
    async readScreeningPacket(symbol, { verifySources = false } = {}) {
      const identity = getBroadMarketIdentity(symbol)
      if (!identity || identity.screeningBlocked) return { packet: null, profile: 'UNCLASSIFIED', issues: ['screening_identity_restricted'] }
      const acquisition = verifySources ? await secClient.readIssuer(identity, { includeSourceDigest: true }) : await secClient.readIssuer(identity)
      const submissions = acquisition.submissions?.data
      const tickerIndex = Array.isArray(submissions?.tickers) ? submissions.tickers.indexOf(identity.tickers[0]) : -1
      // Bind the listing as well as the issuer. Foreign filing structures need
      // independently validated reporting profiles before they can be compared.
      const exchangeMatches = tickerIndex >= 0 && Array.isArray(submissions.exchanges) && submissions.exchanges[tickerIndex] === identity.exchange
      const packet = buildFundamentalEvidencePacket({ symbol: identity.tickers[0], identity, acquisition, generatedAt: clock(), screeningOnly: true })
      if (packet.identity.valid && !exchangeMatches) return { packet: null, profile: 'UNCLASSIFIED', issues: ['sec_listing_identity_mismatch'] }
      let valuation = null
      let valuationEligibility = null
      const profile = packet.identity.valid ? broadMarketProfile(submissions?.sic) : 'UNCLASSIFIED'
      const registered = getFundamentalResearchIdentity(symbol)
      if (packet.identity.valid && registered && getInvestmentResearchSuitability(symbol).companyDecisionModel) {
        const valuationPacket = buildFundamentalEvidencePacket({ symbol, identity: registered, acquisition, generatedAt: clock() })
        valuation = buildValuationAnalysis({ packet: valuationPacket, assumptions: getValuationAssumptions(symbol) })
      } else if (packet.identity.valid && profile === 'OPERATING_COMPANY') {
        const researchPacket = buildFundamentalEvidencePacket({ symbol, identity, acquisition, generatedAt: clock(), valuationResearchOnly: true })
        const assumptions = operatingValuationProfile(symbol)
        if (assumptions && String(submissions.sic) === assumptions.sic) {
          valuation = buildValuationAnalysis({ packet: researchPacket, assumptions })
          valuationEligibility = valuation.eligibility ?? null
          if (assumptions.method === REVIEWED_EARNINGS_METHOD && valuation.status !== 'AVAILABLE') {
            const evidence = assessOperatingValuationEvidence({ packet: researchPacket })
            valuationEligibility = { ...evidence,
              classification: [evidence.classification, valuationEligibility?.classification].includes('SPECIALIZED_METHODOLOGY_REQUIRED')
                ? 'SPECIALIZED_METHODOLOGY_REQUIRED' : 'INSUFFICIENT_EVIDENCE',
              issues: [...new Set([...evidence.issues, ...(valuation.issues ?? [])])],
            }
          }
        } else {
          valuationEligibility = assessOperatingValuationEvidence({ packet: researchPacket })
        }
      }
      return { packet, valuation, valuationEligibility, profile,
        sic: packet.identity.valid ? String(submissions?.sic ?? '') : null, issues: packet.issues,
        ...(verifySources ? { sources: Object.fromEntries(Object.entries(acquisition).map(([kind, result]) => [kind, {
          sourceUrl: result.sourceUrl, retrievedAt: result.retrievedAt, digest: result.sourceDigest,
        }])) } : {}) }
    },
    async read(symbol) {
      return (await readPacket(symbol)).packet
    },
    async readAnnualFilingEvidence(symbol) {
      const { identity, acquisition, packet } = await readPacket(symbol)
      return readDocumentEvidence(identity, packet, acquisition)
    },
    async readInvestmentAdvisoryEvidence(symbol) {
      if (getFundamentalResearchIdentity(symbol)) {
        const { identity, acquisition, packet } = await readPacket(symbol)
        return { fundamentalEvidence: packet, filingDocumentEvidence: await readDocumentEvidence(identity, packet, acquisition) }
      }
      const identity = getInvestmentAdvisoryIdentity(symbol)
      const assumptions = operatingValuationProfile(symbol)
      if (!identity || !assumptions) return { fundamentalEvidence: null, filingDocumentEvidence: null }
      const acquisition = await secClient.readIssuer(identity)
      const submission = acquisition.submissions?.data
      const index = Array.isArray(submission?.tickers) ? submission.tickers.indexOf(identity.tickers[0]) : -1
      if (index < 0 || submission.exchanges?.[index] !== identity.exchange || String(submission.sic) !== assumptions.sic
        || broadMarketProfile(submission.sic) !== 'OPERATING_COMPANY') return { fundamentalEvidence: null, filingDocumentEvidence: null }
      const packet = buildFundamentalEvidencePacket({ symbol, identity, acquisition, generatedAt: clock(), valuationResearchOnly: true })
      return { fundamentalEvidence: packet, filingDocumentEvidence: await readDocumentEvidence(identity, packet, acquisition) }
    },
    async readResearchEvidence(symbol, { includeQuarterly = false } = {}) {
      const { identity, acquisition, packet } = await readPacket(symbol)
      const filingDocumentEvidence = await readDocumentEvidence(identity, packet, acquisition)
      const result = { fundamentalEvidence: packet, filingDocumentEvidence }
      if (!includeQuarterly) return result
      // Supplementary quarterly text is acquired only on the filing research path.
      // Stop on unavailable annual evidence rather than retry a failed provider.
      const quarterlyFiling = packet.filings?.latest10Q ?? null
      const quarterlyFilingDocumentEvidence = filingDocumentEvidence?.status === 'AVAILABLE' && quarterlyFiling
        ? await readDocumentEvidence(identity, packet, acquisition, quarterlyFiling) : null
      return { ...result, quarterlyFilingDocumentEvidence }
    },
  }
}
