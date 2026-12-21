import { getBroadMarketIdentity } from '../../lib/research/broadMarketUniverse.js'
import { appleAcquisitionFixture, RETRIEVED_AT } from './secAppleFundamentalFixtures.js'

export const COMPARISON_FIXTURE_NOW = '2026-12-20T12:00:00.000Z'
const TIME = Date.parse(COMPARISON_FIXTURE_NOW)

// Existing source-shaped SEC fixture, date-shifted and rebound to the registered
// issuer for deterministic tests. Alternate issuer values are synthetic.
export function acquisitionFixture(symbol, sic = '3571') {
  const identity = getBroadMarketIdentity(symbol)
  const shift = TIME - Date.parse(RETRIEVED_AT)
  const data = JSON.parse(JSON.stringify(appleAcquisitionFixture()), (_key, value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value)) return value
    const shifted = new Date(Date.parse(value) + shift).toISOString()
    return value.length === 10 ? shifted.slice(0, 10) : shifted
  })
  Object.assign(data.submissions.data, { cik: identity.cik, name: identity.issuer, tickers: identity.tickers, exchanges: [identity.exchange], sic })
  Object.assign(data.companyFacts.data, { cik: Number(identity.cik), entityName: identity.issuer })
  return JSON.parse(JSON.stringify(data).replaceAll('0000320193', identity.cik))
}
export const gaap = data => data.companyFacts.data.facts['us-gaap']
export function annualValues(data, key, values, unit = 'USD') {
  const target = gaap(data)[key].units[unit].filter(point => point.form === '10-K')
  target.forEach((point, index) => { point.val = values[index] })
}
export function sourceWithCompensation(symbol, sic) {
  const data = acquisitionFixture(symbol, sic)
  gaap(data).ShareBasedCompensation = structuredClone(gaap(data).NetIncomeLoss)
  annualValues(data, 'ShareBasedCompensation', [10_000, 9_000, 8_000])
  return data
}
