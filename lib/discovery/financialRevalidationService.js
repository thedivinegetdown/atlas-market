import { createHash } from 'node:crypto'
import { createFundamentalEvidenceService } from '../research/fundamentalEvidenceService.js'
import { createSecEdgarClient, SEC_EDGAR_BASE_URL } from '../research/secEdgarClient.js'
import { getBroadMarketIdentity } from '../research/broadMarketUniverse.js'
import { createLongTermMonitoringProviderBudget, recordLongTermSecCooldown } from '../research/longTermMonitoringProviderBudget.js'
import { buildBroadResearchCandidate } from './investmentResearchScreen.js'
import { selectScreenedResearch } from './investmentOpportunityBriefing.js'
import { FINANCIAL_REVALIDATION_BOUNDARIES, FINANCIAL_REVALIDATION_SYMBOLS, FINANCIAL_REVALIDATION_UNIVERSE,
  isCurrentFinancialReceipt, revalidationModel, withFinancialRevalidation } from './financialRevalidationContract.js'
import { FINANCIAL_VERIFICATION_VERSION } from './financialRevalidationRepository.js'

const MAX_SEC_REQUESTS = 2
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const modelFingerprint = symbol => fingerprint(revalidationModel(symbol))

export async function readFinancialRevalidation(store, scope) {
  const receipts = await store.list(scope)
  const candidates = receipts.flatMap(receipt => {
    const identity = getBroadMarketIdentity(receipt.symbol)
    const candidate = receipt.evidence
    if (receipt.version !== FINANCIAL_VERIFICATION_VERSION || !identity || receipt.cik !== identity.cik
      || candidate?.symbol !== receipt.symbol || candidate.cik !== receipt.cik || candidate.expiresAt !== receipt.expiresAt
      || !Number.isFinite(Date.parse(receipt.verifiedAt)) || !Number.isFinite(Date.parse(receipt.expiresAt))) return []
    return [{ ...candidate, revalidation: {
      verifiedAt: receipt.verifiedAt, expiresAt: receipt.expiresAt, annual: receipt.annual, quarterly: receipt.quarterly,
      status: receipt.status, modelCurrent: modelFingerprint(receipt.symbol) === receipt.modelFingerprint,
    } }]
  })
  return { universe: FINANCIAL_REVALIDATION_UNIVERSE, candidates, boundaries: FINANCIAL_REVALIDATION_BOUNDARIES }
}

function supportedFiling(filing, family, cik, now) {
  const { accessionNumber, form, reportDate, filed, sourceUrl } = filing ?? {}
  if (!/^\d{10}-\d{2}-\d{6}$/.test(accessionNumber ?? '') || ![family, family + '/A'].includes(form)
    || !(Date.parse(reportDate) <= Date.parse(filed) && Date.parse(filed) <= Date.parse(now))
    || !sourceUrl?.startsWith('https://www.sec.gov/Archives/edgar/data/' + Number(cik) + '/' + accessionNumber.replaceAll('-', '') + '/')) return null
  return { accessionNumber, form, reportDate, filed, sourceUrl }
}

function verifiedSources(evidence, cik, now) {
  const sources = evidence.sources ?? {}
  const expected = { submissions: '/submissions/CIK' + cik + '.json', companyFacts: '/api/xbrl/companyfacts/CIK' + cik + '.json' }
  return Object.entries(expected).every(([key, path]) => {
    const source = sources[key]
    return source?.sourceUrl === SEC_EDGAR_BASE_URL + path && /^[a-f0-9]{64}$/.test(source.digest ?? '')
      && Date.parse(source.retrievedAt) <= Date.parse(now)
      && source.retrievedAt === evidence.packet?.sourceRetrievalTimes?.[key]
  })
}

function filingRegressed(current, previous) {
  return previous && (!current || current.reportDate < previous.reportDate
    || (current.reportDate === previous.reportDate && current.filed < previous.filed))
}

function reusableVerification(results, overlay, symbol, now) {
  const at = Date.parse(now)
  const entry = selectScreenedResearch(withFinancialRevalidation(results, overlay), at).find(row => row.candidate.symbol === symbol)
  if (entry?.current && entry.candidate.stage === 'RESEARCH_QUALIFIED'
    && entry.candidate.valuationStatus === 'VALUATION_QUALIFIED'
    && entry.candidate.valuationSummary?.assumptionProfileVersion === revalidationModel(symbol)?.version) return 'ALREADY_CURRENT'
  return isCurrentFinancialReceipt(entry?.candidate, at) ? 'ALREADY_VERIFIED_UNQUALIFIED' : null
}

