import { useEffect, useState } from 'react'
import { buildInvestmentOpportunityBriefing } from '../../lib/discovery/investmentOpportunityBriefing.js'
import { useMarketSession } from '../state/marketSessionState.js'
import { LONG_TERM_QUOTE_AGE_MS } from '../../lib/intelligence/longTermPortfolioPricing.js'

export function useInvestmentOpportunityBriefing({ results, changes, discovery, receivedAt = 0 }) {
  const [checkedAt, setCheckedAt] = useState(Date.now)
  const marketSession = useMarketSession()
  const quotes = marketSession?.readWatchlist?.()?.quotes
  const disclosures = marketSession?.readComparisonDisclosures?.()
  const now = Math.max(checkedAt, receivedAt)
  useEffect(() => {
    const deadlines = [...Object.values(results ?? {}).flatMap(page => (page?.candidates ?? []).map(candidate => Date.parse(candidate.expiresAt))),
      ...(discovery?.companyComparison?.companies ?? []).map(company => Date.parse(company.marginOfSafety?.expiresAt)),
      ...(discovery?.qualified ?? []).flatMap(candidate => [Date.parse(candidate.summary?.price?.expiresAt), Date.parse(candidate.proposedPlan?.quoteExpiresAt)]),
      ...(quotes ?? []).map(quote => Date.parse(quote.provenance?.observedAt) + LONG_TERM_QUOTE_AGE_MS)]
    const earliest = Math.min(...deadlines.filter(deadline => deadline > Date.now()))
    if (!Number.isFinite(earliest)) return
    const timer = setTimeout(() => setCheckedAt(Date.now()), Math.min(2_147_483_647, Math.max(1, earliest - Date.now() + 1)))
    return () => clearTimeout(timer)
  }, [results, discovery, quotes, checkedAt])
  return buildInvestmentOpportunityBriefing({ results, changes, discovery, quotes, disclosures, now })
}
