import alphabetEvidence from './secAlphabetValuationFixture.json' with { type: 'json' }
import { getOperatingValuationAssumptions } from '../../lib/research/valuationAssumptions.js'

// Hypothetical simple-capital-structure case for mechanical valuation tests.
// These zero claims are deliberately synthetic and never used for live evidence.
export function simplifiedCapitalStructureFixture() {
  const acquisition = structuredClone(alphabetEvidence)
  const facts = acquisition.companyFacts.data.facts['us-gaap']
  for (const key of ['PreferredStockSharesOutstanding', 'PreferredStockSharesIssued', 'ConvertiblePreferredStockNonredeemableOrRedeemableIssuerOptionValue', 'NoncontrollingInterestInVariableInterestEntity', 'FinanceLeaseLiability', 'FinanceLeaseLiabilityCurrent', 'FinanceLeaseLiabilityNoncurrent', 'IncrementalCommonSharesAttributableToConversionOfPreferredStock']) {
    for (const rows of Object.values(facts[key].units)) {
      for (const row of rows) row.val = 0
    }
  }
  facts.MinorityInterest = { ...structuredClone(facts.NoncontrollingInterestInVariableInterestEntity), label: 'Synthetic consolidated noncontrolling interest' }
  return acquisition
}

// Hypothetical review of the synthetic disclosures, isolated from production.
export function simplifiedValuationProfile(symbol = 'GOOGL') {
  const assumptions = getOperatingValuationAssumptions(symbol)
  return assumptions && { ...assumptions, disclosureReview: {
    accessionNumber: '0001652044-26-000084',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1652044/000165204426000084/goog-20260930.htm',
    shareRights: 'COMMON_ECONOMIC_RIGHTS_RECONCILED', convertibleSecurities: 'NO_UNMODELED_CONVERTIBLE_SECURITIES',
    reinvestmentCommitments: 'MATERIAL_COMMITMENTS_RECONCILED', operatingLeases: 'OPERATING_LEASE_CASH_FLOWS_RECONCILED',
    financing: 'EQUITY_CASH_FLOW_DEBT_AND_NONOPERATING_ASSETS_RECONCILED',
  } }
}