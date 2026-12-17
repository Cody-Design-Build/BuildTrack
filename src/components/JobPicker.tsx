// Searchable combobox for picking a job, showing active jobs by default.
import { useRef, useState } from 'react';
import { Check, ChevronsUpDown, X } from 'lucide-react';
import type { Job } from '../data';
import { isJobActive, isJobClosed } from '../jobs';
import { useLookups } from '../lookups';
import { useStore } from '../store';
import { StatusDot } from './Status';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

export const isActiveJob = isJobActive;

export function JobPicker({
  value,
  onChange,
  placeholder = 'Choose a job',
  allowClear,
  prioritizePartyId,
  disabled,
  id,
}: {
  value: string;
  onChange: (id: string) => void;
  placeholder?: string;
  allowClear?: boolean;
  prioritizePartyId?: string;
  disabled?: boolean;
  id?: string;
}) {
  const L = useLookups();
  const { db } = useStore();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const chosen = value ? L.job.get(value) : undefined;
  const linkedJobIds = new Set(prioritizePartyId ? (L.linksByParty.get(prioritizePartyId) ?? []).map((l) => l.jobId) : []);
  const allJobs = [...db.jobs].sort((a, b) => a.name.localeCompare(b.name));
  const inactiveCount = allJobs.filter((j) => !isJobActive(j)).length;
  const visibleJobs = showInactive ? allJobs : allJobs.filter((j) => isJobActive(j) || j.id === value);

  const linked = visibleJobs
    .filter((j) => linkedJobIds.has(j.id))
    .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name));
  const active = visibleJobs.filter((j) => !linkedJobIds.has(j.id) && isJobActive(j));
  const inactive = visibleJobs.filter((j) => !linkedJobIds.has(j.id) && !isJobActive(j));

  const pick = (jobId: string) => {
    onChange(jobId);
    setOpen(false);
    setSearch('');
    setShowInactive(false);
  };

  const renderJobItem = (j: Job) => {
    const customer = L.customerName(j.id);
    const closed = isJobClosed(j);
    return (
      <CommandItem key={j.id} value={`${j.name} ${j.address} ${customer} ${j.status} ${closed ? 'closed' : ''} ${j.id}`} onSelect={() => pick(j.id)}>
        <StatusDot status={j.status} className="mt-1 self-start" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={cn('truncate font-medium', closed && 'text-muted-foreground')}>{j.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {closed ? `Closed · ${j.status}` : j.status}
            </span>
          </div>
          {customer && <div className="truncate text-xs text-muted-foreground">{customer}</div>}
        </div>
        <Check className={cn('ml-auto shrink-0', value === j.id ? 'opacity-100' : 'opacity-0')} />
      </CommandItem>
    );
  };

  const isOpen = open && !disabled;

  return (
    <Popover
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (disabled) return;
        setOpen(nextOpen);
        if (!nextOpen) {
          setSearch('');
          setShowInactive(false);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={isOpen}
          disabled={disabled}
          className="h-9 w-full justify-between bg-card px-3 font-normal"
        >
          {chosen ? (
            <span className="flex min-w-0 items-center gap-2">
              <StatusDot status={chosen.status} />
              <span className="truncate">{chosen.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {isJobClosed(chosen) ? `Closed · ${chosen.status}` : chosen.status}
              </span>
            </span>
          ) : (
            <span className="truncate text-muted-foreground">{placeholder}</span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {allowClear && chosen && !disabled && (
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
          <CommandInput ref={inputRef} placeholder="Search jobs…" value={search} onValueChange={setSearch} />
          <CommandList>
            <CommandEmpty>No matching jobs.</CommandEmpty>
            {linked.length > 0 && <CommandGroup heading="Linked to contact">{linked.map(renderJobItem)}</CommandGroup>}
            {linked.length > 0 && (active.length > 0 || inactive.length > 0) && <CommandSeparator />}
            {active.length > 0 && <CommandGroup heading="Active jobs">{active.map(renderJobItem)}</CommandGroup>}
            {active.length > 0 && inactive.length > 0 && <CommandSeparator />}
            {inactive.length > 0 && <CommandGroup heading="Closed & completed jobs">{inactive.map(renderJobItem)}</CommandGroup>}
          </CommandList>
          {inactiveCount > 0 && (
            <div className="border-t p-1">
              <button
                type="button"
                className="flex w-full items-center justify-center rounded-sm px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                onClick={() => {
                  setShowInactive((s) => !s);
                  inputRef.current?.focus();
                }}
              >
                {showInactive ? 'Hide closed & completed jobs' : `Show closed & completed jobs (${inactiveCount})`}
              </button>
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
