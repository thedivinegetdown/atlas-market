import { LONG_TERM_ACTION_POLICY_DEFINITION as policy, floorLongTermShareQuantity } from '../intelligence/longTermActionPolicyDefinition.js'
import { getFundResearchEvidence } from '../research/fundEvidenceRegistry.js'

export const PLANNING_HORIZONS = Object.freeze([5, 10, 15, 20, 25])
const WEEKS_PER_YEAR = 52
const MAX_WEEK = PLANNING_HORIZONS.at(-1) * WEEKS_PER_YEAR
const MAX_MONEY_USD = 1_000_000_000
const DECLINES = [10, 20, 30, 40]

function amountInCents(value) {
  if (!Number.isFinite(value) || value < 0 || value > MAX_MONEY_USD) return null
  return Math.round(value * 100)
}

export function projectContributionPlan({ initialUsd, weeklyUsd, changes = [], annualReturnPercent, annualExpensePercent, inflationPercent }) {
  const initial = amountInCents(initialUsd)
  const weekly = amountInCents(weeklyUsd)
  if (initial === null || weekly === null || !Number.isFinite(annualReturnPercent) || annualReturnPercent <= -100 || annualReturnPercent > 100
    || !Number.isFinite(annualExpensePercent) || annualExpensePercent < 0 || annualExpensePercent > 20
    || !Number.isFinite(inflationPercent) || inflationPercent < -20 || inflationPercent > 100) return { error: 'Check the capital, return, expense and inflation assumptions.' }

  const changesByWeek = new Map()
  for (const { week, mode, usd } of changes) {
    const amount = amountInCents(usd)
    if (!Number.isInteger(week) || week < 1 || week > MAX_WEEK || changesByWeek.has(week)
      || amount === null || !['replace', 'extra'].includes(mode)) return { error: 'Enter a unique week from 1 to 1300 and a valid deposit for each change.' }
    changesByWeek.set(week, mode === 'extra' ? weekly + amount : amount)
  }

  const grossFactor = (1 + annualReturnPercent / 100) ** (1 / WEEKS_PER_YEAR)
  const netFactor = ((1 + annualReturnPercent / 100) * (1 - annualExpensePercent / 100)) ** (1 / WEEKS_PER_YEAR)
  let contributions = initial
  let value = initial / 100
  let grossValue = value
  let regularValue = value
  let regularContributions = initial
  const projections = []
  for (let week = 1; week <= MAX_WEEK; week += 1) {
    const deposit = changesByWeek.get(week) ?? weekly
    contributions += deposit
    regularContributions += weekly
    value = value * netFactor + deposit / 100
    grossValue = grossValue * grossFactor + deposit / 100
    regularValue = regularValue * netFactor + weekly / 100
    const years = week / WEEKS_PER_YEAR
    if (PLANNING_HORIZONS.includes(years)) projections.push({
      years, contributionsUsd: contributions / 100, valueUsd: value, growthUsd: value - contributions / 100,
      realValueUsd: value / (1 + inflationPercent / 100) ** years,
      expenseImpactUsd: grossValue - value, regularDepositValueDifferenceUsd: value - regularValue,
      depositDifferenceUsd: (contributions - regularContributions) / 100,
    })
  }
  return { projections }
}

export function planHypotheticalAllocation({ cashUsd, contributionUsd, positions }) {
  const cash = amountInCents(cashUsd)
  const contribution = amountInCents(contributionUsd)
  const rows = positions.map(({ symbol, valueUsd, targetPercent, priceUsd, fractional }) => ({
    symbol, value: amountInCents(valueUsd), target: Number.isFinite(targetPercent) && targetPercent >= 0 && targetPercent <= 100
      ? Math.round(targetPercent * 100) : null,
    price: priceUsd == null ? null : amountInCents(priceUsd) || NaN, fractional: fractional === true,
  }))
  const target = rows.reduce((sum, row) => sum + row.target, 0)
  if (cash === null || contribution === null || target > 10_000 || rows.some((row) => row.target === null || row.value === null
    || Number.isNaN(row.price))
    || new Set(rows.map(({ symbol }) => symbol)).size !== rows.length) return { error: 'Use nonnegative balances, positive prices when quoted, unique symbols, and targets totaling no more than 100%.' }

  const startingTotal = cash + rows.reduce((sum, row) => sum + row.value, 0)
  const total = startingTotal + contribution
  const available = cash + contribution
  const targetCash = Math.ceil(total * (10_000 - target) / 10_000)
  let remaining = available
  const gaps = rows.map(row => ({ ...row, gap: Math.max(0, Math.floor(total * row.target / 10_000) - row.value) }))
    .sort((a, b) => b.gap - a.gap || a.symbol.localeCompare(b.symbol))
  const output = gaps.map(({ symbol, value, target: weight, price, fractional, gap }) => {
    const budget = Math.max(0, Math.min(gap, remaining - targetCash))
    const quantity = price > 0 ? floorLongTermShareQuantity({
      quantityCap: budget / price, quantityPrecision: fractional ? policy.fractionalQuantityPrecision : 0,
      fractionalMinimumOrderUsd: policy.fractionalMinimumOrderUsd, referencePriceUsd: price / 100,
    }) : 0
    const spent = Math.round(quantity * price)
    remaining -= spent
    const status = spent > 0 ? 'MODELED' : gap === 0 ? 'AT_OR_ABOVE_TARGET' : budget === 0 ? 'CASH_RESERVED'
      : price == null ? 'PRICE_REQUIRED' : 'SHARE_RULES'
    return { symbol, targetPercent: weight / 100, startingValueUsd: value / 100, endingValueUsd: (value + spent) / 100,
      beforePercent: startingTotal > 0 ? value / startingTotal * 100 : null, afterPercent: total > 0 ? (value + spent) / total * 100 : null,
      gapUsd: gap / 100, spentUsd: spent / 100, quantity, status }
  })
  return { positions: output, startingTotalUsd: startingTotal / 100, totalUsd: total / 100, availableCashUsd: available / 100,
    remainingCashUsd: remaining / 100, startingCashPercent: startingTotal > 0 ? cash / startingTotal * 100 : null,
    endingCashPercent: total > 0 ? remaining / total * 100 : null, targetCashPercent: (10_000 - target) / 100 }
}

