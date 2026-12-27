import { getInvestmentWorkflow } from './investmentWorkflow.js'

const MAX_MONEY_USD = 1_000_000_000
const MAX_HOLDINGS = 100
const MAX_FRACTIONAL_SYMBOLS = 25
const VALID_SYMBOL = /^[A-Z0-9][A-Z0-9.-]{0,9}$/
const isoDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : null

function money(value, field, { nullable = true } = {}) {
  if ((value === null || value === undefined || value === '') && nullable) return { ok: true, value: null }
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= MAX_MONEY_USD
    ? { ok: true, value: Math.round(numeric * 100) / 100 }
    : { ok: false, code: `invalid_${field}` }
}

function normalizeHolding(input) {
  const symbol = String(input?.symbol ?? '').trim().toUpperCase()
  const quantity = Number(input?.quantity)
  const averageCost = money(input?.averageCostUsd, 'holding_average_cost')
  if (!VALID_SYMBOL.test(symbol) || !Number.isFinite(quantity) || quantity <= 0 || quantity > 1_000_000_000 || !averageCost.ok) return null
  return Object.freeze({ symbol, quantity: Math.round(quantity * 100_000_000) / 100_000_000, averageCostUsd: averageCost.value,
    evidenceClassification: 'OWNER_REPORTED_UNVERIFIED' })
}

export function normalizeOwnerPortfolioInput(input = {}, { now = new Date().toISOString() } = {}) {
  const workflow = getInvestmentWorkflow(input.decisionDomain)
  if (!workflow) return { ok: false, code: 'investment_domain_invalid' }
  const asOfDate = isoDate(input.asOfDate)
  const today = new Date(now).toISOString().slice(0, 10)
  if (!asOfDate || asOfDate > today) return { ok: false, code: 'portfolio_as_of_date_invalid' }
  const cash = money(input.cashUsd, 'cash')
  const contributions = money(input.totalContributionsUsd, 'total_contributions')
  if (!cash.ok || !contributions.ok) return { ok: false, code: cash.code ?? contributions.code }
  if (!Array.isArray(input.holdings) || input.holdings.length > MAX_HOLDINGS) return { ok: false, code: 'portfolio_holdings_invalid' }
  const holdings = input.holdings.map(normalizeHolding)
  if (holdings.some((holding) => !holding) || new Set(holdings.map((holding) => holding.symbol)).size !== holdings.length) {
    return { ok: false, code: 'portfolio_holdings_invalid' }
  }
  const suppliedSymbols = input.fractionalPlanningSymbols ?? []
  if (!Array.isArray(suppliedSymbols) || suppliedSymbols.length > MAX_FRACTIONAL_SYMBOLS
    || (suppliedSymbols.length && workflow.decisionDomain !== 'LONG_TERM_INVESTMENT')
    || !suppliedSymbols.every((symbol) => typeof symbol === 'string' && VALID_SYMBOL.test(symbol.trim().toUpperCase()))) {
    return { ok: false, code: 'portfolio_fractional_symbols_invalid' }
  }
  const fractionalPlanningSymbols = [...new Set(suppliedSymbols.map((symbol) => symbol.trim().toUpperCase()))].sort()
  const suppliedTarget = typeof input.vtiTargetAllocationPercent === 'string' ? input.vtiTargetAllocationPercent.trim() : input.vtiTargetAllocationPercent
  const vtiTarget = money(suppliedTarget, 'vti_target_allocation')
  if ((suppliedTarget != null && !['string', 'number'].includes(typeof suppliedTarget)) || !vtiTarget.ok
    || (vtiTarget.value !== null && (workflow.decisionDomain !== 'LONG_TERM_INVESTMENT' || vtiTarget.value > 100))) {
    return { ok: false, code: 'portfolio_vti_target_allocation_invalid' }
  }
  const suppliedLimit = typeof input.combinedIssuerLimitPercent === 'string' ? input.combinedIssuerLimitPercent.trim() : input.combinedIssuerLimitPercent
  const combinedLimit = money(suppliedLimit, 'combined_issuer_limit')
  if ((suppliedLimit != null && !['string', 'number'].includes(typeof suppliedLimit)) || !combinedLimit.ok
    || (combinedLimit.value !== null && (workflow.decisionDomain !== 'LONG_TERM_INVESTMENT' || combinedLimit.value > 100))) {
    return { ok: false, code: 'portfolio_combined_issuer_limit_invalid' }
  }
  if (cash.value === null && contributions.value === null && holdings.length === 0) return { ok: false, code: 'portfolio_snapshot_empty' }
  return { ok: true, data: Object.freeze({ version: 'owner-portfolio-input-v1', decisionDomain: workflow.decisionDomain,
    accountId: workflow.accountId, accountReference: workflow.accountReference, asOfDate, cashUsd: cash.value,
    totalContributionsUsd: contributions.value, holdings: Object.freeze(holdings), evidenceClassification: 'OWNER_REPORTED_UNVERIFIED',
    ...(workflow.decisionDomain === 'LONG_TERM_INVESTMENT' ? { fractionalPlanningSymbols: Object.freeze(fractionalPlanningSymbols),
      vtiTargetAllocationPercent: vtiTarget.value,
      ...(combinedLimit.value !== null ? { combinedIssuerLimitPercent: combinedLimit.value } : {}) } : {}),
    boundaries: Object.freeze({ brokerageConnected: false, liveBrokerExecution: 'NEVER', manualOwnerExecutionOnly: true,
      marketValuesIncluded: false, paperLedgerIncluded: false, recommendationAuthority: false }) }) }
}
