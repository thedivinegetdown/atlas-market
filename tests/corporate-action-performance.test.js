import { describe, expect, it } from 'vitest'
import { AS_TRADED, CORPORATE_ACTION_EVIDENCE_VERSION, REINVESTMENT_TIMING } from '../lib/intelligence/corporateActionEvidence.js'
import { evaluateLongTermTotalReturn, reconstructLongTermTotalReturn } from '../lib/intelligence/longTermTotalReturn.js'
import { applyComparableForwardPerformance, buildLongTermForwardObservation, summarizeLongTermForwardPrices } from '../lib/intelligence/longTermRecommendationBenchmark.js'
import { retainedCorporateActions } from '../lib/intelligence/retainedCorporateActions.js'

const SOURCE = 'https://issuer.test/actions'
const opening = '2026-07-01T15:00:00.000Z'
const closing = '2026-07-17T15:00:00.000Z'
const time = day => `2026-07-${day}T13:30:00.000Z`
const date = day => `2026-07-${day}`
const security = symbol => ({ symbol, mic: symbol === 'VTI' ? 'ARCX' : 'XNAS', currency: 'USD' })
const mark = (symbol, value, asOf) => ({ ...security(symbol), value, asOf, source: 'twelvedata', dataStatus: 'LIVE', priceBasis: AS_TRADED })
const eventIdentity = (symbol, id, day) => ({ ...security(symbol), id, actionId: id, effectiveAt: time(day), effectiveDate: date(day),
  source: 'Verified fixture', sourceUrl: SOURCE, availableAt: opening, retrievedAt: closing, revision: { status: 'ORIGINAL' } })
const split = (id, day, numerator, denominator) => ({ ...eventIdentity('AAPL', id, day), kind: 'SPLIT', tradingDate: date(day), numerator, denominator })
const distribution = (symbol, id, day, amount, extras = {}) => ({ ...eventIdentity(symbol, id, day), kind: 'CASH_DISTRIBUTION',
  distributionType: 'ORDINARY', amountBasis: 'AS_TRADED_PER_SHARE', exDate: date(day), amount, ...extras })
const ledger = (events = [], symbol = 'AAPL', changes = {}) => ({ version: CORPORATE_ACTION_EVIDENCE_VERSION, ...security(symbol),
  source: 'Reviewed fixture', reference: 'Signed fixture interval', sourceUrl: SOURCE, quoteSource: 'twelvedata',
  quoteBasis: 'UNADJUSTED_PRICE', coverage: { shareBasis: 'COMPLETE', cashDistributions: 'COMPLETE' },
  coveredFrom: opening, coveredThrough: closing, retrievedAt: closing, fractionalEntitlement: 'EXACT_FRACTIONAL_SHARES', events, ...changes })

function fixture({ symbol = 'AAPL', start = 100, end = 100, from = opening, to = closing, benchmark = false } = {}) {
  const initial = Object.freeze(mark(symbol, start, from))
  const terminal = Object.freeze(mark(symbol, end, to))
  const evidence = { symbol, decisionDomain: 'LONG_TERM_INVESTMENT', eligibility: 'ELIGIBLE_FOR_HUMAN_SAVE_REVIEW',
    sources: { price: initial }, ...(benchmark ? { benchmark: { status: 'CAPTURED_AT_SAVE_REVIEW', mark: mark('VTI', 200, from) } } : {}) }
  const observation = buildLongTermForwardObservation({ evidence, targetMark: terminal,
    benchmarkMark: benchmark ? mark('VTI', 200, to) : null, observedAt: to })
  return { initial, terminal, evidence, observation }
}

