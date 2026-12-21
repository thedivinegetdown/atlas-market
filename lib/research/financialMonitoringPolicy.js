// Shared materiality for holding reviews and completed discovery comparisons.
export const ANNUAL_FINANCIAL_MONITOR_METRICS = Object.freeze([
  { key: 'revenue', label: 'Revenue', minimumDeclinePercent: 15 },
  { key: 'operatingIncome', label: 'Operating income', minimumDeclinePercent: 20 },
  { key: 'netIncome', label: 'Net income', minimumDeclinePercent: 25 },
  { key: 'freeCashFlow', label: 'Free cash flow', minimumDeclinePercent: 25 },
])
export const SHARE_COUNT_REVIEW_THRESHOLD = 5
export const DISCOVERY_MATERIAL_CHANGES = Object.freeze({ operatingMargin: 5, freeCashFlowMargin: 5, revenueGrowth: 5, debtToEquity: 0.25 })
export const DISCOVERY_DEBT_INCREASE_PERCENT = 25
export const DISCOVERY_MODELED_VALUE_CHANGE_PERCENT = 15
export const DISCOVERY_NOTIFICATION_PREFIX = 'long-term-discovery-change-'
