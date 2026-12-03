import { getLongTermAccountExpiry, validateAccountContext, validatePrice } from '../intelligence/longTermDecisionIntelligence.js'
import { getFundResearchEvidence, VTI_IDENTITY } from '../research/fundEvidenceRegistry.js'
import { readPricedHolding } from '../intelligence/longTermPortfolioPricing.js'
import { LONG_TERM_ACTION_POLICY } from '../intelligence/longTermActionPolicy.js'

const NOT_AVAILABLE = Object.freeze({ status: 'UNAVAILABLE', cashUsd: null, totalMarkedValueUsd: null, holdings: [], downsideScenarios: [],
  accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' })
const HOLDINGS_DECLINES_PERCENT = [10, 20, 30]

export function buildLongTermPortfolioOverview({ snapshot, candidates, fundDecision, generatedAt }) {
  if (!validateAccountContext(snapshot, generatedAt)) return NOT_AVAILABLE
  if (snapshot.holdings.some((row) => typeof row?.symbol !== 'string' || !row.symbol || !Number.isFinite(row.quantity) || row.quantity <= 0)
    || new Set(snapshot.holdings.map(({ symbol }) => symbol)).size !== snapshot.holdings.length) return NOT_AVAILABLE
  const quotes = new Map(candidates.filter(({ symbol, priceEvidence }) => validatePrice(symbol, priceEvidence, generatedAt))
    .map(({ symbol, priceEvidence, decision }) => [symbol, { value: priceEvidence.price,
      source: priceEvidence.provenance.provider, asOf: priceEvidence.provenance.asOf, expiresAt: decision?.price?.expiresAt }]))
  const fund = getFundResearchEvidence(VTI_IDENTITY.symbol, generatedAt)
  for (const { symbol } of snapshot.holdings) {
    if (quotes.has(symbol) || symbol === VTI_IDENTITY.symbol) continue
    const position = [fundDecision, ...candidates.map(({ decision }) => decision)]
      .map((decision) => readPricedHolding(decision?.portfolioPricing, symbol)).find(Boolean)
    if (position) quotes.set(symbol, { ...position.mark, expiresAt: position.expiresAt })
  }
  const companion = candidates.map(({ decision }) => readPricedHolding(decision?.portfolioPricing, VTI_IDENTITY.symbol)).find(Boolean)
  const fundMark = fundDecision?.price ?? (companion ? { ...companion.mark, expiresAt: companion.expiresAt } : null)
  if (fundMark?.symbol === VTI_IDENTITY.symbol && fundMark.currency === VTI_IDENTITY.currency && fundMark.mic === VTI_IDENTITY.mic
    && fundMark.dataStatus === 'LIVE' && !!fundMark.source && Number.isFinite(fundMark.value) && fundMark.value > 0
    && Date.parse(fundMark.asOf) <= Date.parse(generatedAt) && Date.parse(generatedAt) <= Date.parse(fundMark.expiresAt)) {
    quotes.set(VTI_IDENTITY.symbol, { value: fundMark.value, source: fundMark.source, asOf: fundMark.asOf, expiresAt: fundMark.expiresAt })
  }
  const cashUsd = Number.isFinite(snapshot.cashUsd) && snapshot.cashUsd >= 0 ? snapshot.cashUsd : null
  const holdings = snapshot.holdings.map(({ symbol, quantity }) => {
    const mark = quotes.get(symbol)
    const value = mark && Date.parse(generatedAt) <= Date.parse(mark.expiresAt) ? mark.value * quantity : null
    return { symbol, quantity, mark: mark ?? null, valueUsd: Number.isFinite(value) ? value : null }
  })
  const complete = cashUsd != null && holdings.every(({ valueUsd }) => valueUsd != null)
  const holdingsValueUsd = complete ? holdings.reduce((sum, position) => sum + position.valueUsd, 0) : null
  const total = complete ? holdingsValueUsd + cashUsd : null
  const totalMarkedValueUsd = Number.isFinite(total) ? total : null
  const downsideScenarios = totalMarkedValueUsd > 0 && holdings.length ? HOLDINGS_DECLINES_PERCENT.map((holdingsDeclinePercent) => {
    const lossUsd = holdingsValueUsd * (holdingsDeclinePercent / 100)
    return { holdingsDeclinePercent, lossUsd, accountDeclinePercent: lossUsd / totalMarkedValueUsd * 100,
      scenarioValueUsd: totalMarkedValueUsd - lossUsd }
  }) : []
  const fundHolding = holdings.find(({ symbol }) => symbol === VTI_IDENTITY.symbol)
  const canUseDisclosures = totalMarkedValueUsd > 0 && fundHolding?.valueUsd > 0
    && ['RECENT', 'AGING'].includes(fund.holdingsFreshness.status)
  const disclosed = canUseDisclosures ? new Map(fund.holdings.holdings.map((position) => [position.symbol, position.weightPercent])) : new Map()
  const exposure = holdings.flatMap(({ symbol, valueUsd }) => {
    if (!disclosed.has(symbol)) return []
    const indirect = fundHolding.valueUsd * disclosed.get(symbol) / 100
    return [{ symbol, throughVtiPercent: indirect / totalMarkedValueUsd * 100,
      minimumCombinedPercent: (valueUsd + indirect) / totalMarkedValueUsd * 100 }]
  })
  const cashPercent = totalMarkedValueUsd > 0 ? cashUsd / totalMarkedValueUsd * 100 : null
  const cashTrancheCapUsd = cashUsd == null ? null : Math.floor(100 * Math.min(LONG_TERM_ACTION_POLICY.maximumInitialTrancheUsd,
    cashUsd * LONG_TERM_ACTION_POLICY.maximumCashTranchePercent / 100)) / 100
  const positions = holdings.map((holding) => ({ ...holding, directAllocationPercent: totalMarkedValueUsd > 0 ? holding.valueUsd / totalMarkedValueUsd * 100 : null }))
  const concentratedCompanyHoldings = positions.filter((holding) => holding.symbol !== VTI_IDENTITY.symbol
    && holding.directAllocationPercent > LONG_TERM_ACTION_POLICY.maximumSingleIssuerAllocationPercent).map(({ symbol }) => symbol)
  return { status: totalMarkedValueUsd == null ? 'PARTIAL' : 'MARKED', asOfDate: snapshot.asOfDate, cashUsd, totalMarkedValueUsd,
    snapshotExpiresAt: getLongTermAccountExpiry(snapshot),
    accountId: NOT_AVAILABLE.accountId, decisionDomain: NOT_AVAILABLE.decisionDomain, ownerReported: true,
    holdings: positions, cashPercent, cashTrancheCapUsd, concentratedCompanyHoldings, downsideScenarios,
    directCompanyLimitPercent: LONG_TERM_ACTION_POLICY.maximumSingleIssuerAllocationPercent,
    vtiLookThrough: exposure.length ? { coverage: fund.holdings.coverage, asOfDate: fund.holdings.asOfDate,
      sourceUrl: fund.holdings.sourceUrl, freshness: fund.holdingsFreshness.status,
      expiresAt: fund.holdingsFreshness.usableThrough, lowerBound: true, exposure } : null }
}
