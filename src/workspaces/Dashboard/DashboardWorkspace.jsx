import { WorkspacePage } from '../../components/workspace/WorkspacePage.jsx'
import { DashboardSections } from './dashboardSections.jsx'
import { selectDashboardSummary } from './dashboardSelectors.js'

export default function DashboardWorkspace() {
  return (
    <WorkspacePage title="Dashboard" description="Long-term investment research first, with separate market, portfolio, alert, system, and paper-trading context.">
      <DashboardSections summary={selectDashboardSummary()} />
    </WorkspacePage>
  )
}

