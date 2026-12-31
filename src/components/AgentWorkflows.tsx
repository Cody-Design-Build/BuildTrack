import { useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
export type SkillOption = { id: string; title: string; workflow?: boolean; description?: string };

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
  skills?: SkillOption[];
  workflows?: Recipe[];
  personal?: Recipe[];
  skillDiscovery?: boolean;
};
export function AgentWorkflows({ busy, start, skills = [] }: { busy: boolean; start: (skill: SkillOption) => void; skills?: SkillOption[] }) {
  const workflows = skills.filter(skill => skill.workflow);
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <button type="button" className="h-8 rounded-md px-2 text-xs font-medium hover:bg-muted" disabled={busy} onClick={() => setOpen(true)}>
        Workflows
      </button>
      <DialogContent aria-describedby={undefined} className="max-h-[85dvh] overflow-auto sm:max-w-md">
        <DialogTitle>Workflows</DialogTitle>
        {workflows.map(skill => <button key={skill.id} type="button" aria-label={skill.title} disabled={busy}
          className="rounded-lg border p-4 text-left hover:bg-muted"
          onClick={() => { setOpen(false); start(skill); }}>
          <span className="block font-medium">{skill.title}</span>
          <span className="mt-1 block text-sm text-muted-foreground">{skill.description}</span>
        </button>)}
        {!workflows.length && <p>No workflow skills available. Check Settings → Skills.</p>}
        <p className="text-sm text-muted-foreground">More workflows are coming.</p>
      </DialogContent>
    </Dialog>
  );
}
