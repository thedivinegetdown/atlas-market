import { summarizePaperRiskMultiples } from '../../lib/analytics/decisionQualityMonitor.js'
import { reviewPaperPerformance } from '../../lib/analytics/paperPerformanceReview.js'
import { buildForwardObservationStatus } from '../../lib/opportunities/forwardTest/forwardObservationEngine.js'
import { resolveCanonicalPaperEvidenceRepository } from '../../lib/opportunities/persistence/canonicalPaperEvidenceRepository.js'
import { requireAccountContext } from '../../lib/security/securityPolicyEngine.js'
import { createOrganizationAuthenticatedApiHandler } from './_shared/authApi.js'
import { readPaperPerformanceMeasurement } from './_shared/paperPerformanceMeasurement.js'
import { edge2BindingMatches, evaluateEdge2Activation } from '../../lib/opportunities/forwardTest/edge2ActivationContract.js'

function matchesManifest(outcome, manifest, activation) {
  const enrolledAt = Date.parse(outcome.forwardObservation?.enrolledAt)
  const closedAt = Date.parse(outcome.closedAt ?? outcome.evidenceTimestamp)
  return outcome.attribution?.status === 'COMPLETE'
    && outcome.accountId === activation.binding.accountId
    && outcome.forwardObservation?.experimentId === (manifest?.experiment?.experimentId ?? 'EDGE.2')
    && outcome.forwardObservation?.observationId === manifest?.observationId
    && outcome.forwardObservation?.manifestFingerprint === manifest?.manifestFingerprint
    && edge2BindingMatches(manifest?.activationBinding, activation)
    && edge2BindingMatches(outcome.forwardObservation?.activationBinding, activation)
    && Number.isFinite(enrolledAt) && enrolledAt >= Date.parse(activation.enrollment.startAt) && enrolledAt <= Date.parse(activation.enrollment.endAt)
    && Number.isFinite(closedAt) && closedAt >= enrolledAt && closedAt <= Date.parse(activation.enrollment.outcomeCutoffAt)
    && outcome.exitAttribution?.policyCompliant === true
    && outcome.exitAttribution?.countsTowardObservationMinimum === true
}

export function createPaperPerformanceReviewHandler({ ledgerRepository: providedLedgerRepository, opportunityRepository, env = process.env, ...options } = {}) {
  return createOrganizationAuthenticatedApiHandler(async ({ query, tenantContext, user, repository }) => {
    const accountId = requireAccountContext(query.accountId ?? 'paper-portfolio')
    const context = { tenantContext, accountId, userId: tenantContext.userId ?? user.id }
    const { asOf, measurement } = await readPaperPerformanceMeasurement({ context, repository,
      ledgerRepository: providedLedgerRepository, env, asOf: query.asOf })
    const review = reviewPaperPerformance(measurement.outcomes, { asOf, cohortIsolation: true, equityChronology: measurement.equityChronology })
    const reconciledOutcomes = review.cohortIsolation.status === 'COMPATIBLE'
      ? measurement.comparableOutcomes.filter(({ pnlReconciliation }) => pnlReconciliation.status === 'RECONCILED') : []
    const rNormalized = summarizePaperRiskMultiples(reconciledOutcomes, review.sample.completedTrades)
    const outcomeContract = { version: measurement.version, excludedOutcomes: measurement.excludedOutcomes,
      equityChronology: measurement.equityChronology, boundaries: measurement.boundaries }
    if (asOf) return { ...review, rNormalized, history: measurement.history, outcomeContract, forwardObservation: null }
    const evidenceRepository = opportunityRepository ?? (env.NODE_ENV === 'test' ? null : resolveCanonicalPaperEvidenceRepository({ persistenceRepository: repository, env }))
    const observation = evidenceRepository ? await evidenceRepository.getForwardObservationManifest({ ...context, experimentId: 'EDGE.2' }) : null
    const activation = evaluateEdge2Activation(evidenceRepository ? await evidenceRepository.getEdge2ActivationManifest?.(context) : null, { accountId })
    const snapshots = observation && activation.valid ? await evidenceRepository.listForwardEvidenceSnapshots({ ...context, observationId: observation.manifest.observationId }) : []
    const cohortOutcomes = observation && activation.valid ? measurement.outcomes.filter((outcome) => matchesManifest(outcome, observation.manifest, activation)) : []
    const cohortReview = reviewPaperPerformance(cohortOutcomes, { asOf: review.asOf, cohortIsolation: true, equityChronology: measurement.equityChronology })
    return {
      ...review,
      rNormalized,
      history: measurement.history,
      outcomeContract,
      forwardObservation: buildForwardObservationStatus({ manifest: observation?.manifest, manifestStatus: observation?.status, snapshots, outcomes: cohortOutcomes, performanceReview: cohortReview, experimentId: 'EDGE.2', activationDecision: activation }),
    }
  }, { allowedMethods: ['GET'], requiredPermission: 'dashboard.read', workspaceAction: 'read', routeId: 'paper-performance-review', env, ...options })
}

export const handler = createPaperPerformanceReviewHandler()
