import { modeledMarginOfSafetyReference } from '../intelligence/longTermActionPolicyDefinition.js'

const WATCH_DECLINE_PERCENT = 10

export const OPPORTUNITY_GROUPS = Object.freeze([
  ['DETERIORATING', 'Deteriorating fundamentals · thesis review'],
  ['ATTRACTIVE', 'Attractive valuation'],
  ['APPROACHING', 'Approaching attractive valuation'],
  ['QUALITY_WAIT', 'High-quality business awaiting a better price'],
  ['EMERGING', 'Emerging growth requiring further research'],
  ['FUND', 'Diversified ETF research'],
  ['WATCH', 'Valuation watch'],
  ['INCOMPLETE', 'Insufficient evidence'],
])

export function compareEntryPrice(range, mark) {
  const reference = modeledMarginOfSafetyReference(range)
  if (!reference) return null
  const price = mark?.price?.value
  if (!Number.isFinite(price) || price <= 0) return { reference, position: 'PRICE_UNAVAILABLE', mark: null }
  const position = price <= reference.value ? 'AT_OR_BELOW_ENTRY'
    : price <= range.base ? 'ENTRY_TO_BASE' : price <= range.high ? 'ABOVE_BASE' : 'ABOVE_BULL'
  return { reference, position, mark,
    marginPercent: (1 - price / range.base) * 100,
    declineToEntryPercent: Math.max(0, (1 - reference.value / price) * 100),
    requiredBasePerShare: price / (1 - reference.marginPercent / 100) }
}

function groupKey(item, entry) {
  const { candidate, current, classifications } = item
  if (!current || candidate.stage !== 'RESEARCH_QUALIFIED') return 'INCOMPLETE'
  if (classifications.includes('FINANCIAL_DETERIORATION')) return 'DETERIORATING'
  if (candidate.fund && candidate.suitability?.profile === 'FUND') return 'FUND'
  if (classifications.includes('EMERGING_GROWTH_OPPORTUNITY')) return 'EMERGING'
  if (entry?.position === 'AT_OR_BELOW_ENTRY') return 'ATTRACTIVE'
  if (entry?.mark && entry.declineToEntryPercent <= WATCH_DECLINE_PERCENT) return 'APPROACHING'
  if (entry?.mark && classifications.includes('HIGH_QUALITY_COMPOUNDER')) return 'QUALITY_WAIT'
  return entry?.mark ? 'WATCH' : 'INCOMPLETE'
}

export function buildOpportunityShortlist(items) {
  const groups = new Map(OPPORTUNITY_GROUPS.map(([key, title]) => [key, { key, title, count: 0, items: [] }]))
  const dated = []
  const ordered = [...items].sort((a, b) => a.candidate.symbol.localeCompare(b.candidate.symbol))
  for (const item of ordered) {
    const entry = compareEntryPrice(item.valuation?.range, item.margin)
    const historical = item.datedValuation && compareEntryPrice(item.datedValuation.valuation.range, item.datedValuation.mark)
    if (historical) dated.push({ ...item, valuation: item.datedValuation.valuation, entry: historical })
    const group = groups.get(groupKey(item, entry))
    group.count += 1
    if (group.items.length < 2 || entry) group.items.push({ ...item, entry })
  }
  return { groups: [...groups.values()].filter(({ count }) => count > 0), dated: dated.slice(0, 2),
    currentEntryCount: groups.get('ATTRACTIVE').count, nearEntryCount: groups.get('APPROACHING').count }
}
