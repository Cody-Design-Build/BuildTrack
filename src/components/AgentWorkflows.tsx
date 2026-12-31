import { useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { jobWorkflow } from '../jobWorkflow';

export type Recipe = {
  title: string;
  prompt: string;
  description?: string;
  inputs?: string[];
  skill?: string;
  review?: string;
  completion?: string;
  favorite?: boolean;
  source?: string;
  id?: string;
  revision?: number;
  companyRevision?: number;
  requires?: string[];
  context?: string[];
};
export type Library = {
  skills?: { id: string; title: string }[];
  workflows?: Recipe[];
  personal?: Recipe[];
  skillDiscovery?: boolean;
};
export function AgentWorkflows({ busy, start }: { busy: boolean; start: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <button type="button" className="h-8 rounded-md px-2 text-xs font-medium hover:bg-muted" disabled={busy} onClick={() => setOpen(true)}>
        Workflows
      </button>
      <DialogContent aria-describedby={undefined} className="max-h-[85dvh] overflow-auto sm:max-w-md">
        <DialogTitle>Workflows</DialogTitle>
        <button type="button" aria-label={jobWorkflow.title} disabled={busy}
          className="rounded-lg border p-4 text-left hover:bg-muted"
          onClick={() => { setOpen(false); start(); }}>
          <span className="block font-medium">{jobWorkflow.title}</span>
          <span className="mt-1 block text-sm text-muted-foreground">{jobWorkflow.description}</span>
        </button>
        <p className="text-sm text-muted-foreground">More workflows are coming.</p>
      </DialogContent>
    </Dialog>
  );
}
