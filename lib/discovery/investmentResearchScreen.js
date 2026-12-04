import { FUND_RESEARCH_SYMBOLS, getFundResearchEvidence } from '../research/fundEvidenceRegistry.js'
import { FUNDAMENTAL_ISSUERS, getFundamentalResearchIdentity } from '../research/fundamentalIssuerRegistry.js'
import { getInvestmentResearchSuitability } from '../research/investmentResearchSuitability.js'

export const RESEARCH_SCREEN_BATCH_SIZE = 2
export const RESEARCH_SCREEN_SYMBOLS = Object.freeze([
  ...FUNDAMENTAL_ISSUERS.filter(({ symbol }) => getFundamentalResearchIdentity(symbol)).map(({ symbol }) => symbol),
  ...FUND_RESEARCH_SYMBOLS,
])

const INDUSTRIAL_PROFILES = new Set(['OPERATING_COMPANY', 'CAPITAL_INTENSIVE', 'HISTORICAL_EARNINGS'])
const SEC_PAUSE_ISSUES = new Set(['sec_rate_limited', 'sec_rate_limited_without_retry', 'sec_timeout'])
const MINIMUM_SCREEN_PAUSE_SECONDS = 60
const ANNUAL_OPERATING_METRICS = ['revenue', 'operatingIncome', 'operatingCashFlow', 'capitalExpenditure']

function datedObservation(observation, unit) {
  if (!Number.isFinite(observation?.value) || observation.unit !== unit || !observation.end || !observation.sourceUrl) return null
  const { value, start, end, sourceUrl } = observation
  return { value, unit, start: start ?? null, end, sourceUrl }
}

function matchesAnnualFiling(observation, filing, start) {
  return Number.isFinite(observation?.value) && Boolean(start)
    && observation.start === start && observation.end === filing.reportDate
    && observation.accessionNumber === filing.accessionNumber && observation.sourceUrl === filing.sourceUrl
}

function companyScreen(symbol, packet) {
  const issuer = getFundamentalResearchIdentity(symbol)
  const suitability = getInvestmentResearchSuitability(symbol)
  const bound = packet?.identity?.valid === true && packet.symbol === symbol && packet.issuer?.cik === issuer.cik
  const filing = bound ? packet.filings?.latest20F ?? packet.filings?.latest10K : null
  const freshFiling = Boolean(filing?.sourceUrl && filing.accessionNumber && filing.reportDate && packet.freshness?.status === 'FRESH')
  const annualStart = packet?.metrics?.revenue?.periods?.annual?.start
  // Filing research has its own scope. Overall packet completeness still gates investment decisions.
  const current = freshFiling && ['AVAILABLE', 'DEGRADED'].includes(packet.status)
    && ANNUAL_OPERATING_METRICS.every((key) => {
      const observation = packet.metrics?.[key]?.periods?.annual
      return observation?.unit === 'USD' && matchesAnnualFiling(observation, filing, annualStart)
    })
  const canScreenFinancialQuality = current && INDUSTRIAL_PROFILES.has(suitability.profile)
  const growth = packet?.growth?.revenue
  const { latest, prior } = growth?.derivation?.inputs ?? {}
  const annualRatio = (observation) => matchesAnnualFiling(observation, filing, annualStart) ? datedObservation(observation, 'percent') : null
  const metrics = canScreenFinancialQuality ? {
    operatingMargin: annualRatio(packet.ratios?.operatingMargin),
    freeCashFlowMargin: annualRatio(packet.ratios?.freeCashFlowMargin),
    revenueGrowth: prior?.unit === 'USD' && prior.sourceUrl && latest?.unit === 'USD' && matchesAnnualFiling(latest, filing, annualStart)
      ? datedObservation({ ...growth, end: latest.end, start: latest.start, sourceUrl: latest.sourceUrl }, 'percent') : null,
    debtToEquity: datedObservation(packet.ratios?.debtToEquity, 'ratio'),
  } : null
  const aligned = metrics && Object.values(metrics).every(Boolean)
  const quality = !canScreenFinancialQuality ? 'NOT_ASSESSED' : !aligned ? 'INSUFFICIENT_EVIDENCE'
    : metrics.operatingMargin.value > 0 && metrics.freeCashFlowMargin.value > 0 && metrics.revenueGrowth.value > 0
      && metrics.debtToEquity.value >= 0 && metrics.debtToEquity.value <= 2 ? 'MEETS_INITIAL_CRITERIA' : 'MISSES_INITIAL_CRITERIA'
  const reasons = []
  if (!bound) reasons.push('Verified issuer identity and SEC evidence are required.')
  else if (!freshFiling) reasons.push('Fresh annual filing evidence is required.')
  else if (!current) reasons.push('Aligned annual revenue, operating income and cash flows from the latest filing are required.')
  else if (!canScreenFinancialQuality) reasons.push(suitability.evidence)
  else if (!aligned) {
    if (!metrics.debtToEquity) reasons.push('Total debt-to-equity is unavailable without complete, aligned debt and equity evidence.')
    if (!metrics.operatingMargin || !metrics.freeCashFlowMargin || !metrics.revenueGrowth) {
      reasons.push('Comparable margins and revenue growth from the latest annual filing are required.')
    }
  }

  return { symbol, issuer: issuer.issuer, suitability, stage: current ? 'RESEARCH_QUALIFIED' : 'SCREENED', quality, metrics, reasons,
    sourceUrl: filing?.sourceUrl ?? issuer.identityEvidence.sourceUrl, asOf: filing?.reportDate ?? null,
    retrievedAt: bound ? packet.retrievedAt : null, freshness: bound ? packet.freshness?.status ?? 'UNKNOWN' : 'UNKNOWN' }
}

