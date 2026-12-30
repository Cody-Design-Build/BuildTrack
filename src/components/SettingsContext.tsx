import { createContext, useContext, useLayoutEffect, useState, type Dispatch, type SetStateAction, type ReactNode } from 'react';
import { PageEvidence } from './PageEvidence';

type Detail = { label: string; target: object; text?: string };
type Slot = 'editor' | 'preview';
type Details = Partial<Record<Slot, Detail>>;
const DetailContext = createContext<Dispatch<SetStateAction<Details>> | undefined>(undefined);

/** One publisher per route. Nested editors contribute only explicitly allowed data. */
export function SettingsContext({ section, label, children }: { section: string; label: string; children: ReactNode }) {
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
