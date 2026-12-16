import { useEffect, useState } from 'react';
import Drawer from './Drawer';
import { ConnectionList, SUBTITLE } from './ConnectionsPanel';

/**
 * Connections side panel. Mounted once in App.jsx; opened by any page's
 * Utilities panel through the OPEN_CONNECTIONS_EVENT window event (same
 * window-event pattern the Utilities panels already use).
 */
export const OPEN_CONNECTIONS_EVENT = 'alis-hub:open-connections';
const CLOSE_UTILITIES_EVENT = 'alis-hub:close-utilities'; // kept in sync with the dashboards' constant

export function ConnectionsDrawer() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_CONNECTIONS_EVENT, show);
    return () => window.removeEventListener(OPEN_CONNECTIONS_EVENT, show);
  }, []);
  if (!open) return null;
  return (
    <Drawer title="Connections" subtitle={SUBTITLE} onClose={() => setOpen(false)}>
      <ConnectionList />
    </Drawer>
  );
}

/** Button for a page's Utilities panel: closes that panel and opens Connections. */
export function ConnectionsButton() {
  return (
    <button
      type="button"
      className="btn btn-sm btn-secondary self-start"
      onClick={() => {
        window.dispatchEvent(new CustomEvent(CLOSE_UTILITIES_EVENT));
        window.dispatchEvent(new CustomEvent(OPEN_CONNECTIONS_EVENT));
      }}
    >
      Connections
    </button>
  );
}
