import { describe, expect, it } from 'vitest'
import { buildFundamentalEvidencePacket, FUNDAMENTAL_EVIDENCE_CLASS } from '../lib/research/fundamentalEvidencePacket.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture } from './fixtures/secAppleFundamentalFixtures.js'

const build = (acquisition = appleAcquisitionFixture()) => buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition, generatedAt: RETRIEVED_AT })

describe('Fundamental Evidence Packet normalization', () => {
  it('binds Apple identity, filing metadata, provenance and authority boundaries', () => {
    const packet = build()
    expect(packet).toMatchObject({ version: 'fundamental-evidence-packet-v1', evidenceClass: FUNDAMENTAL_EVIDENCE_CLASS, status: 'AVAILABLE', issuer: { symbol: 'AAPL', name: 'Apple Inc.', cik: '0000320193' }, identity: { valid: true }, boundaries: { readOnly: true, governedTradingAuthority: false, paperDecisionAuthority: false, liveBrokerExecution: 'NEVER' } })
    expect(packet.filings.latest10K).toMatchObject({ form: '10-K', reportDate: '2024-09-28', accessionNumber: '0000320193-24-000123' })
    expect(packet.filings.latest10Q.sourceUrl).toMatch(/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/320193\//)
    expect(Object.isFrozen(packet.metrics.revenue.periods.annual)).toBe(true)
  })

  it('sets a stable UTC deadline from the newest filing and ages out at the next millisecond', () => {
    const buildAt = (generatedAt) => buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY,
      acquisition: appleAcquisitionFixture(), generatedAt })
    const through = '2025-09-09T23:59:59.999Z'
    expect(buildAt(through).freshness).toMatchObject({ status: 'FRESH', ageDays: 130, freshThrough: through })
    expect(buildAt('2025-09-10T00:00:00.000Z').freshness).toMatchObject({ status: 'AGING', ageDays: 131, freshThrough: through })
  })

  it('keeps annual, discrete quarterly and cumulative year-to-date durations distinct', () => {
    const revenue = build().metrics.revenue.periods
    expect(revenue.annual).toMatchObject({ value: 391000, start: '2023-10-01', end: '2024-09-28', form: '10-K' })
    expect(revenue.quarterly).toMatchObject({ value: 95000, start: '2024-12-29', end: '2025-03-29', form: '10-Q' })
    expect(revenue.yearToDate).toMatchObject({ value: 190000, start: '2024-09-29', end: '2025-03-29', form: '10-Q' })
    expect(build().metrics.operatingCashFlow.periods.quarterly.value).toBe(30000)
    expect(build().metrics.operatingCashFlow.periods.yearToDate.value).toBe(59000)
  })

  it('aggregates only aligned explicit debt components without assuming missing values are zero', () => {
    const debt = build().metrics.debt
    expect(debt.periods.instant.value).toBe(103000)
    expect(debt.periods.instant.derivation.inputs).toMatchObject({ currentLongTermDebt: { value: 10000 }, noncurrentLongTermDebt: { value: 85000 }, shortTermBorrowings: { value: 8000 } })
    const missing = appleAcquisitionFixture(); delete missing.companyFacts.data.facts['us-gaap'].CommercialPaper
    expect(build(missing).metrics.debt.periods.instant).toBeNull()
    expect(build(missing).issues).toContain('debt_components_incomplete_or_misaligned')
  })

  it('derives free cash flow only from aligned operating cash flow and capital expenditure', () => {
    const fcf = build().metrics.freeCashFlow.periods
    expect(fcf.annual).toMatchObject({ value: 108000, concept: 'AtlasFreeCashFlow' })
    expect(fcf.quarterly.value).toBe(27500)
    expect(fcf.yearToDate.value).toBe(54000)
    expect(fcf.annual.derivation.formula).toBe('operatingCashFlow - capitalExpenditure')
  })

  it('normalizes capital structure, balance sheet and aligned quality ratios without changing units', () => {
    const packet = build()
    expect(packet.metrics.weightedAverageDilutedShares.periods.annual).toMatchObject({ value: 15300, unit: 'shares', taxonomy: 'us-gaap' })
    expect(packet.metrics.sharesOutstanding.periods.instant).toMatchObject({ value: 15100, unit: 'shares', taxonomy: 'dei' })
    expect(packet.metrics.assets.periods.instant.value).toBe(365000)
    expect(packet.metrics.liabilities.periods.instant.value).toBe(290000)
    expect(packet.metrics.shareholdersEquity.periods.instant.value).toBe(75000)
    expect(packet.metrics.shareRepurchases.periods.annual.value).toBe(95000)
    expect(packet.ratios.operatingMargin).toMatchObject({ unit: 'percent', value: (123000 / 391000) * 100 })
    expect(packet.ratios.netMargin.value).toBe((93000 / 391000) * 100)
    expect(packet.ratios.freeCashFlowMargin.value).toBe((108000 / 391000) * 100)
    expect(packet.ratios.debtToEquity).toMatchObject({ unit: 'ratio', value: 103000 / 75000 })
    expect(packet.ratios.debtToEquity.derivation.formula).toBe('debt / shareholdersEquity')
  })

  it('retains deterministic annual history and calculates growth from adjacent filed periods', () => {
    const packet = build()
    expect(packet.metrics.revenue.history.annual.map((item) => [item.end, item.value])).toEqual([
      ['2024-09-28', 391000], ['2023-09-30', 383000], ['2022-09-24', 394000],
    ])
    expect(packet.metrics.freeCashFlow.history.annual.map((item) => item.value)).toEqual([108000, 99000, 111300])
    expect(packet.growth.revenue).toMatchObject({ value: ((391000 / 383000) - 1) * 100, latestEnd: '2024-09-28', priorEnd: '2023-09-30' })
    expect(packet.growth.weightedAverageDilutedShares.value).toBe(((15300 / 15800) - 1) * 100)
    expect(packet.growth.freeCashFlow.value).toBe(((108000 / 99000) - 1) * 100)
    expect(packet.growth.freeCashFlow.derivation.inputs.latest.derivation.formula).toBe('operatingCashFlow - capitalExpenditure')
  })

  it('withholds annual growth when the prior filed value is zero', () => {
    const zeroPrior = appleAcquisitionFixture()
    zeroPrior.companyFacts.data.facts['us-gaap'].NetIncomeLoss.units.USD.find((item) => item.end === '2023-09-30').val = 0
    const packet = build(zeroPrior)
    expect(packet.growth.netIncome).toBeNull()
    expect(packet.issues).toContain('growth_denominator_zero:netIncome')
  })

  it('withholds year-over-year growth when a domestic filing history skips a fiscal year', () => {
    const incomplete = appleAcquisitionFixture()
    const revenue = incomplete.companyFacts.data.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax
    revenue.units.USD = revenue.units.USD.filter(({ end }) => end !== '2023-09-30')
    const packet = build(incomplete)
    expect(packet.metrics.revenue.history.annual.map(({ end }) => end)).toEqual(['2024-09-28', '2022-09-24'])
    expect(packet.growth.revenue).toBeNull()
    expect(packet.issues).toContain('annual_growth_period_gap:revenue')
    expect(packet.growth.operatingIncome).not.toBeNull()
  })

  it('does not present sign-crossing losses as meaningful percentage growth', () => {
    const losses = appleAcquisitionFixture()
    losses.companyFacts.data.facts['us-gaap'].NetIncomeLoss.units.USD.find((item) => item.end === '2023-09-30').val = -1000
    const packet = build(losses)
    expect(packet.growth.netIncome).toBeNull()
    expect(packet.issues).toContain('growth_not_meaningful_nonpositive:netIncome')
  })

  it('withholds ratios when periods conflict or a denominator is zero', () => {
    const mismatch = appleAcquisitionFixture()
    mismatch.companyFacts.data.facts['us-gaap'].OperatingIncomeLoss.units.USD[0].accn = '0000320193-24-000999'
    mismatch.companyFacts.data.facts['us-gaap'].StockholdersEquity.units.USD[0].val = 0
    const packet = build(mismatch)
    expect(packet.ratios.operatingMargin).toBeNull()
    expect(packet.ratios.debtToEquity).toBeNull()
    expect(packet.issues).toContain('ratio_inputs_misaligned:operatingMargin')
    expect(packet.issues).toContain('ratio_denominator_zero:debtToEquity')
  })

  it('keeps negative equity and zero debt as facts without implying a favorable leverage ratio', () => {
    const acquisition = appleAcquisitionFixture()
    const facts = acquisition.companyFacts.data.facts['us-gaap']
    facts.StockholdersEquity.units.USD[0].val = -75_000
    for (const key of ['LongTermDebtCurrent', 'LongTermDebtNoncurrent', 'CommercialPaper']) facts[key].units.USD[0].val = 0
    const packet = build(acquisition)
    expect(packet.metrics.shareholdersEquity.periods.instant.value).toBe(-75_000)
    expect(packet.metrics.debt.periods.instant.value).toBe(0)
    expect(packet.ratios.debtToEquity).toBeNull()
    expect(packet.issues).toContain('ratio_denominator_negative:debtToEquity')
  })

  it('fails closed on issuer identity mismatch', () => {
    const mismatch = appleAcquisitionFixture(); mismatch.companyFacts.data.entityName = 'Not Apple Inc.'
    expect(build(mismatch)).toMatchObject({ status: 'UNAVAILABLE', identity: { valid: false }, metrics: {}, issues: ['sec_issuer_identity_mismatch'] })
  })

  it('preserves verified filing metadata while Company Facts is degraded', () => {
    const degraded = appleAcquisitionFixture({ companyFacts: { ok: false, code: 'sec_timeout' } })
    const packet = build(degraded)
    expect(packet).toMatchObject({ status: 'DEGRADED', identity: { valid: false, submissionsValid: true }, metrics: {}, issues: ['sec_timeout'] })
    expect(packet.filings.latest10K.form).toBe('10-K')
    expect(packet.filings.latest10Q.form).toBe('10-Q')
  })

  it('rejects incompatible units instead of silently converting currencies', () => {
    const mismatch = appleAcquisitionFixture()
    const revenue = mismatch.companyFacts.data.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax
    revenue.units = { EUR: revenue.units.USD }
    const packet = build(mismatch)
    expect(packet.metrics.revenue.periods).toEqual({ annual: null, quarterly: null, yearToDate: null })
    expect(packet.issues).toContain('unit_mismatch:RevenueFromContractWithCustomerExcludingAssessedTax')
  })

  it('selects the latest amended/restated observation deterministically', () => {
    const restated = appleAcquisitionFixture()
    restated.submissions.data.filings.recent.accessionNumber.unshift('0000320193-25-000099')
    restated.submissions.data.filings.recent.form.unshift('10-Q/A')
    restated.submissions.data.filings.recent.filingDate.unshift('2025-05-09')
    restated.submissions.data.filings.recent.reportDate.unshift('2025-03-29')
    restated.submissions.data.filings.recent.primaryDocument.unshift('aapl-20250329a.htm')
    restated.companyFacts.data.facts['us-gaap'].NetIncomeLoss.units.USD.push({ start: '2024-12-29', end: '2025-03-29', val: 24500, accn: '0000320193-25-000099', fy: 2025, fp: 'Q2', form: '10-Q/A', filed: '2025-05-09' })
    expect(build(restated).metrics.netIncome.periods.quarterly).toMatchObject({ value: 24500, amended: true, restated: true, supersededObservationCount: 1 })
  })

  it('withholds same-filing conflicts and preserves missing concepts as null', () => {
    const conflict = appleAcquisitionFixture()
    const values = conflict.companyFacts.data.facts['us-gaap'].OperatingIncomeLoss.units.USD
    const quarterly = values.find((item) => item.start === '2024-12-29' && item.end === '2025-03-29')
    values.push({ ...quarterly, val: quarterly.val + 1 })
    delete conflict.companyFacts.data.facts['us-gaap'].EarningsPerShareDiluted
    const packet = build(conflict)
    expect(packet.metrics.operatingIncome.periods.quarterly).toBeNull()
    expect(packet.metrics.dilutedEps.periods.annual).toBeNull()
    expect(packet.issues).toContain('conflicting_values:operatingIncome:quarterly:2025-03-29')
    expect(packet.completeness.missing).toContain('dilutedEps.annual')
  })
})
