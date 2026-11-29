import { describe, expect, it } from 'vitest'
import {
  FUNDAMENTAL_FILING_PROFILES,
  FUNDAMENTAL_ISSUERS,
  FUNDAMENTAL_SUPPORT_STATES,
  getFundamentalIssuerRecord,
  getSupportedFundamentalIdentity,
} from '../lib/research/fundamentalIssuerRegistry.js'
import { getFundamentalIdentity } from '../lib/market/longTermWatchlist.js'

describe('Fundamental issuer registry', () => {
  it('binds supported domestic issuers to SEC identity, exchange, MIC and filing profile', () => {
    expect(FUNDAMENTAL_ISSUERS.filter((item) => item.supportState === FUNDAMENTAL_SUPPORT_STATES.SUPPORTED).map((item) => item.symbol))
      .toEqual(['AAPL', 'MSFT', 'NVDA', 'SOUN', 'RKLB', 'BBAI', 'JOBY', 'ACHR', 'MSTR'])
    expect(getSupportedFundamentalIdentity('msft')).toMatchObject({
      cik: '0000789019', issuer: 'MICROSOFT CORP', tickers: ['MSFT'], exchange: 'Nasdaq', mic: 'XNAS',
      filingProfile: FUNDAMENTAL_FILING_PROFILES.US_DOMESTIC,
      filingForms: { annual: ['10-K', '10-K/A'], interim: ['10-Q', '10-Q/A'] },
      identityEvidence: { authority: 'SEC', sourceUrl: 'https://www.sec.gov/files/company_tickers_exchange.json' },
    })
    expect(getFundamentalIdentity('NVDA')).toBe(getSupportedFundamentalIdentity('NVDA'))
    expect(Object.isFrozen(getFundamentalIdentity('AAPL'))).toBe(true)
  })

  it('records verified foreign issuer identities without forcing unsupported domestic assumptions', () => {
    expect(getFundamentalIssuerRecord('NU')).toMatchObject({
      cik: '0001691493', issuer: 'Nu Holdings Ltd.', exchange: 'NYSE', mic: 'XNYS',
      filingProfile: FUNDAMENTAL_FILING_PROFILES.FOREIGN_PRIVATE_ISSUER,
      supportState: FUNDAMENTAL_SUPPORT_STATES.FILING_PROFILE_PENDING,
      filingForms: { annual: ['20-F', '20-F/A'], interim: ['6-K', '6-K/A'] },
    })
    expect(getSupportedFundamentalIdentity('NU')).toBeNull()
    expect(getFundamentalIdentity('NU')).toBeNull()
  })

  it('keeps SPCX research-only and leaves identities absent when SEC exchange evidence did not verify them', () => {
    expect(getFundamentalIssuerRecord('SPCX')).toMatchObject({
      cik: '0001181412', issuer: 'SPACE EXPLORATION TECHNOLOGIES CORP', exchange: 'Nasdaq', mic: 'XNAS',
      supportState: FUNDAMENTAL_SUPPORT_STATES.RESEARCH_ONLY,
    })
    expect(getSupportedFundamentalIdentity('SPCX')).toBeNull()
    expect(getFundamentalIssuerRecord('OTCM')).toBeNull()
    expect(getFundamentalIssuerRecord('VTI')).toBeNull()
    expect(getFundamentalIssuerRecord('QQQ')).toBeNull()
  })
})
