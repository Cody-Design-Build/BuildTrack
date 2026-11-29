// Settings → Document templates. The page itself (./BundleSettings.tsx) and the bundle rules it
// uses load when it opens, so the app's first load doesn't carry them.
import { lazy, Suspense } from 'react';

const BundleSettings = lazy(() => import('./BundleSettings'));

export function TemplateSettings() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground" role="status">Loading…</p>}>
      <BundleSettings />
    </Suspense>
  );
}
