import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import SymbolResearchWorkspace from '../src/workspaces/Research/SymbolResearchWorkspace.jsx'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'
import { assertNotProvisionalEvidence } from '../lib/research/rejectProvisionalEvidence.js'
import { getFundResearchEvidence } from '../lib/research/fundEvidenceRegistry.js'
import { workspaceApiClient } from '../src/api/workspaceApiClient.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture, appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { researchOverview } from './helpers/provisionalResearchFixtures.js'
import { microsoftEarningsPacket } from './fixtures/secMicrosoftEarningsFixture.js'
import { seaAnnualPacket } from './fixtures/secSeaAnnualFixture.js'
import { checkPointAnnualPacket } from './fixtures/secCheckPointAnnualFixture.js'

let root
let container
const evidence = () => buildFundamentalEvidencePacket({ symbol: 'AAPL', identity: APPLE_IDENTITY, acquisition: appleAcquisitionFixture(), generatedAt: RETRIEVED_AT })
const filingEvidence = () => buildFilingDocumentEvidence({ identity: { ...APPLE_IDENTITY, symbol: 'AAPL' },
  filing: { accessionNumber: '0000320193-24-000123', form: '10-K', filed: '2024-11-01', reportDate: '2024-09-28', primaryDocument: 'aapl-20240928.htm' },
  documentResult: { ok: true, text: appleAnnualFilingHtmlFixture(), sourceUrl: 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm', retrievedAt: RETRIEVED_AT } })

function render(element) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(element))
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Owner Fundamental Evidence presentation', () => {
  it('renders balanced model-selected evidence with source classifications and unresolved research', async () => {
    const sourceUrl=filingEvidence().filing.sourceUrl
    const source={id:'margin',label:'Annual operating margin',value:31.4,unit:'percent',periodEnd:'2024-09-28',sourceUrl,classification:'DETERMINISTIC_CALCULATION'}
    const support={id:'growth',text:'Review reported positive operating profitability.',sources:[source]}
    const risk={id:'risks',text:'Review disclosed competitive risks.',sources:[{...source,id:'risk',label:'Risk factors',value:undefined,classification:'ISSUER_REPORTED_DISCLOSURE'}]}
    const request=vi.spyOn(workspaceApiClient,'analyzeInvestmentResearch').mockResolvedValue({symbol:'AAPL',status:'AVAILABLE',model:{name:'fixture-model'},highlights:[support],analysis:{support,counterargument:risk,review:null},evidenceQuality:{classifications:{DETERMINISTIC_CALCULATION:1,ISSUER_REPORTED_DISCLOSURE:1},missingCount:1},missing:['independent competitive durability']})
    render(<SymbolResearchWorkspace symbol="AAPL" initialFundamentalEvidence={evidence()} initialFilingDocumentEvidence={filingEvidence()} autoLoad={false}/>)
    const panel=container.querySelector('#business-quality-evidence')
    const analyze=[...panel.querySelectorAll('button')].find(button=>button.textContent.includes('Review filing and financial evidence'))
    await act(async()=>analyze.click())
    expect(request).toHaveBeenCalledWith('AAPL')
    const focus=panel.querySelector('select')
    await act(async()=>{focus.value='valuation';focus.dispatchEvent(new Event('change',{bubbles:true}))})
    await act(async()=>analyze.click())
    expect(request).toHaveBeenLastCalledWith('AAPL','valuation')
    expect(panel.textContent).toContain('Evidence supporting further research')
    expect(panel.textContent).toContain('Counterargument and risks')
    expect(panel.textContent).toContain('Financial calculation')
    expect(panel.textContent).toContain('Issuer disclosure')
    expect(panel.textContent).toContain('independent competitive durability')
    expect(panel.querySelector(`a[href="${sourceUrl}"]`)).toBeTruthy()
  })
  it('withdraws valuation-specific price conclusions in place when a listing-bound quote expires', () => {
    vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']}); vi.setSystemTime(new Date(RETRIEVED_AT))
    const overview=researchOverview()
    overview.quote={...overview.quote,symbol:'AAPL',price:200,instrumentIdentity:{mic:'XNAS',currency:'USD'},provenance:{...overview.quote.provenance,observedAt:RETRIEVED_AT,dataStatus:'LIVE',fallbackUsed:false}}
    render(<SymbolResearchWorkspace symbol="AAPL" initialOverview={overview} initialFundamentalEvidence={evidence()} autoLoad={false}/>)
    const panel=container.querySelector('#valuation-evidence')
    expect(panel.textContent).toContain('margin of safety · twelvedata')
    expect(panel.textContent).toContain('Reverse DCF implied annual FCF growth')
    act(()=>vi.advanceTimersByTime(90_001))
    expect(panel.textContent).not.toContain('margin of safety · twelvedata')
    expect(panel.textContent).toContain('Reverse DCF implied annual FCF growth: Unavailable')
    expect(panel.textContent).toContain('Intrinsic-value range')
  })
  it('renders issuer, filing, period, provenance, derivation and safety evidence responsively', () => {
    render(<SymbolResearchWorkspace symbol="AAPL" initialOverview={researchOverview()} initialFundamentalEvidence={evidence()} initialFilingDocumentEvidence={filingEvidence()} autoLoad={false} />)
    const panel = container.querySelector('#fundamental-evidence')
    expect(panel.textContent).toContain('Apple Inc.')
    expect(panel.textContent).toContain('SEC CIK 0000320193')
    expect(panel.textContent).toContain('Latest supported 10-K')
    expect(panel.textContent).toContain('Latest supported 10-Q')
    expect(panel.textContent).toContain('Revenue')
    expect(panel.textContent).toContain('Common shares outstanding')
    expect(panel.textContent).toContain('Operating margin')
    expect(panel.textContent).toContain('Debt to equity')
    expect(panel.textContent).toContain('Revenue annual growth')
    expect(panel.textContent).toContain('Annual SEC evidence history')
    expect(panel.textContent).toContain('Year to date')
    expect(panel.textContent).toContain('Derived: operatingCashFlow - capitalExpenditure')
    expect(panel.textContent).toContain('governed trading authority disabled')
    expect(panel.querySelectorAll('a[href^="https://www.sec.gov/Archives/edgar/data/320193/"]').length).toBeGreaterThan(2)
    expect(panel.querySelector('form')).toBeNull()
    const filing = container.querySelector('#business-quality-evidence')
    expect(filing.textContent).toContain('Business quality evidence')
    expect(filing.textContent).toContain('Business')
    expect(filing.textContent).toContain('Risk factors')
    expect(filing.textContent).toContain('Management discussion and analysis')
    expect(filing.textContent).toContain('untrusted evidence')
    expect(filing.textContent).toContain('AI instruction authority disabled')
    expect(filing.innerHTML).not.toContain('<script>')
    const valuation = container.querySelector('#valuation-evidence')
    expect(valuation.textContent).toContain('Intrinsic-value range')
    expect(valuation.textContent).toContain('Bear, base and bull equity-value scenarios')
    expect(valuation.textContent).toContain('analyst assumptions are not market facts')
    expect(valuation.textContent).toContain('Base-scenario DCF sensitivity')
    expect(valuation.textContent).toContain('recommendation authority disabled')
    expect(valuation.querySelector('form')).toBeNull()
    const thesis = container.querySelector('#investment-thesis')
    expect(thesis.textContent).toContain('DRAFT EVIDENCE ONLY')
    expect(thesis.textContent).toContain('Thesis invalidation criteria')
    expect(thesis.textContent).toContain('Missing research (5)')
    expect(thesis.textContent).toContain('AI narrative disabled')
    expect(thesis.textContent).toContain('EVIDENCE COVERAGE INTERPRETATION')
    expect(thesis.querySelectorAll('[aria-label="Thesis financial facts"] a[href^="https://www.sec.gov/Archives/edgar/data/320193/"]')).toHaveLength(6)
    expect(thesis.querySelector('[aria-label="Evidence-backed thesis assessment"] a[href^="https://www.sec.gov/Archives/edgar/data/320193/"]')).not.toBeNull()
    expect(thesis.querySelector('form')).toBeNull()
    const css = readFileSync('src/workspaces/Research/SymbolResearchWorkspace.css', 'utf8')
    expect(css).toMatch(/fundamental-table-wrap[^}]*overflow-x:auto/)
    expect(css).toMatch(/@media \(max-width:760px\)[\s\S]*fundamental-status/)
  })

  it('keeps Fundamental Evidence outside governed opportunity authority', () => {
    const packet = evidence()
    expect(packet.boundaries.governedTradingAuthority).toBe(false)
    expect(() => assertNotProvisionalEvidence({ fundamentalEvidence: packet })).toThrow(/Fundamental Research/)
  })

  it('renders a disclosed research-only earnings valuation on Microsoft’s existing symbol route', () => {
    render(<SymbolResearchWorkspace symbol="MSFT" initialFundamentalEvidence={microsoftEarningsPacket()} autoLoad={false} />)
    const valuation = container.querySelector('#valuation-evidence')
    expect(valuation.textContent).toContain('Bear, base and bull historical earnings scenarios')
    expect(valuation.textContent).toContain('Fiscal year ended 2026-06-30')
    expect(valuation.textContent).toContain('Fiscal year ended 2025-06-30')
    expect(valuation.textContent).toContain('$13.64 of diluted GAAP EPS')
    expect(valuation.textContent).toContain('Research only.')
    expect(valuation.querySelectorAll('a[href^="https://www.sec.gov/Archives/edgar/data/789019/"]')).toHaveLength(3)
  })

  it('renders aligned finance-lease alternatives and the scoped valuation on the same route', () => {
    render(<SymbolResearchWorkspace symbol="MSFT" initialFundamentalEvidence={microsoftEarningsPacket({ complete: true })} autoLoad={false} />)
    const valuation = container.querySelector('#valuation-evidence')
    expect(valuation.textContent).toContain('Annual cash spending and finance leases')
    expect(valuation.textContent).toContain('After lease principal')
    expect(valuation.textContent).toContain('After new leased assets')
    expect(valuation.textContent).toContain('Bear, base and bull earnings and cash-flow scenarios')
    expect(valuation.textContent).toContain('other price, thesis and account evidence gates pass')
    expect(valuation.querySelector('a[href^="https://www.sec.gov/Archives/edgar/data/789019/"]')).not.toBeNull()
  })

  it('renders ETF-specific evidence while skipping company research and decision surfaces', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-04T21:51:00.000Z'))
    vi.spyOn(workspaceApiClient, 'getResearchHistory').mockResolvedValue({})
    vi.spyOn(workspaceApiClient, 'getGovernedReviewPreparationStatus').mockResolvedValue({})
    const companyResearch = vi.spyOn(workspaceApiClient, 'getFundamentalResearchEvidence').mockResolvedValue({})
    const thesisHistory = vi.spyOn(workspaceApiClient, 'getInvestmentThesisVersions').mockResolvedValue({})
    render(<SymbolResearchWorkspace symbol="QQQ" />)
    await act(async () => { await new Promise((resolve) => globalThis.setTimeout(resolve, 10)) })
    const panel = container.querySelector('#fund-evidence')
    expect(panel.textContent).toContain('Invesco QQQ Trust, Series 1')
    expect(panel.textContent).toContain('Annual expense ratio 0.18%')
    expect(panel.textContent).toContain('Full portfolio overlap is unavailable')
    expect(panel.querySelector('a[href="/research/VTI"]')).not.toBeNull()
    const overlap = [...panel.querySelectorAll('table')].find((table) => table.caption?.textContent === 'Weights of shared disclosed holdings')
    expect(overlap.textContent).toContain('QQQ · 2026-11-03')
    expect(overlap.textContent).toContain('VTI · 2026-09-30')
    const apple = [...overlap.tBodies[0].rows].find((row) => row.cells[0].textContent === 'AAPL')
    expect([...apple.cells].map((cell) => cell.textContent)).toEqual(['AAPL', '8.13%', '6.64%'])
    expect(container.querySelector('#valuation-evidence')).toBeNull()
    expect(container.querySelector('#long-term-decision-intelligence')).toBeNull()
    expect(workspaceApiClient.getResearchHistory).toHaveBeenCalledOnce()
    expect(companyResearch).not.toHaveBeenCalled()
    expect(thesisHistory).not.toHaveBeenCalled()
  })

  it('integrates a VTI allocation plan on the fund route without company valuation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
    const request = vi.spyOn(workspaceApiClient, 'getLongTermDecisionIntelligence').mockResolvedValue({
      recommendation: 'BUY', recommendationEligibility: 'ELIGIBLE_FOR_HUMAN_REVIEW', evidenceQuality: { completeness: '5/5', consistency: 'CONSISTENT', freshness: 'AGING' },
      price: { symbol: 'VTI', value: 400, source: 'fixture-provider', asOf: '2026-11-29T12:00:00Z',
        expiresAt: '2026-11-29T12:01:30Z', mic: 'ARCX', currency: 'USD', dataStatus: 'LIVE' },
      fundAllocation: { targetPercent: 60, currentPercent: 0, indexName: 'Morningstar US Total Market Index', indexSourceUrl: 'https://www.sec.gov/index',
        expensePercent: 0.03, feeSourceUrl: 'https://investor.vanguard.com/fund-fees', holdingsAsOfDate: '2026-08-31', holdingsSourceUrl: 'https://advisors.vanguard.com/fund-holdings' },
      missingEvidence: [], sizing: { status: 'OWNER_REPORTED_CONTEXT', proposedAmountUsd: 40, proposedShareQuantity: 0.1 },
    })
    vi.spyOn(workspaceApiClient, 'getLongTermRecommendationRecords').mockResolvedValue([])
    render(<SymbolResearchWorkspace symbol="VTI" autoLoad={false} />)
    const panel = container.querySelector('#long-term-decision-intelligence')
    expect(request).not.toHaveBeenCalled()
    await act(async () => panel.querySelector('button').click())
    expect(request).toHaveBeenCalledExactlyOnceWith('VTI')
    expect(panel.textContent).toContain('Reviewed VTI target 60.00%')
    expect(panel.textContent).toContain('$40.00 proposed')
    expect(panel.textContent).toContain('0.1 fractional shares')
    expect(panel.querySelector('a[href="https://www.sec.gov/index"]')).not.toBeNull()
    expect(container.querySelector('#valuation-evidence')).toBeNull()
  })

  it('shows Sea annual facts and interim metadata on the existing Research route', async () => {
    vi.spyOn(workspaceApiClient, 'getResearchHistory').mockResolvedValue({})
    vi.spyOn(workspaceApiClient, 'getGovernedReviewPreparationStatus').mockResolvedValue({})
    const companyResearch = vi.spyOn(workspaceApiClient, 'getFundamentalResearchEvidence').mockResolvedValue({ fundamentalEvidence: seaAnnualPacket() })
    const thesisHistory = vi.spyOn(workspaceApiClient, 'getInvestmentThesisVersions').mockResolvedValue({})
    render(<SymbolResearchWorkspace symbol="SE" />)
    await act(async () => { await new Promise((resolve) => globalThis.setTimeout(resolve, 10)) })
    const panel = container.querySelector('#fundamental-evidence')
    expect(panel.textContent).toContain('Latest supported 20-F')
    expect(panel.textContent).toContain('Latest 6-K metadata')
    expect(panel.textContent).toContain('1 ADS represents 1 Class A ordinary share')
    expect(panel.textContent).toContain('USD U.S. GAAP annual and balance-sheet facts')
    expect(panel.querySelector('[aria-label="Annual consolidated margins from Form 20-F"]').textContent).toContain('Operating margin')
    expect(panel.textContent).not.toContain('Quarterly')
    expect(panel.textContent).not.toContain('Year to date')
    expect(panel.querySelector('a[href*="000114036126015366/ef20067274_20f.htm"]')).not.toBeNull()
    expect(container.querySelector('#long-term-decision-intelligence')).toBeNull()
    expect(container.querySelector('#valuation-evidence')).toBeNull()
    expect(companyResearch).toHaveBeenCalledExactlyOnceWith('SE')
    expect(thesisHistory).not.toHaveBeenCalled()
  })

  it('shows the Check Point annual research profile without opening decision or valuation workflows', () => {
    render(<SymbolResearchWorkspace symbol="CHKP" initialFundamentalEvidence={checkPointAnnualPacket()} autoLoad={false} />)
    const panel = container.querySelector('#fundamental-evidence')
    expect(panel.textContent).toContain('The Nasdaq listing trades ordinary shares directly.')
    expect(panel.textContent).toContain('Latest supported 20-F')
    expect(panel.textContent).toContain('Latest 6-K metadata')
    const margins = panel.querySelector('[aria-label="Annual consolidated margins from Form 20-F"]')
    expect(margins.textContent).toContain('Free-cash-flow margin')
    expect(margins.querySelector('a[href*="000117891326001932/zk2634942.htm"]')).not.toBeNull()
    expect(panel.textContent).not.toContain('Quarterly')
    expect(panel.querySelector('a[href*="000117891326001932/zk2634942.htm"]')).not.toBeNull()
    expect(container.querySelector('#long-term-decision-intelligence')).toBeNull()
    expect(container.querySelector('#valuation-evidence')).toBeNull()
  })

  it('retains holdings dates, limits overlap to disclosed symbols and rejects fund research as governed evidence', () => {
    const fund = getFundResearchEvidence('VTI', '2026-11-29T12:00:00Z')
    expect(fund).toMatchObject({ identity: { mic: 'ARCX', cusip: '922908769' }, indexName: 'Morningstar US Total Market Index',
      expensePercent: 0.03, shownWeightPercent: 21.67, holdingsFreshness: { status: 'AGING', ageDays: 90 },
      overlap: { fullOverlapPercent: null, status: 'PARTIAL_DATED_SNAPSHOTS', otherSymbol: 'QQQ', sharedDisclosedSymbols: ['NVDA', 'AAPL', 'MSFT', 'AMZN'],
        sharedHoldings: expect.arrayContaining([{ symbol: 'AAPL', weightPercent: 6.3, otherWeightPercent: 8.13 }]) } })
    expect(getFundResearchEvidence('VOO')).toBeNull()
    expect(() => assertNotProvisionalEvidence({ quote: fund })).toThrow(/Fund Research/)
  })

  it('uses the SEC-filed VTI holdings only from their review and retains the prior snapshot for older evaluations', () => {
    const before = getFundResearchEvidence('VTI', '2026-12-04T21:50:30.999Z')
    const after = getFundResearchEvidence('VTI', '2026-12-04T21:50:31.000Z')
    expect(before.holdings.asOfDate).toBe('2026-08-31')
    expect(after.holdings).toMatchObject({ asOfDate: '2026-09-30', coverage: 'DISCLOSED_TOP_HOLDINGS',
      sourceUrl: 'https://www.sec.gov/Archives/edgar/data/36405/000003640526000663/vg_morntotalstockmkt.htm' })
    expect(after.holdings.holdings.map(({ symbol, weightPercent }) => [symbol, weightPercent]))
      .toEqual([['NVDA', 7.15], ['AAPL', 6.64], ['MSFT', 5.2], ['AMZN', 3.31]])
    expect(after).toMatchObject({ shownWeightPercent: 22.3, holdingsFreshness: { status: 'AGING', usableThrough: '2027-01-28T23:59:59.999Z' },
      overlap: { otherAsOfDate: '2026-11-03', fullOverlapPercent: null } })
  })
})