describe('versioned corporate-action evidence', () => {
  it.each([
    ['10-for-1', 100, 10, [split('forward', '06', 10, 1)]],
    ['1-for-10', 10, 100, [split('reverse', '06', 1, 10)]],
    ['two splits in chronological order', 100, 50, [split('second', '10', 1, 5), split('first', '06', 10, 1)]],
  ])('preserves economic value for %s without changing original quotes', (_, start, end, events) => {
    const terms = fixture({ start, end })
    const result = evaluateLongTermTotalReturn({ ...terms, targetLedger: ledger(events) })
    expect(result.target).toMatchObject({ priceReturnPercent: 0, totalReturnPercent: 0 })
    expect(result.target.evidence.events.map(event => event.effectiveAt)).toEqual(events.map(event => event.effectiveAt).sort())
    expect(terms.evidence.sources.price.value).toBe(start)
    expect(terms.observation.marks.target.value).toBe(end)
  })

  it('separates split-adjusted price return, ordinary and special cash, benchmark and costs', () => {
    const terms = fixture({ end: 55, benchmark: true })
    const ordinary = distribution('AAPL', 'ordinary', '03', 2)
    const special = distribution('AAPL', 'special', '03', 3, { distributionType: 'SPECIAL' })
    const later = distribution('AAPL', 'later', '10', 1)
    const result = evaluateLongTermTotalReturn({ ...terms, targetLedger: ledger([later, split('forward', '06', 2, 1), special, ordinary]),
      benchmarkLedger: ledger([distribution('VTI', 'fund', '10', 4, { distributionType: 'FUND_DISTRIBUTION' })], 'VTI'),
      costAssumptions: { reference: 'Synthetic costs', entryBasisPoints: 100, exitBasisPoints: 200 } })
    expect(result.target.distributionsPerInitialShare).toBe(2 + 3 + 2 * 1)
    expect(result.target.priceReturnPercent).toBeCloseTo(10)
    expect(result.target.totalReturnPercent).toBeCloseTo(17)
    expect(result.benchmark.totalReturnPercent).toBeCloseTo(2)
    expect(result.grossRelativePoints).toBeCloseTo(15)
    expect(result.target.netScenarioPercent).toBeCloseTo((114.8 / 101 - 1) * 100)
    expect(result.target.reinvestedReturnPercent).toBeNull()
  })

  it('uses a common terminal split-adjusted basis without adjusting price twice', () => {
    const { evidence, observation } = fixture({ start: 50, end: 55 })
    const adjustment = { verified: true, reference: 'same provider split-only series', adjustedThrough: closing }
    const adjusted = value => ({ ...value, priceBasis: 'SPLIT_ADJUSTED', splitAdjustment: adjustment })
    const adjustedEvidence = { ...evidence, sources: { price: adjusted(evidence.sources.price) } }
    const adjustedObservation = { ...observation, marks: { target: adjusted(observation.marks.target) } }
    const targetLedger = ledger([distribution('AAPL', 'before', '03', 2), split('forward', '06', 2, 1)], 'AAPL', { quoteBasis: 'SPLIT_ADJUSTED_PRICE' })
    const result = evaluateLongTermTotalReturn({ evidence: adjustedEvidence, observation: adjustedObservation, targetLedger })
    expect(result.target.priceReturnPercent).toBeCloseTo(10)
    expect(result.target.totalReturnPercent).toBeCloseTo(12)
    expect(evaluateLongTermTotalReturn({ evidence: adjustedEvidence, observation, targetLedger }).target).toBeNull()
  })

  it('models reinvestment only with a documented same-security payment-date trade before later events', () => {
    const terms = fixture({ end: 60 })
    const reinvestment = { ...security('AAPL'), timing: REINVESTMENT_TIMING, priceBasis: AS_TRADED, sourceUrl: SOURCE,
      at: '2026-07-09T15:00:00.000Z', availableAt: '2026-07-09T15:00:00.000Z', price: 100 }
    const cash = distribution('AAPL', 'ordinary', '03', 10, { paymentDate: date('09'), reinvestment })
    const second = distribution('AAPL', 'later', '14', 2, { paymentDate: date('15'),
      reinvestment: { ...reinvestment, at: '2026-07-15T15:00:00.000Z', availableAt: '2026-07-15T15:00:00.000Z', price: 50 } })
    const events = [cash, split('forward', '10', 2, 1), second]
    const result = evaluateLongTermTotalReturn({ ...terms, targetLedger: ledger(events) })
    expect(result.target.totalReturnPercent).toBeCloseTo(34)
    expect(result.target.reinvestedReturnPercent).toBeCloseTo((((1 + 10 / 100) * 2) * (1 + 2 / 50) * 60 / 100 - 1) * 100)
    const unknownPrice = { ...cash, reinvestment: { ...reinvestment, symbol: 'VTI' } }
    expect(evaluateLongTermTotalReturn({ ...terms, targetLedger: ledger([unknownPrice, ...events.slice(1)]) }).target)
      .toMatchObject({ totalReturnPercent: expect.any(Number), reinvestedReturnPercent: null, reinvestmentReason: 'DOCUMENTED_REINVESTMENT_REQUIRED' })
  })

  it('withholds only the conclusions unsupported by partial or conflicting evidence', () => {
    const terms = fixture({ end: 110, benchmark: true })
    const event = distribution('AAPL', 'ordinary', '03', 2)
    const partial = ledger([event], 'AAPL', { coverage: { shareBasis: 'COMPLETE', cashDistributions: 'PARTIAL' } })
    const result = evaluateLongTermTotalReturn({ ...terms, targetLedger: partial, benchmarkLedger: ledger([], 'VTI') })
    expect(result.target.priceReturnPercent).toBeCloseTo(10)
    expect(result.target.totalReturnPercent).toBeNull()
    expect(result.grossRelativePoints).toBeNull()
    expect(reconstructLongTermTotalReturn(terms.evidence, terms.observation, result).target.totalReturnPercent).toBeNull()
    for (const bad of [
      ledger([event, { ...event, id: 'duplicate', actionId: 'duplicate' }]),
      ledger([{ ...event, currency: 'CAD' }]),
      ledger([{ ...event, availableAt: '2026-07-18T15:00:00Z' }]),
      ledger([{ ...event, kind: 'SPIN_OFF' }]),
      ledger([{ ...event, sourceUrl: 'javascript:alert(1)' }]),
      ledger([event], 'AAPL', { coveredFrom: '2026-07-02T15:00:00Z' }),
      ledger([split('reverse', '06', 1, 10)], 'AAPL', { fractionalEntitlement: 'UNRESOLVED' }),
    ]) expect(evaluateLongTermTotalReturn({ ...terms, targetLedger: bad }).target).toBeNull()
  })

  it('reconstructs a single correction, rejects overlap and withholds drawdown across differing revisions', () => {
    const terms = fixture()
    const { evidence, observation } = terms
    const original = distribution('AAPL', 'ordinary', '03', 2)
    const correction = { ...original, id: 'corrected', amount: 4, revision: { status: 'CORRECTED', replacesId: original.id } }
    expect(evaluateLongTermTotalReturn({ ...terms, targetLedger: ledger([original, correction]) }).target).toBeNull()
    const saved = evaluateLongTermTotalReturn({ ...terms, targetLedger: ledger([correction]) })
    const forgedTotal = { ...saved, target: { ...saved.target, totalReturnPercent: 99 } }
    expect(reconstructLongTermTotalReturn(evidence, observation, forgedTotal).target.totalReturnPercent).toBeCloseTo(4)
    const secondTime = '2026-07-20T15:00:00Z'
    const laterObservation = buildLongTermForwardObservation({ evidence, targetMark: mark('AAPL', 95, secondTime), observedAt: secondTime })
    const later = applyComparableForwardPerformance(evidence, laterObservation, evaluateLongTermTotalReturn({
      evidence, observation: laterObservation, targetLedger: ledger([correction], 'AAPL', { coveredThrough: secondTime, retrievedAt: secondTime }),
    }))
    const earlier = applyComparableForwardPerformance(evidence, observation, evaluateLongTermTotalReturn({ ...terms, targetLedger: ledger([original]) }))
    const identity = { accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT', symbol: 'AAPL' }
    const record = { id: 'fixture', payload: { ...identity, reviewedAt: opening, evidence } }
    const history = summarizeLongTermForwardPrices(record, [earlier, later].map(observation => ({ payload: { ...identity, recordId: record.id, observation } })))
    expect(history.cashInclusive.sampledDrawdownPercent).toBeNull()
    expect(history.sampledDrawdownPercent).toBeCloseTo(-5)
  })

  it('shows retained KLA and Costco disclosures without asserting complete interval evidence', () => {
    for (const [symbol, from, action] of [
      ['KLAC', '2026-06-10T15:00:00Z', { numerator: 10, denominator: 1, tradingDate: '2026-06-12' }],
      ['COST', '2026-11-23T15:00:00Z', { amount: 30, exDate: '2026-11-24', paymentDate: '2026-12-04' }],
    ]) {
      const terms = fixture({ symbol, from, to: '2026-12-28T15:00:00Z' })
      const retained = retainedCorporateActions(terms.initial, terms.terminal, terms.observation.observedAt)
      expect(retained.coverage).toEqual({ shareBasis: 'PARTIAL', cashDistributions: 'PARTIAL' })
      expect(retained.events).toMatchObject([action])
      expect(terms.observation.targetReturnPercent).toBeNull()
      expect(terms.observation.corporateActionEvidence.target.events).toMatchObject([action])
      expect(evaluateLongTermTotalReturn({ ...terms, targetLedger: retained }).target).toBeNull()
      expect(retainedCorporateActions(terms.initial, { ...terms.terminal, symbol: 'AMAT' }, terms.observation.observedAt)).toBeNull()
    }
  })
})
