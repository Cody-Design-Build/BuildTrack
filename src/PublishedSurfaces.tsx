import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { cloud, currentCompany } from './cloud';
import { parseSurface, type Library, type Surface } from './surface';
import { surfaceEnabled, useSurfaceAccess } from './useSurfaceAccess';
import { useSurfaces } from './useSurfaces';

const metadata = z.object({
  id: z.uuid(),
  revision: z.uuid(),
  scope: z.enum(['company', 'team']),
  editable: z.boolean(),
  manager: z.boolean(),
  creator: z.uuid().nullable(),
  editors: z.array(z.uuid()),
  requests: z.array(z.object({ id: z.uuid(), message: z.string() })),
  definition: z.unknown(),
});
export type Publication = Omit<z.infer<typeof metadata>, 'definition'> & { definition: Surface };
type Catalog = { admin: boolean; items: Publication[] };
const empty: Catalog = { admin: false, items: [] };
type Operation = 'publish' | 'replace' | 'editors' | 'remove' | 'request' | 'resolve';
type State = Catalog & {
  loading: boolean;
  error?: string;
  change?: (op: Operation, params: object) => Promise<void>;
};
const Context = createContext<State>({ ...empty, loading: false });
export const usePublications = () => useContext(Context);

export function PublishedSurfaces({ children }: { children: ReactNode }) {
  const { enabled, account } = useSurfaceAccess();
  const company = currentCompany();
  const active = enabled && !!cloud && !!company && !!account;
  const [snapshot, setSnapshot] = useState<{ account: string; data: Catalog; error?: string }>();
  const sequence = useRef(0);
  const request = useCallback(
    async (op: Operation | 'list', params: object) => {
      if (!cloud || !active || !surfaceEnabled(account) || company !== currentCompany())
        throw Error('Surface access changed.');
      const { data, error } = await cloud.rpc('surface_library', { company, op, params });
      if (error) throw Error(error.message);
      return data;
    },
    [active, account, company],
  );
  const refresh = useCallback(async () => {
    if (!active || !account) return;
    const generation = ++sequence.current;
    try {
      const data = z.object({ admin: z.boolean(), items: z.array(z.unknown()) }).parse(await request('list', {}));
      const items: Publication[] = [];
      for (const raw of data.items) {
        try {
          const item = metadata.parse(raw);
          items.push({ ...item, definition: parseSurface(JSON.stringify(item.definition)) });
        } catch {
          /* An unsupported publication must not disable other surfaces. */
        }
      }
      if (sequence.current === generation)
        setSnapshot({
          account,
          data: { admin: data.admin, items },
          error: items.length < data.items.length ? 'Some published surfaces are unavailable.' : undefined,
        });
    } catch {
      if (sequence.current === generation)
        setSnapshot({ account, data: empty, error: 'Shared surfaces unavailable. Check access and installation.' });
    }
  }, [active, account, request]);
  useEffect(() => {
    if (!active) {
      setSnapshot(undefined);
      return;
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      sequence.current++;
      window.removeEventListener('focus', refresh);
    };
  }, [active, refresh]);
  const current = active && snapshot?.account === account ? snapshot : undefined;
  const value = useMemo<State>(
    () => ({
      ...(current?.data ?? empty),
      loading: active && !current,
      error: current?.error,
      change:
        current && (!current.error || current.data.items.length)
          ? async (op, params) => {
              await request(op, params);
              await refresh();
            }
          : undefined,
    }),
    [active, current, refresh, request],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

// Merge only for navigation. Local editing, Agent sidebar tools and save destinations see private entries only.
export function useVisibleSurfaces() {
  const { items } = useSurfaces();
  const published = usePublications();
  return useMemo<Library>(
    () => [
      ...published.items.map((p) => ({ id: p.id, revision: p.revision, versions: [p.definition] })),
      ...(items ?? []).filter((item) => !published.items.some((p) => p.id === item.id)),
    ],
    [items, published.items],
  );
}
