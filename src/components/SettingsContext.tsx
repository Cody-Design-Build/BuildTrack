import { createContext, useContext, useLayoutEffect, useState, type Dispatch, type SetStateAction, type ReactNode } from 'react';
import { useLocation, type NavigateFunction } from 'react-router-dom';
import type { ToolRequest } from '../nativeWorkspace';
import { PageEvidence } from './PageEvidence';

type Detail = { label: string; target: object; text?: string };
type Slot = 'editor' | 'preview';
type Details = Partial<Record<Slot, Detail>>;
const DetailContext = createContext<Dispatch<SetStateAction<Details>> | undefined>(undefined);

// Switching from the full Agent to the Settings sidebar remounts the chat.
// Keep the pending request alive until the destination commits its resolved section.
const pending = new Map<string, (section?: string) => void>();

export async function openAgentSettings(id: string, target: string, request: ToolRequest, navigate: NavigateFunction, show?: () => void) {
  if (pending.has(id)) return;
  await request('api/action', { id, opened: true });
  if (pending.has(id)) return;
  let timer: number | undefined;
  try {
    const rendered = new Promise<string | undefined>(resolve => {
      pending.set(id, resolve);
      timer = window.setTimeout(() => resolve(undefined), 8000);
    });
    show?.();
    navigate('/settings?section=' + encodeURIComponent(target), { state: { settingsRequest: id } });
    const section = await rendered;
    await request('api/action', { id, reply: { opened: section === target, section } });
  } finally {
    window.clearTimeout(timer);
    pending.delete(id);
  }
}

/** One publisher per route. Nested editors contribute only explicitly allowed data. */
export function SettingsContext({ section, label, children }: { section: string; label: string; children: ReactNode }) {
  const requestId = useLocation().state?.settingsRequest;
  useLayoutEffect(() => {
    if (typeof requestId === 'string') pending.get(requestId)?.(section);
  }, [requestId, section]);
  const [details, setDetail] = useState<Details>({});
  const detail = details.preview ?? details.editor;
  const rows = [];
  // Bound escaped JSON even for source containing many quotes or control characters.
  const source = detail?.text ?? '';
  for (let i = 0; i < Math.min(source.length, 72000); i += 3000)
    rows.push({ offset: i, text: source.slice(i, i + 3000) });
  return <DetailContext.Provider value={setDetail}>
    <PageEvidence label={['Settings', label, detail?.label].filter(Boolean).join(' · ')}
      scope={{ section, target: detail?.target, truncated: source.length > 72000 }} rows={rows} />
    {children}
  </DetailContext.Provider>;
}

export function useSettingsDetail(detail?: Detail, slot: Slot = 'editor') {
  const publish = useContext(DetailContext);
  const data = detail && JSON.stringify(detail);
  useLayoutEffect(() => {
    if (!data || !publish) return;
    publish(previous => ({ ...previous, [slot]: detail }));
    return () => publish(previous => ({ ...previous, [slot]: undefined }));
    // Compare the allowlisted values by content so new object literals do not republish.
  }, [publish, data, slot]);
}
