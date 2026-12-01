// Pushes debounced Db snapshots to BuildTrack Desktop's main process so the local
// ~/BuildTrack/ Markdown mirror and local 127.0.0.1 MCP server stay up to date. Renders nothing.
import { useEffect } from 'react';
import { desktop, isDesktop } from '../desktop';
import { useStore } from '../store';

const SYNC_DEBOUNCE_MS = 1500;

function DesktopMirrorSyncInner() {
  const { db } = useStore();

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void desktop()?.pushDbSnapshot({ db }).catch(() => {});
    }, SYNC_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [db]);

  return null;
}

export function DesktopMirrorSync() {
  if (!isDesktop()) return null;
  return <DesktopMirrorSyncInner />;
}
