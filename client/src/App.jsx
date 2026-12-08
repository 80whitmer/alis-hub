import { Routes, Route, NavLink } from 'react-router-dom';
import Dashboard from './pages/Dashboard';
import AccountHealthDashboard from './pages/AccountHealthDashboard';
import TeamAmDashboard from './pages/TeamAmDashboard';
import NewJob    from './pages/NewJob';
import JobDetail from './pages/JobDetail';
import FormMarkupApproval from './pages/FormMarkupApproval';
import KpiDashboard from './pages/KpiDashboard';
import WellnessScorecard from './pages/WellnessScorecard';
import UsageAuditDashboard from './pages/UsageAuditDashboard';
import CrmIdAuditDashboard from './pages/CrmIdAuditDashboard';
import CrmIdAuditBulkReport from './pages/CrmIdAuditBulkReport';
import AuditHistory from './pages/AuditHistory';
import EvaluationDetail from './pages/EvaluationDetail';
import OrganicAdd from './pages/OrganicAdd';
import Tasks from './pages/Tasks';
import Connections from './pages/Connections';
import { ConnectionsDrawer } from './components/ConnectionsDrawer';
import { version } from './version.json';

// Evaluation Lookup deliberately has no top-nav entry — it's not a
// standalone page destination anymore, it lives as a tile inside "+ New
// Job" (see NewJob.jsx's synthetic 'evaluation-lookup' selection, which
// swaps the Configuration section for this tool). The /evaluation-detail
// route below stays registered so that tile (and any existing bookmarks)
// still resolve, it's just not a nav link in its own right.
const nav = [
  { to: '/',        label: 'Dashboard' },
  { to: '/team-am', label: 'Team AM' },
  { to: '/jobs',    label: 'Job Board' },
  { to: '/new-job', label: '+ New Job'  },
  { to: '/organic-add', label: 'Organic Add' },
  { to: '/tasks', label: 'Tasks' },
  { to: '/connections', label: 'Connections' },
];

export default function App() {
  return (
    <div className="min-h-screen flex flex-col bg-neutral-50">
      {/* Top bar — Clean, professional header */}
      <header className="bg-white border-b border-neutral-200 px-6 py-4 flex items-center gap-8 shadow-sm">
        <span className="flex items-center gap-1.5">
          {/* Light-background horizontal wordmark per the brand guide —
              true aspect ratio (1970x928, 2.123:1), scaled by height only. */}
          <img src="/logo-horizontal.png" alt="alis" className="h-7 w-auto" />
          <span className="font-bold text-xl text-accent-500">hub</span>
        </span>
        <nav className="flex gap-8">
          {nav.map(({ to, label }) => (
            <NavLink
              key={to}
              to={to}
              end
              className={({ isActive }) =>
                `text-sm font-medium transition-colors ${
                  isActive
                    ? 'text-primary-600 border-b-2 border-accent-500 pb-2'
                    : 'text-neutral-600 hover:text-primary-600'
                }`
              }
            >
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="ml-auto text-xs text-neutral-500">
          v{version}
        </div>
      </header>

      <ConnectionsDrawer />

      {/* Page content — With proper spacing */}
      <main className="flex-1 px-6 py-8">
        <div className="container-wide">
          <Routes>
            <Route path="/"                    element={<AccountHealthDashboard />} />
            <Route path="/team-am"             element={<TeamAmDashboard />} />
            <Route path="/jobs"                element={<Dashboard />} />
            <Route path="/new-job"             element={<NewJob />}    />
            <Route path="/jobs/:id"            element={<JobDetail />} />
            <Route path="/form-markup/:jobId"  element={<FormMarkupApproval />} />
            <Route path="/qbr/:jobId"          element={<KpiDashboard />} />
            <Route path="/wellness/:jobId"     element={<WellnessScorecard />} />
            <Route path="/usage-audit/:jobId"  element={<UsageAuditDashboard />} />
            <Route path="/crm-id-audit/:jobId" element={<CrmIdAuditDashboard />} />
            <Route path="/crm-id-audit-bulk/:jobId" element={<CrmIdAuditBulkReport />} />
            <Route path="/audit-history/:jobId" element={<AuditHistory />} />
            <Route path="/organic-add"        element={<OrganicAdd />} />
            <Route path="/tasks"              element={<Tasks />} />
            <Route path="/connections"        element={<Connections />} />
            <Route path="/evaluation-detail" element={<EvaluationDetail />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}
