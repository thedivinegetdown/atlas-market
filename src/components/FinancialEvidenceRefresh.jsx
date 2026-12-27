import { useState } from 'react'
import { FINANCIAL_REVALIDATION_SYMBOLS, isCurrentFinancialReceipt } from '../../lib/discovery/financialRevalidationContract.js'
import { selectPriceableResearch, selectScreenedResearch } from '../../lib/discovery/investmentOpportunityBriefing.js'
import { useInvestmentEvidenceClock } from '../hooks/useInvestmentOpportunityBriefing.js'

const MESSAGES = {
  ALREADY_VERIFIED_UNQUALIFIED: 'Current SEC verification is available. Valuation remains withheld on this evidence.',
  ALREADY_CURRENT: 'Financial evidence already qualifies. No SEC capacity was reserved.',
  VERIFIED_RECALCULATED: 'Financial evidence verified and valuation recalculated.',
  VERIFIED_UNCHANGED: 'The filing and financial facts match the prior verification. Valuation remains qualified.',
  VERIFIED_VALUATION_WITHHELD: 'SEC sources verified. Valuation remains withheld because the financial evidence does not qualify.',
  DISCOVERY_EVIDENCE_UNAVAILABLE: 'The saved discovery evidence is unavailable.',
  SEC_APPROVAL_REQUIRED: 'The existing SEC research authorization is unavailable or expired.',
  SEC_BUDGET_UNAVAILABLE: 'Shared SEC capacity is exhausted or cooling down. Check again when capacity is available.',
  DISCOVERY_IN_PROGRESS: 'Weekly discovery has priority while it is in progress.',
  REFRESH_IN_PROGRESS: 'A financial recheck or discovery request already holds the shared SEC slot.',
  SEC_RATE_LIMITED: 'SEC limited this recheck. The shared cooldown is active.',
  CONTRADICTORY_FILING_EVIDENCE: 'The returned filing history conflicts with the prior verification. The conflicting result was withheld.',
  SEC_EVIDENCE_UNAVAILABLE: 'The SEC evidence could not be verified. Prior evidence remains available.',
  RECEIPT_NOT_SAVED: 'The verification receipt could not be saved.',
  UNSUPPORTED_ISSUER: 'This issuer is not supported for a financial recheck.',
}

export function FinancialEvidenceRefresh({ durable, results, symbol }) {
  const [selected, setSelected] = useState(FINANCIAL_REVALIDATION_SYMBOLS[0])
  const [feedback, setFeedback] = useState(null)
  const issuer = symbol ?? selected
  const now = useInvestmentEvidenceClock({ results })
  if (!FINANCIAL_REVALIDATION_SYMBOLS.includes(issuer) || !durable.server?.financialRevalidation) return null
  const current = selectPriceableResearch(results, now).some(({ candidate }) => candidate.symbol === issuer)
  const selectedEvidence = selectScreenedResearch(results, now).find(({ candidate }) => candidate.symbol === issuer)?.candidate
  const verified = isCurrentFinancialReceipt(selectedEvidence, now)
  const authorized = durable.server.runnerAuthorized === true
  const result = feedback?.symbol === issuer ? feedback : null
  async function refresh() {
    const response = await durable.control('revalidate-financial-evidence', { symbol: issuer })
    setFeedback(response?.revalidation ?? null)
  }
  return <section className="financial-screen-evidence" aria-label="Individual financial evidence recheck">
    {!symbol ? <label>Issuer for financial recheck <select value={issuer} onChange={event => setSelected(event.target.value)}>
      {FINANCIAL_REVALIDATION_SYMBOLS.map(ticker => <option key={ticker}>{ticker}</option>)}
    </select></label> : null}
    <button type="button" disabled={durable.busy || current || verified || !authorized} onClick={refresh}>Refresh financial evidence</button>
    <p>{current ? 'Financial evidence already qualifies.' : verified ? MESSAGES.ALREADY_VERIFIED_UNQUALIFIED : authorized
      ? 'Recheck this issuer’s SEC filings and financial facts. Up to two shared SEC requests, zero quotes.'
      : 'An active shared SEC research authorization is required.'}</p>
    {result ? <p role="status">{MESSAGES[result.status]} {result.reservedSecRequests} SEC requests reserved.</p> : null}
    {durable.error ? <p role="alert">{durable.error}</p> : null}
  </section>
}
