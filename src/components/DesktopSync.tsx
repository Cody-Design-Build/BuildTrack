// Pushes debounced Db snapshots to BuildTrack Local Companion so company-governed
// skills (~/.agents/skills/), candidate mail matching, and the optional Markdown mirror
// stay up to date. Renders nothing.
import { useEffect } from 'react';
import { useDesktopBridge } from '../useDesktop';
import { useStore } from '../store';

const SYNC_DEBOUNCE_MS = 1500;

export function DesktopMirrorSync() {
  const bridge = useDesktopBridge();
  const { db } = useStore();

  useEffect(() => {
    if (!bridge) return;
    const timer = window.setTimeout(() => {
      void bridge.pushDbSnapshot({ db }).catch(() => {});
    }, SYNC_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [bridge, db]);

  return null;
}
