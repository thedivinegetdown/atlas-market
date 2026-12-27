import { getLongTermQuoteDeadline } from '../intelligence/longTermQuoteDeadline.js'
import { VTI_IDENTITY } from '../research/fundEvidenceRegistry.js'

function cents(value) {
  if (!Number.isFinite(value) || value < 0) return null
  const rounded = Math.round(value * 100)
  return Number.isSafeInteger(rounded) ? rounded : null
}

export function buildLongTermCapitalAlternatives({ overview, qualified, fundDecision, generatedAt }, { includeSingle = false } = {}) {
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
      limitPriceUsd: limit, cashRemainingUsd: (cash - spend) / 100,
      beforePercent: plan.beforeIssuerAllocationPercent ?? null, afterPercent: plan.afterIssuerAllocationPercent ?? null }]
  })
  if (alternatives.length < (includeSingle ? 1 : 2) || new Set(alternatives.map(({ symbol }) => symbol)).size !== alternatives.length) return null
  const expiry = Math.min(accountDeadline, ...alternatives.map(({ deadline }) => deadline))
  return { availableCashUsd: cash / 100, asOfDate: overview.asOfDate, expiresAt: new Date(expiry).toISOString(),
    alternatives: alternatives.sort((left, right) => left.symbol.localeCompare(right.symbol))
      .map(({ deadline, ...alternative }) => ({ ...alternative, expiresAt: new Date(Math.min(deadline, accountDeadline)).toISOString() })) }
}

export function buildWeeklyContributionReview({ overview, plans, discovery, fundDecision }) {
  const proposed = plans?.alternatives ?? []
  const vti = proposed.find(({ symbol }) => symbol === VTI_IDENTITY.symbol)
  const target = fundDecision?.fundAllocation?.targetPercent
  const current = fundDecision?.fundAllocation?.currentPercent
  // The only saved allocation target today is VTI. Company risk caps and rankings are not allocation targets.
  const selection = vti && Number.isFinite(target) && Number.isFinite(current) && current < target ? vti : null
  const exclusions = [
    ...discovery.blocked.map(({ symbol, blockers }) => ({ symbol, reason: blockers.map(({ reason }) => reason).join('; ') })),
    ...discovery.watch.map(({ symbol, summary }) => ({ symbol, reason: summary?.reasons?.[0] ?? 'The current investment review does not support adding.' })),
    ...discovery.holdingReviews.map(({ symbol, reasons }) => ({ symbol, reason: reasons[0] ?? 'The current review concerns an existing holding.' })),
    ...discovery.qualified.filter(({ symbol }) => !proposed.some(plan => plan.symbol === symbol))
      .map(({ symbol }) => ({ symbol, reason: 'Current evidence and sizing do not support a cash proposal.' })),
    ...(fundDecision && !vti ? [{ symbol: VTI_IDENTITY.symbol,
      reason: fundDecision.missingEvidence?.map(({ reason }) => reason).join('; ') || fundDecision.actionReasons?.[0] || 'A current VTI cash proposal is unavailable.' }] : []),
  ]
  const reason = selection ? `VTI is below your reviewed ${target}% target. The existing policy sized a contribution from reported cash.`
    : overview?.cashUsd === 0 ? 'No cash was reported for this review.'
      : overview?.status !== 'MARKED' ? 'A current Roth IRA snapshot and current prices for all holdings are required.'
        : proposed.length ? 'No eligible proposal matches a reviewed allocation target. Compare company alternatives independently or keep cash.'
          : 'The current evidence does not support a contribution proposal. Keeping cash is an option.'
  return { reason, selection, exclusions, risks: selection ? fundDecision.researchContext?.risks ?? [] : [],
    alternatives: proposed.filter(({ symbol }) => symbol !== selection?.symbol).map(plan => {
      const candidate = discovery.qualified.find(({ symbol }) => symbol === plan.symbol)
      return { ...plan, reason: candidate?.summary?.reasons?.[0] ?? null, risk: candidate?.summary?.risks?.[0] ?? null }
    }) }
}
