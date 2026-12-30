// Pure URL builders and legacy tab/route normalizers (no React, safe for server and base.ts).

/** Real address for a job (and optional tab). Overview lives at /jobs/:id. */
export function jobHref(id: string, tab?: string): string {
  const base = `/jobs/${encodeURIComponent(id)}`;
  return tab && tab !== 'overview' ? `${base}/${encodeURIComponent(tab)}` : base;
}

/** Real address for a project. */
export function projectHref(id: string): string {
  return `/projects/${encodeURIComponent(id)}`;
}

/** Real address for a person or company in Contacts. */
export function contactHref(kind: 'person' | 'account', id: string): string {
  return kind === 'person'
    ? `/contacts/people/${encodeURIComponent(id)}`
    : `/contacts/companies/${encodeURIComponent(id)}`;
}

/** Maps legacy job tab ids to their current tab id. */
export function normalizeJobTab(tab: string | null | undefined): string | undefined {
  if (!tab) return undefined;
  switch (tab) {
    case 'budget':
    case 'budgets':
    case 'proposals':
      return 'estimating';
    case 'billing':
      return 'financials';
    case 'materials':
      return 'procurement';
    default:
      return tab;
  }
}
