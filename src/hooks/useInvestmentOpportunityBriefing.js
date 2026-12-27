import { useEffect, useState } from 'react'
import { buildInvestmentOpportunityBriefing, DATED_RESEARCH_PRICE_MAX_AGE_MS, researchEvidenceTimeBounds } from '../../lib/discovery/investmentOpportunityBriefing.js'
import { useMarketSession } from '../state/marketSessionState.js'
import { LONG_TERM_QUOTE_AGE_MS } from '../../lib/intelligence/longTermPortfolioPricing.js'

export function useInvestmentEvidenceClock({ results, discovery, quotes, receivedAt = 0 }) {
  const [checkedAt, setCheckedAt] = useState(Date.now)
  const now = Math.max(checkedAt, Number.isFinite(receivedAt) ? receivedAt : 0)
  useEffect(() => {
    const boundaries = [...Object.values(results ?? {}).flatMap(page => (page?.candidates ?? []).flatMap(candidate => {
      const bounds = researchEvidenceTimeBounds(candidate, page)
      return bounds ? [bounds.availableAt, bounds.expiresAt] : []
    })),
      ...(discovery?.companyComparison?.companies ?? []).map(company => Date.parse(company.marginOfSafety?.expiresAt)),
      ...(discovery?.qualified ?? []).flatMap(candidate => [Date.parse(candidate.summary?.price?.expiresAt), Date.parse(candidate.proposedPlan?.quoteExpiresAt)]),
      ...(quotes ?? []).flatMap(quote => [LONG_TERM_QUOTE_AGE_MS, DATED_RESEARCH_PRICE_MAX_AGE_MS + 1]
        .map(limit => Date.parse(quote.provenance?.observedAt) + limit))]
    // Compare with the time used for this render. If a boundary passed before
    // the effect ran, schedule an immediate recheck rather than skip it.
    const earliest = Math.min(...boundaries.filter(boundary => boundary > now))
    if (!Number.isFinite(earliest)) return
    const timer = setTimeout(() => setCheckedAt(Date.now()), Math.min(2_147_483_647, Math.max(1, earliest - Date.now())))
    return () => clearTimeout(timer)
  }, [results, discovery, quotes, now])
  return now
}

export function useInvestmentOpportunityBriefing({ results, changes, discovery, evaluatedQuotes, receivedAt = 0 }) {
  const marketSession = useMarketSession()
  const quotes = [...(marketSession?.readWatchlist?.()?.quotes ?? []).filter(quote => !evaluatedQuotes?.some(item => item.symbol === quote.symbol)),
    ...evaluatedQuotes ?? []]
  const disclosures = marketSession?.readComparisonDisclosures?.()
  const now = useInvestmentEvidenceClock({ results, discovery, quotes, receivedAt })
  return buildInvestmentOpportunityBriefing({ results, changes, discovery, quotes, disclosures, now })
}
