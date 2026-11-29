import { describe, expect, it } from 'vitest'
import { buildLongTermDecisionIntelligence } from '../lib/intelligence/longTermDecisionIntelligence.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { microsoftEarningsPacket, MICROSOFT_RETRIEVED_AT } from './fixtures/secMicrosoftEarningsFixture.js'

describe('Microsoft historical earnings research valuation', () => {
  const assumptions = getValuationAssumptions('MSFT')

  it('uses reported comparative years and identifies the research-only method and assumptions', () => {
    const packet = microsoftEarningsPacket()
    expect(packet).toMatchObject({ status: 'DEGRADED', identity: { valid: true } })
    const result = buildValuationAnalysis({ packet, assumptions })
    expect(result).toMatchObject({ status: 'AVAILABLE', method: 'HISTORICAL_EARNINGS_MULTIPLE',
      basis: { referenceEps: 13.64, currentEps: { value: 17.95, end: '2026-06-30' } },
      intrinsicValueRange: { low: 218.24, base: 286.44, high: 368.28 },
      boundaries: { decisionEligible: false, recommendationAuthority: false, liveBrokerExecution: 'NEVER' } })
    const decision = buildLongTermDecisionIntelligence({ fundamentalEvidence: packet, valuation: result, generatedAt: MICROSOFT_RETRIEVED_AT })
    expect(decision.recommendation).toBe('INSUFFICIENT_EVIDENCE')
    expect(decision.missingEvidence.map(({ key }) => key)).toContain('valuation')
  })

  it('fails closed on ambiguous identity, mixed periods and incompatible EPS units', () => {
    for (const options of [{ cik: '789019-invalid' }, { ticker: 'AAPL' }, { entityName: 'Microsoft Holdings' }]) {
      expect(buildValuationAnalysis({ packet: microsoftEarningsPacket(options), assumptions }).status).toBe('INSUFFICIENT_EVIDENCE')
    }
    const packet = structuredClone(microsoftEarningsPacket())
    packet.metrics.dilutedEps.history.annual[1].unit = 'EUR/shares'
    expect(buildValuationAnalysis({ packet, assumptions }).issues).toContain('fresh_aligned_annual_diluted_eps_history_required')
    packet.metrics.dilutedEps.history.annual[1].unit = 'USD/shares'
    packet.metrics.dilutedEps.history.annual[1].end = '2024-06-30'
    expect(buildValuationAnalysis({ packet, assumptions }).status).toBe('INSUFFICIENT_EVIDENCE')
  })
})
