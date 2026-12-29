import { useEffect, useRef, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { useSlot } from '../plugins/registry';
import type { PageRecord } from './Layout';

// Keep the action components mounted when the disclosure closes. Links and
// History own their sheets, which render in portals outside the disclosure.
export function FinancialHeader({ crumb, title, record, status, actions, more }: {
  crumb: ReactNode; title: string; record: PageRecord; status?: ReactNode; actions?: ReactNode; more?: ReactNode;
}) {
  const slots = useSlot('recordActions');
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: Event) => {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, []);
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 bg-card px-4 pt-4 pb-3 sm:px-6">
      <div className="min-w-0 flex-[1_1_22rem]">
        {crumb && <div className="crumb">{crumb}</div>}
        <h1 className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-2xl">{title}</h1>
        {status && <div className="mt-1.5 flex flex-wrap items-center gap-2">{status}</div>}
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {actions}
        {slots.filter(s => s.id === 'download-pdf').map(({ id, component: Action }) => <Action key={id} {...record} />)}
        <details ref={menu} className="relative" onKeyDown={e => {
          if (e.key === 'Escape') {
            e.currentTarget.open = false;
            e.currentTarget.querySelector('summary')?.focus();
          }
        }}>
          <summary aria-label="More actions" title="More actions" className="btn icon-only list-none [&::-webkit-details-marker]:hidden"><Ellipsis size={17} /></summary>
          <div className="absolute right-0 z-50 mt-1 grid w-48 gap-1 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md [&>button]:w-full [&>button]:justify-start [&>button]:border-0 [&>button]:shadow-none"
            onClick={e => {
              if (menu.current && e.target instanceof Element && e.target.closest('button')) menu.current.open = false;
            }}>
            {slots.filter(s => s.id !== 'download-pdf').map(({ id, component: Action }) => <Action key={id} {...record} />)}
            {more}
          </div>
        </details>
      </div>
    </header>
  );
}
