// Unit tests for per-user left sidebar customization (src/sidebarNav.ts).
import {
  addSidebarDivider,
  defaultSidebarPreferences,
  moveSidebarEntry,
  readSidebarPreferences,
  reconcileSidebarPreferences,
  removeSidebarDivider,
  resolveRenderedSidebar,
  resolveVisibleSidebarItems,
  sameSidebarPreferences,
  sidebarStorageKey,
  toggleSidebarItem,
  writeSidebarPreferences,
  type SidebarNavDescriptor,
  type StorageLike,
} from '../src/sidebarNav';

let passed = 0;
let failed = 0;

function check(cond: boolean, msg: string) {
  if (cond) {
    passed += 1;
    console.log(`✓ ${msg}`);
  } else {
    failed += 1;
    console.error(`✗ ${msg}`);
  }
}

function makeMemoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
}

interface TestNav extends SidebarNavDescriptor {
  label: string;
}

const SAMPLE_NAV: TestNav[] = [
  { to: '/', label: 'Home', group: 'operations', order: 0 },
  { to: '/jobs', label: 'Jobs', group: 'operations', order: 10 },
  { to: '/tasks', label: 'Tasks', group: 'operations', order: 15 },
  { to: '/contacts', label: 'Contacts', group: 'operations', order: 20 },
  { to: '/procurement', label: 'Procurement', group: 'operations', order: 40 },
  { to: '/schedule', label: 'Schedule', group: 'operations', order: 50 },
  { to: '/money', label: 'Financials', group: 'financials', order: 10 },
  { to: '/reports', label: 'Reports', group: 'insights', order: 10 },
  { to: '/changes', label: 'Changes', group: 'insights', order: 20 },
];

// 1. Default layout puts Financials above the dividing line, Reports & Changes below
{
  const defaults = defaultSidebarPreferences(SAMPLE_NAV);
  const rendered = resolveRenderedSidebar(null, SAMPLE_NAV);
  const tokens = rendered.map((e) => (e.kind === 'divider' ? '---' : e.item.label));
  check(
    tokens.join(',') === 'Home,Jobs,Tasks,Contacts,Procurement,Schedule,Financials,---,Reports,Changes',
    'default layout places Financials above the dividing line and Reports/Changes below it',
  );
  check(defaults.hidden.length === 0, 'default layout hides zero items');
}

// 2. Reordering items and moving dividing lines
{
  let prefs = defaultSidebarPreferences(SAMPLE_NAV);
  // Move Financials (index 6) up to index 1 (right after Home)
  prefs = moveSidebarEntry(prefs, 6, 1);
  // Move default divider (index 7) up to index 3 (after Home, Financials, Jobs)
  prefs = moveSidebarEntry(prefs, 7, 3);
  const tokens = resolveRenderedSidebar(prefs, SAMPLE_NAV).map((e) => (e.kind === 'divider' ? '---' : e.item.label));
  check(
    tokens.join(',') === 'Home,Financials,Jobs,---,Tasks,Contacts,Procurement,Schedule,Reports,Changes',
    'reordering items and moving a dividing line updates rendered sidebar order cleanly',
  );
}

// 3. Adding and removing dividing lines
{
  let prefs = defaultSidebarPreferences(SAMPLE_NAV);
  const added = addSidebarDivider(prefs, 2); // after Home, Jobs
  prefs = added.prefs;
  const tokensWithTwo = resolveRenderedSidebar(prefs, SAMPLE_NAV).map((e) => (e.kind === 'divider' ? '---' : e.item.label));
  check(
    tokensWithTwo.filter((t) => t === '---').length === 2 && tokensWithTwo[2] === '---',
    'adding a dividing line renders a second divider at the chosen position',
  );

  // Remove the original default divider
  prefs = removeSidebarDivider(prefs, 'divider-default');
  const tokensWithOne = resolveRenderedSidebar(prefs, SAMPLE_NAV).map((e) => (e.kind === 'divider' ? '---' : e.item.label));
  check(
    tokensWithOne.filter((t) => t === '---').length === 1 && tokensWithOne[2] === '---',
    'removing a dividing line deletes only that divider',
  );

  // Remove the remaining divider -> zero dividers
  prefs = removeSidebarDivider(prefs, added.id);
  const tokensWithNone = resolveRenderedSidebar(prefs, SAMPLE_NAV).map((e) => (e.kind === 'divider' ? '---' : e.item.label));
  check(
    !tokensWithNone.includes('---') && tokensWithNone.length === SAMPLE_NAV.length,
    'removing all dividing lines leaves a clean divider-free list',
  );
}

