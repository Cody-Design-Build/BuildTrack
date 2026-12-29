// Page building blocks shared by BuildTrack's own pages and the plugin kit (src/plugins/kit.tsx).
// Kept free of the store and the app shell, because the kit also runs in the sandbox frame
// (src/sandbox/), which has neither. Layout.tsx and Forms.tsx re-export these.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';

/** Page title block with breadcrumb and action buttons (which fold into a menu on phones). */
export function PageHeaderView({ crumb, title, actions, home }: { crumb: ReactNode; title: string; actions?: ReactNode; home?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  return (
    <div className={cn('page-header', home && 'home-header')}>
      <div className="ph-text">
        <div className="crumb">{crumb}</div>
        <h1 className="ph-title">{title}</h1>
      </div>
      {actions && (
        <div className="ph-actions" ref={ref}>
          <Button variant="outline" size="icon" className="ph-menu sm:hidden" aria-label="Menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <Ellipsis />
          </Button>
          {/* One copy of the actions: a row on wide windows, the menu's list on phones. Closing the
              menu only hides them, so a panel or dialog an action opened stays open. */}
          <div className={open ? 'ph-dropdown' : 'btn-group ph-actions-wide'} onClick={() => setOpen(false)}>{actions}</div>
        </div>
      )}
    </div>
  );
}

/**
 * A whole page: its title block (`header`), an optional bar under it, then the content with the
 * usual spacing (`plain` leaves the content unspaced, for pages that lay it out themselves).
 * `after` goes after the content: dialogs and anything portalled out of the page.
 */
export function PageView({ context, header, bar, narrow, plain, className, after, children }: {
  context?: ReactNode;
  header: ReactNode;
  bar?: ReactNode;
  narrow?: boolean;
  plain?: boolean;
  className?: string;
  after?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={cn('page scroll', className)}>
      {context}
      {header}
      {bar}
      <div className={plain ? 'detail' : cn('detail flex flex-col gap-4', narrow && 'narrow')}>{children}</div>
      {after}
    </div>
  );
}

/** A dialog or right-hand slide-over sheet with a title, for BuildTrack's forms. */
export function Modal({
  title,
  onClose,
  children,
  wide,
  presentation = 'modal',
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  presentation?: 'modal' | 'sheet';
}) {
  if (presentation === 'sheet') {
    return (
      <Sheet open onOpenChange={(o) => !o && onClose()}>
        <SheetContent
          side="right"
          className={cn(
            'flex w-full flex-col gap-0 overflow-y-auto p-0 [&>button:last-child]:z-20',
            wide ? 'sm:max-w-2xl' : 'sm:max-w-lg',
          )}
        >
          <SheetHeader className="sticky top-0 z-10 border-b bg-background/95 px-6 py-4 pr-12 backdrop-blur">
            <SheetTitle>{title}</SheetTitle>
          </SheetHeader>
          <div className="flex flex-col gap-4 px-6 py-5">{children}</div>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={cn('max-h-[calc(100svh-2rem)] gap-0 overflow-y-auto p-0 [&>button:last-child]:z-20', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}>
        <DialogHeader className="sticky top-0 z-10 border-b bg-background/95 px-6 py-4 backdrop-blur">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4 px-6 py-5">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

/** A labelled form field. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
    </label>
  );
}
