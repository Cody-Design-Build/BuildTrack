// Reactive React hooks over src/desktop.ts so browser tabs update live when
// BuildTrack Local Companion connects or disconnects.
import { useSyncExternalStore } from 'react';
import { desktop, subscribeDesktopBridge, type DesktopBridge } from './desktop';

export function useDesktopBridge(): DesktopBridge | undefined {
  return useSyncExternalStore(subscribeDesktopBridge, desktop, () => undefined);
}

export function useIsDesktop(): boolean {
  return useDesktopBridge() !== undefined;
}