export function analyzeHypotheticalAllocation(allocation, { company, sectorExposurePercent = null, now }) {
  const { positions, totalUsd, remainingCashUsd } = allocation
  const held = positions.filter(({ endingValueUsd }) => endingValueUsd > 0)
  const funds = held.flatMap(({ symbol, endingValueUsd }) => {
    const fund = getFundResearchEvidence(symbol, now)
    return fund ? [{ fund, usd: endingValueUsd }] : []
  })
  const hasUsableHoldings = (fund) => ['RECENT', 'AGING'].includes(fund.holdingsFreshness.status)
  const exposure = new Map(held.filter(({ symbol }) => !funds.some(({ fund }) => fund.identity.symbol === symbol))
    .map(({ symbol, endingValueUsd }) => [symbol, { directUsd: endingValueUsd, throughFundsUsd: 0, funds: [] }]))
  let undisclosedUsd = 0
  let disclosedExpenseUsd = 0
  for (const { fund, usd } of funds) {
    if (fund.feeFreshness.status === 'RECENT') disclosedExpenseUsd += usd * fund.expensePercent / 100
    if (!hasUsableHoldings(fund)) {
      undisclosedUsd += usd
      continue
    }
    undisclosedUsd += usd * (1 - fund.shownWeightPercent / 100)
    for (const { symbol, weightPercent } of fund.holdings.holdings) {
      const holding = exposure.get(symbol) ?? { directUsd: 0, throughFundsUsd: 0, funds: [] }
      holding.throughFundsUsd += usd * weightPercent / 100
      holding.funds.push(fund.identity.symbol)
      exposure.set(symbol, holding)
    }
  }
  const issuers = [...exposure].map(([symbol, holding]) => ({ symbol, ...holding,
    knownPercent: (holding.directUsd + holding.throughFundsUsd) / totalUsd * 100,
  })).sort((a, b) => b.knownPercent - a.knownPercent || a.symbol.localeCompare(b.symbol))
  const companyExposure = issuers.find(({ symbol }) => symbol === company)
  const companyUsd = companyExposure ? companyExposure.directUsd + companyExposure.throughFundsUsd : null
  const invested = totalUsd - remainingCashUsd
  const sectorUsd = Number.isFinite(sectorExposurePercent) && sectorExposurePercent >= 0 && sectorExposurePercent <= 100
    ? invested * sectorExposurePercent / 100 : null
  return { issuers, undisclosedUsd,
    disclosedExpenseUsd: funds.some(({ fund }) => fund.feeFreshness.status === 'RECENT') ? disclosedExpenseUsd : null,
    expenseCoverageComplete: funds.every(({ fund }) => fund.feeFreshness.status === 'RECENT'),
    fundEvidence: funds.map(({ fund }) => ({ symbol: fund.identity.symbol, asOfDate: fund.holdings.asOfDate, sourceUrl: fund.holdings.sourceUrl,
      freshness: fund.holdingsFreshness.status })),
    declines: DECLINES.map(percent => ({ percent, marketValueUsd: totalUsd - invested * percent / 100,
      companyValueUsd: companyUsd == null ? null : totalUsd - companyUsd * percent / 100,
      sectorValueUsd: sectorUsd == null ? null : totalUsd - sectorUsd * percent / 100 })),
  }
}