function fundScreen(symbol, now) {
  const fund = getFundResearchEvidence(symbol, now)
  const current = [fund.feeFreshness, fund.holdingsFreshness].every(({ status }) => ['RECENT', 'AGING'].includes(status))
  return { symbol, issuer: fund.identity.issuer, suitability: getInvestmentResearchSuitability(symbol),
    stage: current ? 'RESEARCH_QUALIFIED' : 'SCREENED',
    quality: 'NOT_ASSESSED', metrics: null, reasons: current ? [] : ['The fund fee or holdings snapshot needs review.'],
    sourceUrl: fund.identity.filingSource, asOf: fund.holdings.asOfDate, retrievedAt: null, freshness: fund.holdingsFreshness.status,
    fund: { index: fund.indexName, indexSourceUrl: fund.indexSourceUrl, expensePercent: fund.expensePercent,
      feeSourceUrl: fund.feeSourceUrl, holdingsSourceUrl: fund.holdings.sourceUrl, holdingsCoverage: fund.holdings.coverage,
      disclosedWeightPercent: fund.shownWeightPercent } }
}

export async function screenInvestmentResearch({ offset, fundamentalService, now }) {
  const batch = RESEARCH_SCREEN_SYMBOLS.slice(offset, offset + RESEARCH_SCREEN_BATCH_SIZE)
  const candidates = []
  let pause = null
  for (const symbol of batch) {
    if (FUND_RESEARCH_SYMBOLS.includes(symbol)) {
      candidates.push(fundScreen(symbol, now))
      continue
    }
    const packet = await fundamentalService.read(symbol)
    if (packet?.issues?.some((issue) => SEC_PAUSE_ISSUES.has(issue))) {
      pause = { pausedSymbol: symbol, retryAfterSeconds: Math.max(MINIMUM_SCREEN_PAUSE_SECONDS, packet.retryAfterSeconds ?? 0) }
      break
    }
    candidates.push(companyScreen(symbol, packet))
  }

  const following = offset + candidates.length
  return { candidates, offset, status: pause ? 'PROVIDER_PAUSED' : 'COMPLETE', ...pause,
    nextOffset: following < RESEARCH_SCREEN_SYMBOLS.length ? following : null,
    universeSize: RESEARCH_SCREEN_SYMBOLS.length, maxCandidatesPerRequest: RESEARCH_SCREEN_BATCH_SIZE,
    boundaries: { researchOnly: true, ranked: false, recommendationAuthority: false, governedTradingAuthority: false, liveBrokerExecution: 'NEVER' } }
}
