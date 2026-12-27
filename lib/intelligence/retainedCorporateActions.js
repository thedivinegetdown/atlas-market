import { CORPORATE_ACTION_EVIDENCE_VERSION, inspectCorporateActionInterval } from './corporateActionEvidence.js'

// Retained filings establish these events only. This catalog never attests
// that any interval is free of further events or later revisions.
const EVENTS = Object.freeze([
  {
    symbol: 'KLAC', kind: 'SPLIT', id: 'klac-2026-06-10-for-1-10k', actionId: 'klac-2026-06-11-split',
    numerator: 10, denominator: 1, effectiveDate: '2026-06-11', tradingDate: '2026-06-12', recordDate: '2026-06-04',
    effectiveAt: '2026-06-12T13:30:00.000Z', source: 'KLA FY2026 Form 10-K',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/319201/000031920126000027/klac-20260630.htm',
    retrievedAt: '2026-12-27T00:09:46.187Z',
  },
  {
    symbol: 'COST', kind: 'CASH_DISTRIBUTION', id: 'cost-2026-11-special-10q', actionId: 'cost-2026-11-24-special',
    distributionType: 'SPECIAL', amount: 30, amountBasis: 'AS_TRADED_PER_SHARE',
    effectiveDate: '2026-11-24', exDate: '2026-11-24', recordDate: '2026-11-24', paymentDate: '2026-12-04',
    effectiveAt: '2026-11-24T14:30:00.000Z', source: 'Costco FY2027 Q1 Form 10-Q',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/909832/000090983226000185/cost-20261122.htm',
    dateSourceUrl: 'https://infomemo.theocc.com/infomemos?number=60200', retrievedAt: '2026-12-27T00:23:43.474Z',
  },
].map(event => Object.freeze(event)))

export function retainedCorporateActions(initial, terminal, observedAt) {
  const from = Date.parse(initial?.asOf)
  const through = Date.parse(terminal?.asOf)
  const observed = Date.parse(observedAt)
  const events = EVENTS.filter(event => event.symbol === terminal?.symbol && Date.parse(event.effectiveAt) > from
    && Date.parse(event.effectiveAt) <= through && Date.parse(event.retrievedAt) <= observed)
  if (events.length === 0) return null
  const { mic, currency, symbol, source: quoteSource } = terminal
  const newest = events.reduce((left, right) => left.retrievedAt > right.retrievedAt ? left : right)
  const ledger = { version: CORPORATE_ACTION_EVIDENCE_VERSION, mic, currency, symbol, quoteSource,
    source: 'Retained issuer disclosures', sourceUrl: newest.sourceUrl, reference: 'Reviewed individual events',
    retrievedAt: newest.retrievedAt, coverage: { shareBasis: 'PARTIAL', cashDistributions: 'PARTIAL' },
    events: events.map(event => ({ ...event, mic, currency, availableAt: event.retrievedAt, revision: { status: 'ORIGINAL' } })) }
  const result = inspectCorporateActionInterval({ ledger, initial, terminal, observedAt, evaluatedAt: observedAt })
  return result.status === 'PARTIAL' ? result.evidence : null
}
