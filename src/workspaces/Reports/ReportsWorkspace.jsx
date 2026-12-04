import { WorkspacePage } from '../../components/workspace/WorkspacePage.jsx'
import { ReportSections } from './reportSections.jsx'

export default function ReportsWorkspace() {
  return (
    <WorkspacePage title="Reports" description="Investment review follow-up, paper results, and historical reports.">
      <ReportSections />
    </WorkspacePage>
  )
}

