export const FUNDAMENTAL_FILING_PROFILES = Object.freeze({
  US_DOMESTIC: 'US_DOMESTIC',
  FOREIGN_PRIVATE_ISSUER: 'FOREIGN_PRIVATE_ISSUER',
})

export const FUNDAMENTAL_SUPPORT_STATES = Object.freeze({
  SUPPORTED: 'SUPPORTED',
  ANNUAL_RESEARCH_SUPPORTED: 'ANNUAL_RESEARCH_SUPPORTED',
  FILING_PROFILE_PENDING: 'FILING_PROFILE_PENDING',
  RESEARCH_ONLY: 'RESEARCH_ONLY',
})

const SEC_EXCHANGE_SOURCE = 'https://www.sec.gov/files/company_tickers_exchange.json'
const SEC_IDENTITY_VERIFIED_AT = '2026-11-29T17:17:14.236Z'
const VERIFIED_ARCHIVE_FILINGS = Object.freeze([
  Object.freeze({ cik: '0000789019', accessionNumber: '0001193125-26-323660', form: '10-K', primaryDocument: 'msft-20260630.htm',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/0001193125-26-323660-index.htm' }),
])

const FORM_FAMILIES = Object.freeze({
  [FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC]: Object.freeze({
    annual: Object.freeze(['10-K', '10-K/A']),
    interim: Object.freeze(['10-Q', '10-Q/A']),
  }),
  [FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER]: Object.freeze({
    annual: Object.freeze(['20-F', '20-F/A']),
    interim: Object.freeze(['6-K', '6-K/A']),
  }),
})

function issuer(definition) {
  const filingForms = FORM_FAMILIES[definition.filingProfile]
  return Object.freeze({
    ...definition,
    tickers: Object.freeze([...definition.tickers]),
    verifiedFilingNames: Object.freeze((definition.verifiedFilingNames ?? []).map((name) => Object.freeze({ ...name }))),
    filingForms,
    identityEvidence: Object.freeze({
      authority: 'SEC',
      sourceUrl: SEC_EXCHANGE_SOURCE,
      verifiedAt: SEC_IDENTITY_VERIFIED_AT,
    }),
  })
}

// Identity names intentionally preserve the SEC exchange-file spelling. Display
// names remain a separate Watchlist concern and cannot relax issuer binding.
export const FUNDAMENTAL_ISSUERS = Object.freeze([
  issuer({ symbol: 'AAPL', regulator: 'SEC', cik: '0000320193', issuer: 'Apple Inc.', tickers: ['AAPL'], exchange: 'Nasdaq', mic: 'XNAS', filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC, supportState: FUNDAMENTAL_SUPPORT_STATES.SUPPORTED }),
  issuer({ symbol: 'MSFT', regulator: 'SEC', cik: '0000789019', issuer: 'MICROSOFT CORP', tickers: ['MSFT'], exchange: 'Nasdaq', mic: 'XNAS',
    verifiedFilingNames: [{ name: 'Microsoft Corporation', sourceUrl: 'https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/R1.htm' }],
    filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC, supportState: FUNDAMENTAL_SUPPORT_STATES.SUPPORTED }),
  issuer({ symbol: 'NVDA', regulator: 'SEC', cik: '0001045810', issuer: 'NVIDIA CORP', tickers: ['NVDA'], exchange: 'Nasdaq', mic: 'XNAS', filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC, supportState: FUNDAMENTAL_SUPPORT_STATES.SUPPORTED }),
  issuer({ symbol: 'SOUN', regulator: 'SEC', cik: '0001840856', issuer: 'SOUNDHOUND AI, INC.', tickers: ['SOUN'], exchange: 'Nasdaq', mic: 'XNAS', filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC, supportState: FUNDAMENTAL_SUPPORT_STATES.SUPPORTED }),
  issuer({ symbol: 'RKLB', regulator: 'SEC', cik: '0001819994', issuer: 'Rocket Lab Corp', tickers: ['RKLB'], exchange: 'Nasdaq', mic: 'XNAS', filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC, supportState: FUNDAMENTAL_SUPPORT_STATES.SUPPORTED }),
  issuer({ symbol: 'BBAI', regulator: 'SEC', cik: '0001836981', issuer: 'BigBear.ai Holdings, Inc.', tickers: ['BBAI'], exchange: 'NYSE', mic: 'XNYS', filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC, supportState: FUNDAMENTAL_SUPPORT_STATES.SUPPORTED }),
  issuer({ symbol: 'JOBY', regulator: 'SEC', cik: '0001819848', issuer: 'Joby Aviation, Inc.', tickers: ['JOBY'], exchange: 'NYSE', mic: 'XNYS', filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC, supportState: FUNDAMENTAL_SUPPORT_STATES.SUPPORTED }),
  issuer({ symbol: 'ACHR', regulator: 'SEC', cik: '0001824502', issuer: 'Archer Aviation Inc.', tickers: ['ACHR'], exchange: 'NYSE', mic: 'XNYS', filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC, supportState: FUNDAMENTAL_SUPPORT_STATES.SUPPORTED }),
  issuer({ symbol: 'MSTR', regulator: 'SEC', cik: '0001050446', issuer: 'Strategy Inc', tickers: ['MSTR'], exchange: 'Nasdaq', mic: 'XNAS', filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC, supportState: FUNDAMENTAL_SUPPORT_STATES.SUPPORTED }),

  issuer({ symbol: 'NU', regulator: 'SEC', cik: '0001691493', issuer: 'Nu Holdings Ltd.', tickers: ['NU'], exchange: 'NYSE', mic: 'XNYS',
    specializedResearch: Object.freeze({ category: 'LENDER', sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1691493/000129281426002166/nuform20f_2025.htm' }),
    filingProfile: FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER, supportState: FUNDAMENTAL_SUPPORT_STATES.FILING_PROFILE_PENDING }),
  issuer({ symbol: 'SE', regulator: 'SEC', cik: '0001703399', issuer: 'Sea Ltd', tickers: ['SE'], exchange: 'NYSE', mic: 'XNYS',
    verifiedFilingNames: [{ name: 'Sea Limited', sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1703399/000114036126015366/R1.htm' }],
    annualResearchProfile: Object.freeze({ taxonomy: 'us-gaap', currency: 'USD', financialPeriods: 'ANNUAL_20F_AND_INSTANT', interimDisclosures: 'METADATA_ONLY',
      listedSecurity: 'NYSE American depositary shares', listedSecurityRatio: '1 ADS represents 1 Class A ordinary share' }),
    filingProfile: FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER, supportState: FUNDAMENTAL_SUPPORT_STATES.ANNUAL_RESEARCH_SUPPORTED }),
  issuer({ symbol: 'MNDY', regulator: 'SEC', cik: '0001845338', issuer: 'monday.com Ltd.', tickers: ['MNDY'], exchange: 'Nasdaq', mic: 'XNAS', filingProfile: FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER, supportState: FUNDAMENTAL_SUPPORT_STATES.FILING_PROFILE_PENDING }),
  issuer({ symbol: 'CHKP', regulator: 'SEC', cik: '0001015922', issuer: 'CHECK POINT SOFTWARE TECHNOLOGIES LTD', tickers: ['CHKP'], exchange: 'Nasdaq', mic: 'XNAS',
    annualResearchProfile: Object.freeze({ taxonomy: 'us-gaap', currency: 'USD', financialPeriods: 'ANNUAL_20F_AND_INSTANT', interimDisclosures: 'METADATA_ONLY',
      listedSecurity: 'Nasdaq-listed ordinary shares', listedSecurityRatio: 'The Nasdaq listing trades ordinary shares directly.' }),
    filingProfile: FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER, supportState: FUNDAMENTAL_SUPPORT_STATES.ANNUAL_RESEARCH_SUPPORTED }),
  issuer({ symbol: 'STVN', regulator: 'SEC', cik: '0001849853', issuer: 'Stevanato Group S.p.A.', tickers: ['STVN'], exchange: 'NYSE', mic: 'XNYS', filingProfile: FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER, supportState: FUNDAMENTAL_SUPPORT_STATES.FILING_PROFILE_PENDING }),
  issuer({ symbol: 'WIX', regulator: 'SEC', cik: '0001576789', issuer: 'Wix.com Ltd.', tickers: ['WIX'], exchange: 'Nasdaq', mic: 'XNAS', filingProfile: FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER, supportState: FUNDAMENTAL_SUPPORT_STATES.FILING_PROFILE_PENDING }),
  issuer({ symbol: 'KARO', regulator: 'SEC', cik: '0001828102', issuer: 'Karooooo Ltd.', tickers: ['KARO'], exchange: 'Nasdaq', mic: 'XNAS', filingProfile: FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER, supportState: FUNDAMENTAL_SUPPORT_STATES.FILING_PROFILE_PENDING }),
  issuer({ symbol: 'IGIC', regulator: 'SEC', cik: '0001794338', issuer: 'International General Insurance Holdings Ltd.', tickers: ['IGIC'], exchange: 'Nasdaq', mic: 'XNAS',
    specializedResearch: Object.freeze({ category: 'INSURER', sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1794338/000179433826000012/igic-20251231.htm' }),
    filingProfile: FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER, supportState: FUNDAMENTAL_SUPPORT_STATES.FILING_PROFILE_PENDING }),

  issuer({ symbol: 'SPCX', regulator: 'SEC', cik: '0001181412', issuer: 'SPACE EXPLORATION TECHNOLOGIES CORP', tickers: ['SPCX'], exchange: 'Nasdaq', mic: 'XNAS', filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC, supportState: FUNDAMENTAL_SUPPORT_STATES.RESEARCH_ONLY }),
])

export function getFundamentalIssuerRecord(symbol) {
  const normalized = String(symbol ?? '').trim().toUpperCase()
  return FUNDAMENTAL_ISSUERS.find((item) => item.symbol === normalized) ?? null
}

export function getSupportedFundamentalIdentity(symbol) {
  const record = getFundamentalIssuerRecord(symbol)
  return record?.supportState === FUNDAMENTAL_SUPPORT_STATES.SUPPORTED ? record : null
}

export function getFundamentalResearchIdentity(symbol) {
  const record = getFundamentalIssuerRecord(symbol)
  return record && [FUNDAMENTAL_SUPPORT_STATES.SUPPORTED, FUNDAMENTAL_SUPPORT_STATES.ANNUAL_RESEARCH_SUPPORTED].includes(record.supportState) ? record : null
}

export function isVerifiedArchiveFiling({ cik, accessionNumber, form, primaryDocument }) {
  return VERIFIED_ARCHIVE_FILINGS.some((filing) => filing.cik === cik && filing.accessionNumber === accessionNumber
    && filing.form === form && filing.primaryDocument === primaryDocument)
}