export function createFinancialRevalidationService({ jobs, store, database, approval, clock, userAgent, fundamentalService,
  reserve = createLongTermMonitoringProviderBudget({ database, allowance: approval?.providerAllowance }),
  recordCooldown = seconds => recordLongTermSecCooldown(database, seconds) }) {
  return async ({ scope, run, symbol }) => {
    const outcome = (status, reservedSecRequests = 0) => ({ status, symbol, reservedSecRequests, quoteRequests: 0 })
    if (!FINANCIAL_REVALIDATION_SYMBOLS.includes(symbol)) return outcome('UNSUPPORTED_ISSUER')
    const results = run?.cycle?.results
    if (!results) return outcome('DISCOVERY_EVIDENCE_UNAVAILABLE')
    const reused = reusableVerification(results, await readFinancialRevalidation(store, scope), symbol, clock())
    if (reused) return outcome(reused)
    const isAuthorized = () => approval && Date.parse(approval.expiresAt) > Date.parse(clock())
      && jobs.weeklyAuthorization(scope, run.runId, clock())
    if (!reserve || !await isAuthorized()) return outcome('SEC_APPROVAL_REQUIRED')
    if (run.status === 'running' || run.status === 'queued') return outcome('DISCOVERY_IN_PROGRESS')
    const gate = await jobs.acquireGate(clock())
    if (!gate) return outcome('REFRESH_IN_PROGRESS')
    let gateUntil
    try {
      const previous = await store.list(scope)
      const alreadyVerified = reusableVerification(results, await readFinancialRevalidation({ list: async () => previous }, scope), symbol, clock())
      if (alreadyVerified) return outcome(alreadyVerified)
      if (!await isAuthorized() || !await jobs.gateCurrent(gate, clock())) return outcome('SEC_APPROVAL_REQUIRED')
      const capacity = await reserve({ maxQuoteRequests: 0, maxSecRequests: MAX_SEC_REQUESTS })
      if (!capacity.allowed) return outcome('SEC_BUDGET_UNAVAILABLE')
      const reserved = MAX_SEC_REQUESTS

      // An expired packet needs both authoritative endpoints. A new client
      // prevents reuse of older in-process payloads in an explicit recheck.
      const financial = fundamentalService ?? createFundamentalEvidenceService({
        secClient: createSecEdgarClient({ userAgent, now: () => Date.parse(clock()) }), clock,
      })
      const evidence = await financial.readScreeningPacket(symbol, { verifySources: true })
      const verifiedAt = clock()
      const limited = evidence.issues?.some(issue => issue === 'sec_rate_limited' || issue === 'sec_rate_limited_without_retry')
      if (limited || evidence.issues?.includes('sec_timeout')) {
        const reported = evidence.packet?.retryAfterSeconds
        const seconds = Math.min(31_536_000, Math.max(60, Number.isSafeInteger(reported) ? reported : 0))
        gateUntil = new Date(Date.parse(verifiedAt) + seconds * 1000).toISOString()
        await recordCooldown(seconds)
        return outcome(limited ? 'SEC_RATE_LIMITED' : 'SEC_EVIDENCE_UNAVAILABLE', reserved)
      }
      if (!await isAuthorized() || !await jobs.gateCurrent(gate, verifiedAt)) return outcome('SEC_APPROVAL_REQUIRED', reserved)
      const cik = getBroadMarketIdentity(symbol).cik
      if (!evidence.packet?.identity?.valid || !verifiedSources(evidence, cik, verifiedAt)) return outcome('SEC_EVIDENCE_UNAVAILABLE', reserved)

      const annual = supportedFiling(evidence.packet.filings?.latest10K, '10-K', cik, verifiedAt)
      const rawQuarter = evidence.packet.filings?.latest10Q
      const quarterly = supportedFiling(rawQuarter, '10-Q', cik, verifiedAt)
      if (!annual || (rawQuarter && !quarterly)) return outcome('SEC_EVIDENCE_UNAVAILABLE', reserved)
      const prior = previous.find(row => row.symbol === symbol)
      if (filingRegressed(annual, prior?.annual) || filingRegressed(quarterly, prior?.quarterly)) return outcome('CONTRADICTORY_FILING_EVIDENCE', reserved)
      const candidate = { ...buildBroadResearchCandidate(symbol, evidence, verifiedAt), researchRoute: '/research/' + symbol + '?view=financial-screen' }
      if (!Number.isFinite(Date.parse(candidate.expiresAt)) || candidate.sourceUrl !== annual.sourceUrl) return outcome('SEC_EVIDENCE_UNAVAILABLE', reserved)

      const methodology = modelFingerprint(symbol)
      const identity = fingerprint({ cik, annual, quarterly, methodology,
        sourceDigests: [evidence.sources.submissions.digest, evidence.sources.companyFacts.digest] })
      const status = candidate.valuationStatus !== 'VALUATION_QUALIFIED' || !(Date.parse(candidate.expiresAt) > Date.parse(verifiedAt))
        ? 'VERIFIED_VALUATION_WITHHELD'
        : prior?.financialEvidenceId === identity ? 'VERIFIED_UNCHANGED' : 'VERIFIED_RECALCULATED'
      const receipt = { symbol, cik, annual, quarterly, modelFingerprint: methodology, financialEvidenceId: identity,
        verifiedAt, expiresAt: candidate.expiresAt, sources: evidence.sources, status, evidence: candidate }
      return outcome(await store.append(scope, receipt, gate) ? status : 'RECEIPT_NOT_SAVED', reserved)
    } finally {
      await jobs.releaseGate(gate, clock(), gateUntil)
    }
  }
}
