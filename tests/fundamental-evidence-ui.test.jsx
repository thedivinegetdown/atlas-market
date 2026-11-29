import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import SymbolResearchWorkspace from '../src/workspaces/Research/SymbolResearchWorkspace.jsx'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'
import { assertNotProvisionalEvidence } from '../lib/research/rejectProvisionalEvidence.js'
import { APPLE_IDENTITY, RETRIEVED_AT, appleAcquisitionFixture, appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { researchOverview } from './helpers/provisionalResearchFixtures.js'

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
})

describe('Owner Fundamental Evidence presentation', () => {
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
    expect(thesis.querySelectorAll('a[href^="https://www.sec.gov/Archives/edgar/data/320193/"]')).toHaveLength(6)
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
})
