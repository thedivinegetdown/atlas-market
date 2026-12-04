import { getLongTermQuoteDeadline } from '../intelligence/longTermQuoteDeadline.js'
import { VTI_IDENTITY } from '../research/fundEvidenceRegistry.js'

function cents(value) {
  if (!Number.isFinite(value) || value < 0) return null
  const rounded = Math.round(value * 100)
  return Number.isSafeInteger(rounded) ? rounded : null
}

export function buildLongTermCapitalAlternatives({ overview, qualified, fundDecision, generatedAt }) {
  const now = Date.parse(generatedAt)
  const cash = cents(overview?.cashUsd)
  const accountDeadline = Date.parse(overview?.snapshotExpiresAt)
  if (!Number.isFinite(now) || !(cash > 0) || !(accountDeadline >= now) || overview.status !== 'MARKED'
    || overview.ownerReported !== true || overview.accountId !== 'fidelity-roth-ira' || overview.decisionDomain !== 'LONG_TERM_INVESTMENT') return null

  const proposals = qualified.filter(({ classification }) => classification === 'QUALIFIED').map(({ symbol, recommendation, proposedPlan }) => ({
    symbol, recommendation, plan: proposedPlan, deadline: Date.parse(proposedPlan?.quoteExpiresAt),
  }))
  if (fundDecision?.symbol === VTI_IDENTITY.symbol && fundDecision.recommendationEligibility === 'ELIGIBLE_FOR_HUMAN_REVIEW'
    && fundDecision.sizing?.status === 'OWNER_REPORTED_CONTEXT' && fundDecision.sizing.side === 'BUY') {
    proposals.push({ symbol: fundDecision.symbol, recommendation: fundDecision.recommendation, plan: fundDecision.sizing,
      deadline: getLongTermQuoteDeadline(fundDecision) })
  }

  const alternatives = proposals.flatMap(({ symbol, recommendation, plan, deadline }) => {
    const spend = cents(plan?.proposedAmountUsd)
    const quantity = plan?.proposedShareQuantity
    const limit = plan?.limitPriceUsd
    if (!['BUY', 'ADD'].includes(recommendation) || !Number.isFinite(deadline) || deadline < now || !(spend > 0 && spend <= cash)
      || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(limit) || limit <= 0
      || cents(quantity * limit) !== spend) return []
    return [{ symbol, recommendation, deadline, proposedAmountUsd: spend / 100, proposedShareQuantity: quantity,
      limitPriceUsd: limit, cashRemainingUsd: (cash - spend) / 100 }]
  })
  if (alternatives.length < 2 || new Set(alternatives.map(({ symbol }) => symbol)).size !== alternatives.length) return null
  const expiry = Math.min(accountDeadline, ...alternatives.map(({ deadline }) => deadline))
  return { availableCashUsd: cash / 100, asOfDate: overview.asOfDate, expiresAt: new Date(expiry).toISOString(),
    alternatives: alternatives.sort((left, right) => left.symbol.localeCompare(right.symbol))
      .map(({ deadline, ...alternative }) => ({ ...alternative, expiresAt: new Date(deadline).toISOString() })) }
}
