// Dedicated 4-slot "Links" grid (Job, Project, Task, Contact) with context-aware pickers and creation actions.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Briefcase,
  Building2,
  FolderKanban,
  Plus,
  SquareCheck,
  User,
  X,
} from 'lucide-react';
import type { MailLinkCollection } from '../../desktop';
import { Badge } from '@/components/ui/badge';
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
import { resolveLinkMeta } from './triage-helpers';
import type { Project, Task, TasksDb } from './types';

export interface ThreadLinkPickersProps {
  db: TasksDb;
  effectiveLinks: readonly { collection: MailLinkCollection; recordId: string }[];
  threadParticipantIds?: {
    people: ReadonlySet<string>;
    accounts: ReadonlySet<string>;
  };
  busy: boolean;
  onLinkRecord: (collection: MailLinkCollection, recordId: string) => Promise<void> | void;
  onUnlinkRecord: (collection: MailLinkCollection, recordId: string) => Promise<void> | void;
  onCreateJob?: () => void;
  onCreateProject?: () => void;
  onCreateTask?: () => void;
  onCreateContact?: () => void;
}

export function ThreadLinkPickers({
  db,
  effectiveLinks,
  threadParticipantIds,
  busy,
  onLinkRecord,
  onUnlinkRecord,
  onCreateJob,
  onCreateProject,
  onCreateTask,
  onCreateContact,
}: ThreadLinkPickersProps) {
  const [jobOpen, setJobOpen] = useState(false);
  const [showCompletedJobs, setShowCompletedJobs] = useState(false);

  const [projectOpen, setProjectOpen] = useState(false);
  const [showClosedProjects, setShowClosedProjects] = useState(false);

  const [taskOpen, setTaskOpen] = useState(false);
  const [showCompletedTasks, setShowCompletedTasks] = useState(false);

  const [contactOpen, setContactOpen] = useState(false);

  const isLinked = (collection: MailLinkCollection, recordId: string) =>
    effectiveLinks.some((l) => l.collection === collection && l.recordId === recordId);

  const jobById = useMemo(
    () => new Map(db.jobs.map((j) => [j.id, j] as const)),
    [db.jobs],
  );
  const projectById = useMemo(
    () => new Map(db.projects.map((p) => [p.id, p] as const)),
    [db.projects],
  );
  const accountById = useMemo(
    () => new Map(db.accounts.map((a) => [a.id, a] as const)),
    [db.accounts],
  );
  const personCompanyById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of db.memberships) {
      if (m.primary || !map.has(m.personId)) {
        const acct = accountById.get(m.accountId);
        if (acct?.name) map.set(m.personId, acct.name);
      }
    }
    return map;
  }, [db.memberships, accountById]);

  const linkedJobs = useMemo(
    () => effectiveLinks.filter((l) => l.collection === 'jobs'),
    [effectiveLinks],
  );
  const linkedProjects = useMemo(
    () => effectiveLinks.filter((l) => l.collection === 'projects'),
    [effectiveLinks],
  );
  const linkedTasks = useMemo(
    () => effectiveLinks.filter((l) => l.collection === 'tasks'),
    [effectiveLinks],
  );
  const linkedContacts = useMemo(
    () => effectiveLinks.filter((l) => l.collection === 'people' || l.collection === 'accounts'),
    [effectiveLinks],
  );

  const linkedJobIds = useMemo(() => new Set(linkedJobs.map((l) => l.recordId)), [linkedJobs]);
  const linkedProjectIds = useMemo(
    () => new Set(linkedProjects.map((l) => l.recordId)),
    [linkedProjects],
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

  const { contextOpenTasks, otherOpenTasks, completedTasks } = useMemo(() => {
    const contextOpen: Task[] = [];
    const otherOpen: Task[] = [];
    const completed: Task[] = [];
    for (const t of db.tasks) {
      if (t.done) {
        completed.push(t);
      } else if (
        (t.projectId && linkedProjectIds.has(t.projectId)) ||
        (t.jobId && linkedJobIds.has(t.jobId))
      ) {
        contextOpen.push(t);
      } else {
        otherOpen.push(t);
      }
    }
    return {
      contextOpenTasks: contextOpen,
      otherOpenTasks: otherOpen,
      completedTasks: completed,
    };
  }, [db.tasks, linkedJobIds, linkedProjectIds]);

  const { threadContacts, otherPeople, otherAccounts } = useMemo(() => {
    const peopleSet = threadParticipantIds?.people;
    const accountsSet = threadParticipantIds?.accounts;
    const onThread: Array<
      | { collection: 'people'; id: string; name: string; subtitle?: string; searchExtra: string }
      | { collection: 'accounts'; id: string; name: string; subtitle?: string; searchExtra: string }
    > = [];
    const restPeople: typeof db.people = [];
    const restAccounts: typeof db.accounts = [];

    for (const p of db.people) {
      const name = `${p.firstName} ${p.lastName}`.trim() || p.email;
      if (peopleSet?.has(p.id)) {
        onThread.push({
          collection: 'people',
          id: p.id,
          name,
          subtitle: personCompanyById.get(p.id) || p.email || undefined,
          searchExtra: p.email,
        });
      } else {
        restPeople.push(p);
      }
    }
    for (const a of db.accounts) {
      if (accountsSet?.has(a.id)) {
        onThread.push({
          collection: 'accounts',
          id: a.id,
          name: a.name,
          subtitle: a.types[0] || a.email || undefined,
          searchExtra: a.email,
        });
      } else {
        restAccounts.push(a);
      }
    }

    return {
      threadContacts: onThread,
      otherPeople: restPeople,
      otherAccounts: restAccounts,
    };
  }, [db.people, db.accounts, threadParticipantIds, personCompanyById]);

  const pick = async (
    collection: MailLinkCollection,
    recordId: string,
    close: () => void,
  ) => {
    await onLinkRecord(collection, recordId);
    close();
  };

  const renderChip = (collection: MailLinkCollection, recordId: string) => {
    const meta = resolveLinkMeta(db, collection, recordId);
    return (
      <Badge
        key={`${collection}:${recordId}`}
        variant="secondary"
        className="h-6 max-w-full gap-1 pr-1 text-xs font-normal"
      >
        {collection === 'accounts' && <Building2 className="size-3 shrink-0 text-muted-foreground" />}
        {collection === 'people' && <User className="size-3 shrink-0 text-muted-foreground" />}
        {meta.href ? (
          <Link to={meta.href} className="max-w-40 truncate hover:text-primary hover:underline">
            {meta.label}
          </Link>
        ) : (
          <span className="max-w-40 truncate">{meta.label}</span>
        )}
        <button
          type="button"
          aria-label={`Unlink ${meta.label}`}
          disabled={busy}
          onClick={() => void onUnlinkRecord(collection, recordId)}
          className="ml-0.5 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      </Badge>
    );
  };

  const renderSlotTrigger = (hasItems: boolean, ariaLabel: string) =>
    hasItems ? (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={ariaLabel}
        className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
        disabled={busy}
      >
        <Plus className="size-3.5" />
      </Button>
    ) : (
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-label={ariaLabel}
        className="h-6 gap-1 border-dashed bg-transparent px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
        disabled={busy}
      >
        <Plus className="size-3" />
        Link or create
      </Button>
    );

  const renderPopoverFooter = ({
    checkbox,
    createLabel,
    onCreate,
    close,
  }: {
    checkbox?: { checked: boolean; onChange: (checked: boolean) => void; label: string };
    createLabel: string;
    onCreate?: () => void;
    close: () => void;
  }) => {
    if (!checkbox && !onCreate) return null;
    return (
      <div className="flex items-center justify-between gap-2 border-t border-border bg-muted/20 px-2.5 py-2">
        {checkbox && (
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
            <input
              type="checkbox"
              checked={checkbox.checked}
              onChange={(e) => checkbox.onChange(e.target.checked)}
            />
            <span>{checkbox.label}</span>
          </label>
        )}
        {onCreate && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              close();
              onCreate();
            }}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="size-3.5 shrink-0" />
            {createLabel}
          </button>
        )}
      </div>
    );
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

  const renderTaskItem = (t: Task) => {
    const parentProject = t.projectId ? projectById.get(t.projectId) : undefined;
    const parentJob = t.jobId ? jobById.get(t.jobId) : undefined;
    const subtitle = parentProject?.name || parentJob?.name;
    const linked = isLinked('tasks', t.id);
    return (
      <CommandItem
        key={t.id}
        value={`task ${t.done ? 'completed ' : ''}${t.name} ${subtitle ?? ''} ${t.id}`}
        disabled={linked}
        onSelect={() => void pick('tasks', t.id, () => setTaskOpen(false))}
      >
        <SquareCheck className="size-3.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="truncate">{t.name}</div>
          {subtitle && (
            <div className="truncate text-[11px] text-muted-foreground">{subtitle}</div>
          )}
        </div>
        {linked ? (
          <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">Linked</span>
        ) : (
          t.done && (
            <span className="ml-auto shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              Done
            </span>
          )
        )}
      </CommandItem>
    );
  };

  return (
    <div className="rounded-lg border border-border/80 bg-muted/25 px-3 py-2">
      <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        Links
      </div>
      <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
        {/* Slot 1: Job */}
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex w-16 shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Briefcase className="size-3 shrink-0" />
            Job
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {linkedJobs.map((l) => renderChip('jobs', l.recordId))}
            <Popover open={jobOpen} onOpenChange={setJobOpen}>
              <PopoverTrigger asChild>
                {renderSlotTrigger(linkedJobs.length > 0, 'Link or create job')}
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
                {renderPopoverFooter({
                  checkbox:
                    completedJobs.length > 0
                      ? {
                          checked: showCompletedJobs,
                          onChange: setShowCompletedJobs,
                          label: `Show completed (${completedJobs.length})`,
                        }
                      : undefined,
                  createLabel: 'New job',
                  onCreate: onCreateJob,
                  close: () => setJobOpen(false),
                })}
              </PopoverContent>
            </Popover>
          </div>
        </div>

        {/* Slot 2: Project */}
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex w-16 shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <FolderKanban className="size-3 shrink-0" />
            Project
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {linkedProjects.map((l) => renderChip('projects', l.recordId))}
            <Popover open={projectOpen} onOpenChange={setProjectOpen}>
              <PopoverTrigger asChild>
                {renderSlotTrigger(linkedProjects.length > 0, 'Link or create project')}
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
                          heading={
                            onLinkedJobProjects.length > 0 ? 'Other open projects' : 'Open projects'
                          }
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
                {renderPopoverFooter({
                  checkbox:
                    closedProjects.length > 0
                      ? {
                          checked: showClosedProjects,
                          onChange: setShowClosedProjects,
                          label: `Show done & archived (${closedProjects.length})`,
                        }
                      : undefined,
                  createLabel: 'New project',
                  onCreate: onCreateProject,
                  close: () => setProjectOpen(false),
                })}
              </PopoverContent>
            </Popover>
          </div>
        </div>

        {/* Slot 3: Task */}
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex w-16 shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <SquareCheck className="size-3 shrink-0" />
            Task
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {linkedTasks.map((l) => renderChip('tasks', l.recordId))}
            <Popover open={taskOpen} onOpenChange={setTaskOpen}>
              <PopoverTrigger asChild>
                {renderSlotTrigger(linkedTasks.length > 0, 'Link or create task')}
              </PopoverTrigger>
              <PopoverContent className="w-80 p-0" align="start">
                <Command>
                  <CommandInput placeholder="Search open tasks…" />
                  <CommandList>
                    <CommandEmpty>No matching task.</CommandEmpty>
                    {contextOpenTasks.length > 0 && (
                      <CommandGroup heading="On linked job / project">
                        {contextOpenTasks.slice(0, 50).map(renderTaskItem)}
                      </CommandGroup>
                    )}
                    {otherOpenTasks.length > 0 && (
                      <>
                        {contextOpenTasks.length > 0 && <CommandSeparator />}
                        <CommandGroup
                          heading={contextOpenTasks.length > 0 ? 'Other open tasks' : 'Open tasks'}
                        >
                          {otherOpenTasks.slice(0, 50).map(renderTaskItem)}
                        </CommandGroup>
                      </>
                    )}
                    {showCompletedTasks && completedTasks.length > 0 && (
                      <>
                        {(contextOpenTasks.length > 0 || otherOpenTasks.length > 0) && (
                          <CommandSeparator />
                        )}
                        <CommandGroup heading="Completed tasks">
                          {completedTasks.slice(0, 50).map(renderTaskItem)}
                        </CommandGroup>
                      </>
                    )}
                  </CommandList>
                </Command>
                {renderPopoverFooter({
                  checkbox:
                    completedTasks.length > 0
                      ? {
                          checked: showCompletedTasks,
                          onChange: setShowCompletedTasks,
                          label: `Show completed (${completedTasks.length})`,
                        }
                      : undefined,
                  createLabel: 'New task',
                  onCreate: onCreateTask,
                  close: () => setTaskOpen(false),
                })}
              </PopoverContent>
            </Popover>
          </div>
        </div>

        {/* Slot 4: Contact */}
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex w-16 shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <User className="size-3 shrink-0" />
            Contact
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {linkedContacts.map((l) => renderChip(l.collection, l.recordId))}
            <Popover open={contactOpen} onOpenChange={setContactOpen}>
              <PopoverTrigger asChild>
                {renderSlotTrigger(linkedContacts.length > 0, 'Link or create contact')}
              </PopoverTrigger>
              <PopoverContent className="w-80 p-0" align="start">
                <Command>
                  <CommandInput placeholder="Search people and companies…" />
                  <CommandList>
                    <CommandEmpty>No matching contact.</CommandEmpty>
                    {threadContacts.length > 0 && (
                      <CommandGroup heading="On this email thread">
                        {threadContacts.map((c) => {
                          const linked = isLinked(c.collection, c.id);
                          return (
                            <CommandItem
                              key={`${c.collection}:${c.id}`}
                              value={`thread ${c.collection} ${c.name} ${c.subtitle ?? ''} ${c.searchExtra} ${c.id}`}
                              disabled={linked}
                              onSelect={() =>
                                void pick(c.collection, c.id, () => setContactOpen(false))
                              }
                            >
                              {c.collection === 'people' ? (
                                <User className="size-3.5 shrink-0 text-primary" />
                              ) : (
                                <Building2 className="size-3.5 shrink-0 text-primary" />
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="truncate">{c.name}</div>
                                {c.subtitle && (
                                  <div className="truncate text-[11px] text-muted-foreground">
                                    {c.subtitle}
                                  </div>
                                )}
                              </div>
                              {linked && (
                                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                                  Linked
                                </span>
                              )}
                            </CommandItem>
                          );
                        })}
                      </CommandGroup>
                    )}
                    {otherPeople.length > 0 && (
                      <>
                        {threadContacts.length > 0 && <CommandSeparator />}
                        <CommandGroup heading="People">
                          {otherPeople.map((p) => {
                            const name = `${p.firstName} ${p.lastName}`.trim() || p.email;
                            const subtitle = personCompanyById.get(p.id) || p.email || undefined;
                            const linked = isLinked('people', p.id);
                            return (
                              <CommandItem
                                key={p.id}
                                value={`person ${name} ${subtitle ?? ''} ${p.email} ${p.id}`}
                                disabled={linked}
                                onSelect={() => void pick('people', p.id, () => setContactOpen(false))}
                              >
                                <User className="size-3.5 shrink-0 text-muted-foreground" />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate">{name}</div>
                                  {subtitle && (
                                    <div className="truncate text-[11px] text-muted-foreground">
                                      {subtitle}
                                    </div>
                                  )}
                                </div>
                                {linked && (
                                  <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                                    Linked
                                  </span>
                                )}
                              </CommandItem>
                            );
                          })}
                        </CommandGroup>
                      </>
                    )}
                    {otherAccounts.length > 0 && (
                      <>
                        {(threadContacts.length > 0 || otherPeople.length > 0) && (
                          <CommandSeparator />
                        )}
                        <CommandGroup heading="Companies">
                          {otherAccounts.map((a) => {
                            const subtitle = a.types[0] || a.email || undefined;
                            const linked = isLinked('accounts', a.id);
                            return (
                              <CommandItem
                                key={a.id}
                                value={`company ${a.name} ${subtitle ?? ''} ${a.email} ${a.id}`}
                                disabled={linked}
                                onSelect={() =>
                                  void pick('accounts', a.id, () => setContactOpen(false))
                                }
                              >
                                <Building2 className="size-3.5 shrink-0 text-muted-foreground" />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate">{a.name}</div>
                                  {subtitle && (
                                    <div className="truncate text-[11px] text-muted-foreground">
                                      {subtitle}
                                    </div>
                                  )}
                                </div>
                                {linked && (
                                  <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                                    Linked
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
                {renderPopoverFooter({
                  createLabel: 'New contact',
                  onCreate: onCreateContact,
                  close: () => setContactOpen(false),
                })}
              </PopoverContent>
            </Popover>
          </div>
        </div>
      </div>
    </div>
  );
}
