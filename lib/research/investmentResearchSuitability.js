import { getWatchlistSecurity, RESEARCH_CLASSES } from '../market/longTermWatchlist.js'
import { FUNDAMENTAL_FILING_PROFILES, FUNDAMENTAL_SUPPORT_STATES, getFundamentalIssuerRecord, getFundamentalResearchIdentity } from './fundamentalIssuerRegistry.js'
import { getFundResearchIdentity, supportsLongTermFundAllocation } from './fundEvidenceRegistry.js'
import { getValuationAssumptions } from './valuationAssumptions.js'

const profiles = Object.freeze({
  OPERATING_COMPANY: { label: 'Operating company', evidence: 'Aligned earnings, operating and free cash flow, dilution and balance-sheet evidence' },
  CAPITAL_INTENSIVE: { label: 'Capital-intensive operating company', evidence: 'Aligned earnings, reinvestment, finance leases and cash-flow evidence' },
  HISTORICAL_EARNINGS: { label: 'Historical earnings research', evidence: 'Comparable annual earnings, cash conversion and capital commitments' },
  SPECULATIVE_GROWTH: { label: 'Speculative growth', evidence: 'Cash runway, funding needs, dilution and evidence of commercial progress' },
  DIGITAL_ASSET_LINKED: { label: 'Digital-asset-linked company', evidence: 'Verified asset holdings, liabilities, dilution and asset-price sensitivity' },
  LENDER: { label: 'Lender', evidence: 'Credit quality, funding, regulatory capital and returns on equity' },
  INSURER: { label: 'Insurer', evidence: 'Underwriting results, reserves, reinsurance and solvency capital' },
  FOREIGN_OPERATING_COMPANY: { label: 'Foreign issuer', evidence: 'Reporting currency, accounting basis, security unit and comparable filings' },
  FUND: { label: 'Fund', evidence: 'Index, costs, diversification, concentration and comparable holdings' },
  UNCLASSIFIED: { label: 'Unclassified security', evidence: 'Verified identity and an applicable research profile' },
})

function companyProfile(issuer, watchlistClass, valuation) {
  if (!issuer || issuer.supportState === FUNDAMENTAL_SUPPORT_STATES.RESEARCH_ONLY) return 'UNCLASSIFIED'
  if (issuer.specializedResearch?.category) return issuer.specializedResearch.category
  if (issuer.filingProfile === FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER) return 'FOREIGN_OPERATING_COMPANY'
  if (watchlistClass === RESEARCH_CLASSES.SPECULATIVE_GROWTH) return 'SPECULATIVE_GROWTH'
  if (watchlistClass === RESEARCH_CLASSES.BITCOIN_LINKED) return 'DIGITAL_ASSET_LINKED'
  if (valuation?.researchOnly) return 'HISTORICAL_EARNINGS'
  if (valuation?.method === 'HISTORICAL_EARNINGS_MULTIPLE') return 'CAPITAL_INTENSIVE'
  return 'OPERATING_COMPANY'
}

export function getInvestmentResearchSuitability(symbol) {
  const fund = getFundResearchIdentity(symbol)
  if (fund) return Object.freeze({ symbol: fund.symbol, profile: 'FUND', ...profiles.FUND, sourceUrl: fund.filingSource,
    financialResearch: true, companyDecisionModel: false, fundAllocationModel: supportsLongTermFundAllocation(fund.symbol), valuationProfileVersion: null })

  const issuer = getFundamentalIssuerRecord(symbol)
  const valuation = getValuationAssumptions(symbol)
  const profile = companyProfile(issuer, getWatchlistSecurity(symbol)?.researchClass, valuation)
  const companyDecisionModel = Boolean(issuer?.supportState === FUNDAMENTAL_SUPPORT_STATES.SUPPORTED && valuation
    && (profile === 'OPERATING_COMPANY' || profile === 'CAPITAL_INTENSIVE'))
  return Object.freeze({ symbol: issuer?.symbol ?? null, profile, ...profiles[profile],
    sourceUrl: issuer?.specializedResearch?.sourceUrl ?? valuation?.contextSourceUrl ?? issuer?.identityEvidence?.sourceUrl ?? null,
    financialResearch: Boolean(getFundamentalResearchIdentity(symbol)), companyDecisionModel, fundAllocationModel: false,
    financialComparisonBasis: companyDecisionModel ? 'US_GAAP_OPERATING_COMPANY' : null,
    valuationProfileVersion: valuation?.version ?? null })
}

export function hasQualifiedCompanyValuation(suitability, valuation) {
  return Boolean(suitability.companyDecisionModel && valuation?.status === 'AVAILABLE' && valuation.symbol === suitability.symbol
    && valuation.assumptionProfileVersion === suitability.valuationProfileVersion && valuation.boundaries?.decisionEligible !== false)
}
