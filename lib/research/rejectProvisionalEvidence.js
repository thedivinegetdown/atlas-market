// Reject before compact/allowlist normalization can discard authority markings.
export function assertNotProvisionalEvidence(value) {
  const seen = new Set()
  function visit(item) {
    if (typeof item === 'string' && /PROVISIONAL_RESEARCH|provisional-research-v1/.test(item)) throw new Error('Provisional Research cannot be promoted into governed evidence')
    if (typeof item === 'string' && /FUNDAMENTAL_RESEARCH_EVIDENCE|fundamental-evidence-packet-v1/.test(item)) throw new Error('Fundamental Research cannot be promoted into governed evidence')
    if (typeof item === 'string' && /FUND_RESEARCH_EVIDENCE|issuer-fund-evidence-v1/.test(item)) throw new Error('Fund Research cannot be promoted into governed evidence')
    if (!item || typeof item !== 'object' || seen.has(item)) return
    seen.add(item)
    if (Object.hasOwn(item, 'provisionalResearch')) throw new Error('Provisional Research cannot be promoted into governed evidence')
    if (Object.hasOwn(item, 'fundamentalEvidence')) throw new Error('Fundamental Research cannot be promoted into governed evidence')
    if (Object.hasOwn(item, 'fundEvidence')) throw new Error('Fund Research cannot be promoted into governed evidence')
    Object.values(item).forEach(visit)
  }
  visit(value)
}
