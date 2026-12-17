// Searchable combobox for picking a project, showing active projects by default.
import { useRef, useState } from 'react';
import { Check, ChevronsUpDown, X } from 'lucide-react';
import { useLookups } from '../../lookups';
import { isJobClosed } from '../../jobs';
import { useStoreOf } from '../../store';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ProjectStatusDot, isClosedProject } from './ProjectForm';
import type { Project, TasksDb } from './types';

export function ProjectPicker({
  value,
  onChange,
  jobId,
  placeholder = 'No project (optional)',
  allowClear,
  id,
}: {
  value: string;
  onChange: (id: string) => void;
  jobId?: string;
  placeholder?: string;
  allowClear?: boolean;
  id?: string;
}) {
  const { db } = useStoreOf<TasksDb>();
  const L = useLookups();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [showClosed, setShowClosed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const chosen = value ? db.projects.find((p) => p.id === value) : undefined;
  const isClosed = (p: Project) => {
    if (isClosedProject(p.status)) return true;
    const job = p.jobId ? L.job.get(p.jobId) : undefined;
    return Boolean(job && isJobClosed(job));
  };
  const allProjects = [...db.projects].sort((a, b) => a.name.localeCompare(b.name));
  const closedCount = allProjects.filter(isClosed).length;
  const visibleProjects = showClosed ? allProjects : allProjects.filter((p) => !isClosed(p) || p.id === value);

  const onJob = jobId
    ? visibleProjects
        .filter((p) => p.jobId === jobId)
        .sort((a, b) => Number(isClosed(a)) - Number(isClosed(b)) || a.name.localeCompare(b.name))
    : [];
  const otherActive = visibleProjects.filter((p) => (!jobId || p.jobId !== jobId) && !isClosed(p));
  const otherClosed = visibleProjects.filter((p) => (!jobId || p.jobId !== jobId) && isClosed(p));

  const pick = (projectId: string) => {
    onChange(projectId);
    setOpen(false);
    setSearch('');
    setShowClosed(false);
  };

  const renderProjectItem = (p: Project) => {
    const job = p.jobId ? L.job.get(p.jobId) : undefined;
    const jobName = job ? (isJobClosed(job) ? `${job.name} (Closed)` : job.name) : '';
    const sub = jobName || 'Standalone';
    return (
      <CommandItem key={p.id} value={`${p.name} ${sub} ${p.status} ${p.id}`} onSelect={() => pick(p.id)}>
        <ProjectStatusDot status={p.status} className="mt-1 self-start" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium">{p.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{p.status}</span>
          </div>
          <div className="truncate text-xs text-muted-foreground">{sub}</div>
        </div>
        <Check className={cn('ml-auto shrink-0', value === p.id ? 'opacity-100' : 'opacity-0')} />
      </CommandItem>
    );
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          setSearch('');
          setShowClosed(false);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} className="h-9 w-full justify-between bg-card px-3 font-normal">
          {chosen ? (
            <span className="flex min-w-0 items-center gap-2">
              <ProjectStatusDot status={chosen.status} />
              <span className="truncate">{chosen.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{chosen.status}</span>
            </span>
          ) : (
            <span className="truncate text-muted-foreground">{placeholder}</span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {allowClear && chosen && (
              <span
                role="button"
                tabIndex={0}
                aria-label="Clear"
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={(e) => {
                  e.stopPropagation();
                  onChange('');
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.stopPropagation(), onChange(''))}
              >
                <X className="size-3.5" />
              </span>
            )}
            <ChevronsUpDown className="size-4 opacity-50" />
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
        <Command>
          <CommandInput ref={inputRef} placeholder="Search projects…" value={search} onValueChange={setSearch} />
          <CommandList>
            <CommandEmpty>No matching projects.</CommandEmpty>
            {onJob.length > 0 && <CommandGroup heading="Projects on this job">{onJob.map(renderProjectItem)}</CommandGroup>}
            {onJob.length > 0 && (otherActive.length > 0 || otherClosed.length > 0) && <CommandSeparator />}
            {otherActive.length > 0 && (
              <CommandGroup heading={jobId ? 'Other active projects' : 'Active projects'}>
                {otherActive.map(renderProjectItem)}
              </CommandGroup>
            )}
            {otherActive.length > 0 && otherClosed.length > 0 && <CommandSeparator />}
            {otherClosed.length > 0 && <CommandGroup heading="Completed / archived">{otherClosed.map(renderProjectItem)}</CommandGroup>}
          </CommandList>
          {closedCount > 0 && (
            <div className="border-t p-1">
              <button
                type="button"
                className="flex w-full items-center justify-center rounded-sm px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                onClick={() => {
                  setShowClosed((s) => !s);
                  inputRef.current?.focus();
                }}
              >
                {showClosed ? 'Hide completed / archived' : `Show completed / archived (${closedCount})`}
              </button>
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
