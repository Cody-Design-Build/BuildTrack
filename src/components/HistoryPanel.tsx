// The History button on a record's page, and the side panel it opens: each change to the record,
// newest first, with what it did, who, how and when; a change opens to its fields before and after.
// The same button shows any filter's changes: a file's History lists its tags' and links'.
import { useState } from 'react';
import { History } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { HISTORY_PAGE } from '../core/history/changes';
import type { HistoryFilter } from '../core/history/source';
import { ChangeList } from './ChangeList';

type Rec = { collection: string; id: string };

export function HistoryButton(record: Rec) {
  return <HistoryOf filter={{ record }} what="Every change to this record, newest first." />;
}

/** The History button and panel for the changes `filter` finds; `what` says which, under the panel's title. */
export function HistoryOf({ filter, what }: { filter: Omit<HistoryFilter, 'limit'>; what: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}><History size={14} /> History</button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full gap-0 sm:max-w-lg">
          <div className="space-y-1 border-b p-5 pr-12">
            <SheetTitle className="text-base">History</SheetTitle>
            <SheetDescription>{what}</SheetDescription>
          </div>
          {open && (
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <ChangeList key={JSON.stringify(filter)} filter={{ ...filter, limit: HISTORY_PAGE }} empty="No changes yet." />
            </div>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
