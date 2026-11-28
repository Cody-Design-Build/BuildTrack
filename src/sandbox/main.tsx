// A sandboxed plugin's screen (/sandbox.html in an iframe without allow-same-origin). It runs on an
// opaque origin, so it has no session, storage or cookies, and can't reach the app or the database.
// The app sends it the plugin's code, the records the plugin declared and the current look; the
// plugin's changes go back to the app as messages, and the app checks them (src/plugins/loader.tsx).
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { StrictMode, useEffect, useMemo, useSyncExternalStore, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '../index.css';
import { kit, scopeFor, ScopeContext, type RecordChange } from '../plugins/kit';
import type { FrameState, FrameTheme, FromFrame, Slot, ToFrame } from '../plugins/bridge';
import { importPlugin } from '../plugins/bridge';
import { manifestOf, SCREENS, slotOf } from '../plugins/installed';
import { iconName } from '../plugins/kit-icon-name';
import type { Plugin } from '../plugins/sdk';

(globalThis as unknown as { __buildtrack: unknown }).__buildtrack = { kit, React, jsxRuntime };

const post = (m: FromFrame) => window.parent.postMessage(m, '*');

function applyTheme(t: FrameTheme) {
  const root = document.documentElement;
  root.className = t.className;
  for (const a of Array.from(root.attributes)) if (a.name.startsWith('data-') && !(a.name in t.attrs)) root.removeAttribute(a.name);
  for (const [k, v] of Object.entries(t.attrs)) root.setAttribute(k, v);
  root.setAttribute('style', t.style);
  let el = document.getElementById('bt-frame-theme');
  if (!el) {
    el = document.createElement('style');
    el.id = 'bt-frame-theme';
    document.head.appendChild(el);
  }
  el.textContent = t.css.join('\n');
}

/** The plugin's screen that a slot names. */
function screenFor(p: Plugin, slot: Slot): ComponentType<FrameState['props']> | undefined {
  const same = JSON.stringify(slot);
  for (const k of SCREENS) {
    const found = (p[k] as { component: ComponentType<FrameState['props']> }[] | undefined)?.find((s, i) => JSON.stringify(slotOf(k, s, i)) === same);
    if (found) return found.component;
  }
  return undefined;
}

/** Reports the content's height, so the app can size the frame. */
function useHeight() {
  useEffect(() => {
    const report = () => post({ bt: 'height', height: document.documentElement.scrollHeight });
    const o = new ResizeObserver(report);
    o.observe(document.body);
    report();
    return () => o.disconnect();
  }, []);
}

// The latest state from the app (records, page, person), kept for the screen.
let lastState: FrameState | null = null;
const stateListeners = new Set<() => void>();
const onState = (fn: () => void) => {
  stateListeners.add(fn);
  return () => void stateListeners.delete(fn);
};

/** Shown only once the first state has come (see below). */
function Frame({ plugin, slot }: { plugin: Plugin; slot: Slot }) {
  const state = useSyncExternalStore(onState, () => lastState!);
  useHeight();
  const scope = useMemo(
    () =>
      scopeFor(plugin, {
        data: state.data,
        // shown straight away here; the app checks and saves it, and sends the result back
        change: (changes: RecordChange[]) => post({ bt: 'change', changes: JSON.parse(JSON.stringify(changes)) }),
        costEntries: () => state.costEntries,
        me: state.me,
        location: { path: state.location.path, params: state.location.params, query: new URLSearchParams(state.location.search) },
        navigate: (to: string) => post({ bt: 'navigate', to }),
      }),
    [plugin, state],
  );
  const Screen = screenFor(plugin, slot);
  if (!Screen) return <p className="p-4 text-sm text-muted-foreground">This plugin has no screen here.</p>;
  return (
    <ScopeContext.Provider value={scope}>
      <Screen {...state.props} />
    </ScopeContext.Provider>
  );
}

class Boundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    post({ bt: 'error', message: error.message });
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

let started = false;
window.addEventListener('message', async (e) => {
  if (e.source !== window.parent) return;
  const m = e.data as ToFrame;
  if (m?.bt === 'theme') applyTheme(m.theme);
  if (m?.bt === 'state') {
    lastState = m.state;
    stateListeners.forEach((fn) => fn());
  }
  if (m?.bt !== 'load' || started) return;
  started = true;
  try {
    const plugin = await importPlugin(m.code);
    if (m.slot.kind === 'inspect') {
      post({ bt: 'manifest', manifest: JSON.parse(JSON.stringify(manifestOf(plugin, iconName))) });
      return;
    }
    if (m.css) kit.addStyles(plugin.id, m.css);
    // wait for the first state, then show the screen
    if (!lastState) await new Promise<void>((resolve) => { const stop = onState(() => { stop(); resolve(); }); });
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <Boundary>
          <Frame plugin={plugin} slot={m.slot} />
        </Boundary>
      </StrictMode>,
    );
  } catch (err) {
    post({ bt: 'error', message: err instanceof Error ? err.message : String(err) });
  }
});
post({ bt: 'ready' });
