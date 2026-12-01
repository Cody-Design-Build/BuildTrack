// Separate Job, Project, and Contact/Task linking popovers for ThreadQuickConnectBar.
import { useMemo, useState } from 'react';
import {
  Briefcase,
  Building2,
  FolderKanban,
  Link2,
  SquareCheck,
  User,
} from 'lucide-react';
import type { MailLinkCollection } from '../../desktop';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { Project, TasksDb } from './types';

export interface ThreadLinkPickersProps {
  db: TasksDb;
  effectiveLinks: readonly { collection: MailLinkCollection; recordId: string }[];
  busy: boolean;
  onLinkRecord: (collection: MailLinkCollection, recordId: string) => Promise<void> | void;
}

export function ThreadLinkPickers({
  db,
  effectiveLinks,
  busy,
  onLinkRecord,
}: ThreadLinkPickersProps) {
  const [jobOpen, setJobOpen] = useState(false);
  const [showCompletedJobs, setShowCompletedJobs] = useState(false);

  const [projectOpen, setProjectOpen] = useState(false);
  const [showClosedProjects, setShowClosedProjects] = useState(false);

  const [moreOpen, setMoreOpen] = useState(false);
  const [showCompletedTasks, setShowCompletedTasks] = useState(false);

  const isLinked = (collection: MailLinkCollection, recordId: string) =>
    effectiveLinks.some((l) => l.collection === collection && l.recordId === recordId);

  const jobById = useMemo(
    () => new Map(db.jobs.map((j) => [j.id, j] as const)),
    [db.jobs],
  );

  const linkedJobIds = useMemo(
    () => new Set(effectiveLinks.filter((l) => l.collection === 'jobs').map((l) => l.recordId)),
    [effectiveLinks],
  );

  const { activeJobs, completedJobs } = useMemo(() => {
    const active = db.jobs.filter((j) => j.status !== 'Completed');
    const completed = db.jobs.filter((j) => j.status === 'Completed');
    return { activeJobs: active, completedJobs: completed };
  }, [db.jobs]);

  const { onLinkedJobProjects, otherOpenProjects, closedProjects } = useMemo(() => {
    const onLinked: Project[] = [];
    const otherOpen: Project[] = [];
    const closed: Project[] = [];
    for (const p of db.projects) {
      if (p.status === 'Done' || p.status === 'Archived') {
        closed.push(p);
      } else if (p.jobId && linkedJobIds.has(p.jobId)) {
        onLinked.push(p);
      } else {
        otherOpen.push(p);
      }
    }
    return {
      onLinkedJobProjects: onLinked,
      otherOpenProjects: otherOpen,
      closedProjects: closed,
    };
  }, [db.projects, linkedJobIds]);

  const { openTasks, completedTasks } = useMemo(() => {
    const open = db.tasks.filter((t) => !t.done);
    const completed = db.tasks.filter((t) => t.done);
    return { openTasks: open, completedTasks: completed };
  }, [db.tasks]);

  const pick = async (
    collection: MailLinkCollection,
    recordId: string,
    close: () => void,
  ) => {
    await onLinkRecord(collection, recordId);
    close();
  };

  const renderProjectItem = (p: Project) => {
    const parentJob = p.jobId ? jobById.get(p.jobId) : undefined;
    const linked = isLinked('projects', p.id);
    const isClosed = p.status === 'Done' || p.status === 'Archived';
    return (
      <CommandItem
        key={p.id}
        value={`project ${p.name} ${parentJob?.name ?? ''} ${p.status} ${p.id}`}
        disabled={linked}
        onSelect={() => void pick('projects', p.id, () => setProjectOpen(false))}
      >
        <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="truncate">{p.name}</div>
          {parentJob && (
            <div className="truncate text-[11px] text-muted-foreground">{parentJob.name}</div>
          )}
        </div>
        {linked ? (
          <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">Linked</span>
        ) : (
          isClosed && (
            <span className="ml-auto shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {p.status}
            </span>
          )
        )}
      </CommandItem>
    );
  };

  return (
    <>
      {/* + Job */}
      <Popover open={jobOpen} onOpenChange={setJobOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-xs"
            disabled={busy}
          >
            <Briefcase className="size-3.5" />
            + Job
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search active jobs…" />
            <CommandList>
              <CommandEmpty>No matching job.</CommandEmpty>
              {activeJobs.length > 0 && (
                <CommandGroup heading="Active jobs">
                  {activeJobs.map((j) => {
                    const linked = isLinked('jobs', j.id);
                    return (
                      <CommandItem
                        key={j.id}
                        value={`job ${j.name} ${j.status} ${j.id}`}
                        disabled={linked}
                        onSelect={() => void pick('jobs', j.id, () => setJobOpen(false))}
                      >
                        <Briefcase className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{j.name}</span>
                        {linked ? (
                          <span className="shrink-0 text-[11px] text-muted-foreground">Linked</span>
                        ) : (
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                            {j.status}
                          </span>
                        )}
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              )}
              {showCompletedJobs && completedJobs.length > 0 && (
                <>
                  {activeJobs.length > 0 && <CommandSeparator />}
                  <CommandGroup heading="Completed">
                    {completedJobs.map((j) => {
                      const linked = isLinked('jobs', j.id);
                      return (
                        <CommandItem
                          key={j.id}
                          value={`job completed ${j.name} ${j.id}`}
                          disabled={linked}
                          onSelect={() => void pick('jobs', j.id, () => setJobOpen(false))}
                        >
                          <Briefcase className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">{j.name}</span>
                          {linked ? (
                            <span className="shrink-0 text-[11px] text-muted-foreground">Linked</span>
                          ) : (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              {j.status}
                            </span>
                          )}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
          {completedJobs.length > 0 && (
            <div className="border-t border-border bg-muted/20 px-2.5 py-2">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
                <input
                  type="checkbox"
                  checked={showCompletedJobs}
                  onChange={(e) => setShowCompletedJobs(e.target.checked)}
                />
                <span>Show completed jobs ({completedJobs.length})</span>
              </label>
            </div>
          )}
        </PopoverContent>
      </Popover>

      {/* + Project */}
      <Popover open={projectOpen} onOpenChange={setProjectOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-xs"
            disabled={busy}
          >
            <FolderKanban className="size-3.5" />
            + Project
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search open projects…" />
            <CommandList>
              <CommandEmpty>No matching project.</CommandEmpty>
              {onLinkedJobProjects.length > 0 && (
                <CommandGroup heading="On linked job">
                  {onLinkedJobProjects.map(renderProjectItem)}
                </CommandGroup>
              )}
              {otherOpenProjects.length > 0 && (
                <>
                  {onLinkedJobProjects.length > 0 && <CommandSeparator />}
                  <CommandGroup
                    heading={onLinkedJobProjects.length > 0 ? 'Other open projects' : 'Open projects'}
                  >
                    {otherOpenProjects.map(renderProjectItem)}
                  </CommandGroup>
                </>
              )}
              {showClosedProjects && closedProjects.length > 0 && (
                <>
                  {(onLinkedJobProjects.length > 0 || otherOpenProjects.length > 0) && (
                    <CommandSeparator />
                  )}
                  <CommandGroup heading="Done / Archived">
                    {closedProjects.map(renderProjectItem)}
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
          {closedProjects.length > 0 && (
            <div className="border-t border-border bg-muted/20 px-2.5 py-2">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
                <input
                  type="checkbox"
                  checked={showClosedProjects}
                  onChange={(e) => setShowClosedProjects(e.target.checked)}
                />
                <span>Show done &amp; archived ({closedProjects.length})</span>
              </label>
            </div>
          )}
        </PopoverContent>
      </Popover>

      {/* + Contact / Task */}
      <Popover open={moreOpen} onOpenChange={setMoreOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-xs"
            disabled={busy}
          >
            <Link2 className="size-3.5" />
            + Contact / Task
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search tasks, people, companies…" />
            <CommandList>
              <CommandEmpty>No matching task or contact.</CommandEmpty>
              {openTasks.length > 0 && (
                <CommandGroup heading="Open tasks">
                  {openTasks.slice(0, 50).map((t) => {
                    const linked = isLinked('tasks', t.id);
                    return (
                      <CommandItem
                        key={t.id}
                        value={`task ${t.name} ${t.id}`}
                        disabled={linked}
                        onSelect={() => void pick('tasks', t.id, () => setMoreOpen(false))}
                      >
                        <SquareCheck className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{t.name}</span>
                        {linked && (
                          <span className="shrink-0 text-[11px] text-muted-foreground">Linked</span>
                        )}
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              )}
              {showCompletedTasks && completedTasks.length > 0 && (
                <>
                  {openTasks.length > 0 && <CommandSeparator />}
                  <CommandGroup heading="Completed tasks">
                    {completedTasks.slice(0, 50).map((t) => {
                      const linked = isLinked('tasks', t.id);
                      return (
                        <CommandItem
                          key={t.id}
                          value={`task completed ${t.name} ${t.id}`}
                          disabled={linked}
                          onSelect={() => void pick('tasks', t.id, () => setMoreOpen(false))}
                        >
                          <SquareCheck className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">{t.name}</span>
                          {linked ? (
                            <span className="shrink-0 text-[11px] text-muted-foreground">Linked</span>
                          ) : (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              Done
                            </span>
                          )}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                </>
              )}
              {(db.people.length > 0 || db.accounts.length > 0) && (
                <>
                  {(openTasks.length > 0 || (showCompletedTasks && completedTasks.length > 0)) && (
                    <CommandSeparator />
                  )}
                  <CommandGroup heading="People & Companies">
                    {db.people.map((p) => {
                      const name = `${p.firstName} ${p.lastName}`.trim() || p.email;
                      const linked = isLinked('people', p.id);
                      return (
                        <CommandItem
                          key={p.id}
                          value={`person ${name} ${p.email} ${p.id}`}
                          disabled={linked}
                          onSelect={() => void pick('people', p.id, () => setMoreOpen(false))}
                        >
                          <User className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">{name}</span>
                          {linked && (
                            <span className="shrink-0 text-[11px] text-muted-foreground">Linked</span>
                          )}
                        </CommandItem>
                      );
                    })}
                    {db.accounts.map((a) => {
                      const linked = isLinked('accounts', a.id);
                      return (
                        <CommandItem
                          key={a.id}
                          value={`company ${a.name} ${a.email} ${a.id}`}
                          disabled={linked}
                          onSelect={() => void pick('accounts', a.id, () => setMoreOpen(false))}
                        >
                          <Building2 className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">{a.name}</span>
                          {linked && (
                            <span className="shrink-0 text-[11px] text-muted-foreground">Linked</span>
                          )}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
          {completedTasks.length > 0 && (
            <div className="border-t border-border bg-muted/20 px-2.5 py-2">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
                <input
                  type="checkbox"
                  checked={showCompletedTasks}
                  onChange={(e) => setShowCompletedTasks(e.target.checked)}
                />
                <span>Show completed tasks ({completedTasks.length})</span>
              </label>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}
