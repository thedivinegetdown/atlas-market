export const RESEARCH_OBSERVATION_ACCOUNT = 'atlas-research-only'
export const RESEARCH_OBSERVATION_DOMAIN = 'LONG_TERM_RESEARCH_OBSERVATION'
export const RESEARCH_OBSERVATION_VERSION = 'long-term-research-observation-evidence-v1'
export const RESEARCH_RECORD_KIND = 'long-term-research-observation-baseline-v1'
export const RESEARCH_SAMPLE_KIND = 'long-term-research-observation-sample-v1'
export const RESEARCH_EVIDENCE_ONLY = 'RESEARCH_EVIDENCE_ONLY'

export const RESEARCH_OBSERVATION_BOUNDARIES = Object.freeze({
  researchOnly: true, immutableOriginalEvidence: true, actualOwnerInvestment: false,
  simulatedFill: false, humanSaveReviewRequired: true, recommendationAuthority: false,
  governedTradingAuthority: false, brokerageConnected: false, automaticExecution: false, liveBrokerExecution: 'NEVER',
})

export function isResearchObservationScope(scope) {
  return scope?.accountId === RESEARCH_OBSERVATION_ACCOUNT && scope?.decisionDomain === RESEARCH_OBSERVATION_DOMAIN
}

export function isResearchObservationEvidence(evidence) {
  return isResearchObservationScope(evidence) && evidence.version === RESEARCH_OBSERVATION_VERSION
    && evidence.eligibility === 'RESEARCH_QUALIFIED' && evidence.boundaries?.researchOnly === true
    && evidence.boundaries?.actualOwnerInvestment === false && evidence.boundaries?.recommendationAuthority === false
    && evidence.boundaries?.automaticExecution === false && evidence.boundaries?.liveBrokerExecution === 'NEVER'
}
