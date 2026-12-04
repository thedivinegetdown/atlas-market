import { workspaceApiClient } from '../api/workspaceApiClient.js'
import { usePaperReport } from './usePaperPerformanceReview.js'

const loadLearning = (options) => workspaceApiClient.getPaperLearningEvidence(options)

export function usePaperLearning(options = {}) {
  const { value, ...state } = usePaperReport(loadLearning, { ...options, fallback: 'Unable to load paper learning evidence' })
  return { evidence: value, ...state }
}
