import { useSurfaceDestinations, SurfaceDestinations } from './components/SurfaceDestinations';
import { PublishedSurfaces } from './PublishedSurfaces';
import { useSurfaces } from './useSurfaces';
import { viewLinks } from './surface';
import { ActiveViewProvider } from './useActiveView';
import { AgentPage, AgentProvider, nativeAgent } from './components/NativeAgent';
import { BasePilotProvider } from "./components/BasePilot";
import { Fragment, StrictMode, useLayoutEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, matchPath, useLocation } from 'react-router-dom';
import { StoreProvider, useStore } from './store';
import { Shell } from './components/Layout';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Placeholder } from './components/Placeholder';
import SettingsPage from './pages/Settings';
import AgentConsent from './pages/AgentConsent';
import AgentCode from './pages/AgentCode';
import SharePage from './pages/SharePage';
import '@fontsource-variable/inter';
import './index.css';
import '@xterm/xterm/css/xterm.css';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/nunito';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans/700.css';
import { initAppearance } from './appearance';
import { AppearanceSync } from './components/AppearanceSync';
import { CloudGate } from './components/CloudGate';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { PLUGINS } from './plugins';
import { installedPlugins, registerPlugins, setChoices, usePlugins } from './plugins/registry';
import { NavigationTracker } from './navigation';

const isShareRoute = window.location.pathname.startsWith('/share/');
if (!isShareRoute) {
  initAppearance();
}
registerPlugins(PLUGINS);

/** Keeps the plugin registry on the company's saved choices (they sync like any other data). */
function PluginChoicesSync({ children }: { children: ReactNode }) {
  const { db } = useStore();
  useLayoutEffect(() => setChoices(db.plugins), [db.plugins]);
  return children;
}

function NotFound() {
  const { pathname } = useLocation();
  const owner = installedPlugins().find((p) => p.routes?.some((r) => matchPath(r.path, pathname)));
  if (owner) return <Placeholder title={owner.name} text={`The ${owner.name} feature is turned off.`} />;
  return <Placeholder title="Not found" text="That page doesn't exist." />;
}

/** Pages come from the plugins that are on; settings is part of the app itself. */
function AppRoutes() {
  const plugins = usePlugins();
  const location = useLocation();
  const { items } = useSurfaces();
  const available = useSurfaceDestinations();
  // Only a fresh home visit uses the preference. Leave bookmarks and explicit navigation alone.
  const [landing] = useState(() => location.key === 'default' && location.pathname === '/' &&
    !location.search && !location.hash && !location.state ? items?.find(item => item.isDefault)?.id : undefined);
  const start = landing && location.key === 'default' && items?.find(item => item.id === landing);
  if (start) {
    const surface = start.versions[0];
    const first = viewLinks(surface, available)[0]?.page;
    if (first && (surface.layout !== 'conversation' || nativeAgent))
      return <Navigate replace to={`/surface/${start.id}/${first.id}`} />;
  }
  return (
    <Routes>
      {plugins.flatMap((p) => p.routes ?? []).map(({ path, component: Page }) => (
        <Route key={path} path={path} element={<Page />} />
      ))}
      {nativeAgent && <Route path="/agent" element={<AgentPage />} />}
      <Route path="/settings" element={<SettingsPage />} />
      <Route path="/oauth/consent" element={<AgentConsent />} />
      <Route path="/profile" element={<Navigate replace to="/settings?section=profile" />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

const AppWorkspace = nativeAgent ? AgentProvider : Fragment;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
    {/* standalone public pages shown signed in or not, without the company's data */}
    {isShareRoute ? <SharePage /> :
    window.location.pathname === '/oauth/code' ? <AgentCode /> : (
    <CloudGate>{(initial) => (
    <StoreProvider initial={initial}>
      <PluginChoicesSync>
      <BrowserRouter useTransitions={false}>
        <NavigationTracker />
        <TooltipProvider delayDuration={300}>
        <AppearanceSync />
        <BasePilotProvider><PublishedSurfaces><SurfaceDestinations><ActiveViewProvider><AppWorkspace><Shell>
          <AppRoutes />
        </Shell></AppWorkspace></ActiveViewProvider></SurfaceDestinations></PublishedSurfaces></BasePilotProvider>
        </TooltipProvider>
      </BrowserRouter>
      </PluginChoicesSync>
    </StoreProvider>
    )}</CloudGate>
    )}
    </AppErrorBoundary>
  </StrictMode>,
);
