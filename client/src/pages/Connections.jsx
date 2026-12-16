import ConnectionsOverview from '../components/ConnectionsPanel';
import { OPEN_CONNECTIONS_EVENT } from '../components/ConnectionsDrawer';

// The Connections tab: sweep results and Gemini usage, full width. The sign-in/reconnect
// list is a side panel (ConnectionsDrawer, mounted in App.jsx) opened by "Manage connections"
// here or by the Utilities button on the dashboards.
export default function Connections() {
  return <ConnectionsOverview onManage={() => window.dispatchEvent(new CustomEvent(OPEN_CONNECTIONS_EVENT))} />;
}