// 4. Hiding items and collapsing edge / adjacent dividers in rendered output
{
  let prefs = defaultSidebarPreferences(SAMPLE_NAV);
  // Hide Reports and Changes -> default divider becomes trailing and must NOT render
  prefs = toggleSidebarItem(prefs, '/reports', false);
  prefs = toggleSidebarItem(prefs, '/changes', false);
  const rendered = resolveRenderedSidebar(prefs, SAMPLE_NAV);
  check(
    rendered.every((e) => e.kind === 'item') && rendered.length === 7,
    'hiding every item below a divider collapses the trailing divider in rendered output',
  );
  // Editor still sees the divider so the user can move or remove it
  const editor = reconcileSidebarPreferences(prefs, SAMPLE_NAV);
  check(
    editor.entries.some((e) => e.kind === 'divider'),
    'reconciled editor entries retain the divider even when collapsed at an edge',
  );

  // Two adjacent dividers collapse to one in rendered output
  const withAdj = addSidebarDivider(defaultSidebarPreferences(SAMPLE_NAV), 7).prefs;
  const renderedAdj = resolveRenderedSidebar(withAdj, SAMPLE_NAV);
  check(
    renderedAdj.filter((e) => e.kind === 'divider').length === 1,
    'back-to-back dividers collapse to a single line in rendered sidebar',
  );

  // Visible items helper strips dividers and hidden items for mobile tabs
  const visibleMobile = resolveVisibleSidebarItems(prefs, SAMPLE_NAV).map((i) => i.label);
  check(
    visibleMobile.join(',') === 'Home,Jobs,Tasks,Contacts,Procurement,Schedule,Financials',
    'resolveVisibleSidebarItems returns ordered visible items without dividers',
  );

  // Turning an item back on restores it
  prefs = toggleSidebarItem(prefs, '/reports', true);
  const restored = resolveRenderedSidebar(prefs, SAMPLE_NAV).map((e) => (e.kind === 'divider' ? '---' : e.item.label));
  check(
    restored.slice(-2).join(',') === '---,Reports',
    'turning a hidden item back on restores it and its divider',
  );
}

// 5. Reconciling plugin activation/deactivation
{
  // Start without Procurement, customize order, then enable Procurement
  const withoutProc = SAMPLE_NAV.filter((i) => i.to !== '/procurement');
  let prefs = defaultSidebarPreferences(withoutProc);
  prefs = moveSidebarEntry(prefs, 0, 2); // move Home down
  const reconciledWithProc = reconcileSidebarPreferences(prefs, SAMPLE_NAV);
  const rendered = resolveRenderedSidebar(reconciledWithProc, SAMPLE_NAV).map((e) => (e.kind === 'divider' ? '---' : e.item.label));
  const procIdx = rendered.indexOf('Procurement');
  const divIdx = rendered.indexOf('---');
  check(
    procIdx >= 0 && divIdx > procIdx,
    'newly enabled operations item is inserted above the dividing line',
  );

  // Disabling a plugin drops dead links cleanly
  const reconciledDisabled = reconcileSidebarPreferences(reconciledWithProc, withoutProc);
  check(
    reconciledDisabled.entries.every((e) => e.kind !== 'item' || e.to !== '/procurement'),
    'disabled plugin nav item is omitted cleanly without crashing',
  );
}

// 6. Per-user localStorage isolation, corruption fallback, and structural equality
{
  const storage = makeMemoryStorage();
  const userA = toggleSidebarItem(moveSidebarEntry(defaultSidebarPreferences(SAMPLE_NAV), 6, 1), '/changes', false);
  const userB = removeSidebarDivider(defaultSidebarPreferences(SAMPLE_NAV), 'divider-default');

  writeSidebarPreferences('user-a', userA, storage);
  writeSidebarPreferences('user-b', userB, storage);

  check(
    sidebarStorageKey('user-a') !== sidebarStorageKey('user-b'),
    'storage keys are isolated per user id',
  );
  const readA = readSidebarPreferences('user-a', storage);
  const readB = readSidebarPreferences('user-b', storage);
  check(
    readA !== null && sameSidebarPreferences(readA, userA),
    'user A sidebar preferences round-trip cleanly from storage',
  );
  check(
    readB !== null && sameSidebarPreferences(readB, userB) && !sameSidebarPreferences(readA!, readB),
    'user B sidebar preferences stay independent from user A',
  );

  // Resetting removes key and falls back to defaults
  writeSidebarPreferences('user-a', null, storage);
  check(
    readSidebarPreferences('user-a', storage) === null,
    'resetting clears stored user preferences',
  );

  // Corrupted storage falls back cleanly to null (defaults)
  storage.setItem(sidebarStorageKey('user-corrupt'), '{not-json');
  check(
    readSidebarPreferences('user-corrupt', storage) === null,
    'corrupted storage payload falls back cleanly to defaults',
  );
}

console.log(`\nSidebar nav tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
