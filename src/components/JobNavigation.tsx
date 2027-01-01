import { useState, type ComponentType } from 'react';
import { CalendarDays, Calculator, Check, ChevronDown, ChevronRight, FolderOpen, LayoutDashboard, ListChecks, Package, Wallet, X, type LucideIcon } from 'lucide-react';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from './ui/sheet';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { Job } from '../data';
import { isJobClosed } from '../jobs';
import { useLookups } from '../lookups';
import { Breadcrumb, type CrumbItem } from '../navigation';
import { usePlugins, useSlot } from '../plugins/registry';
import { jobHref } from '../urls';

type Section = { id: string; label: string; group: string; component: ComponentType<{ job: Job }> | null };

// Each destination keeps its own URL. Only installed views appear in navigation.
const groups: [string, [string, string][]][] = [
  ['Overview', [['overview', 'Details'], ['log', 'Activity log']]],
  ['Estimating', [['estimating', 'Proposals'], ['change-orders', 'Change orders'], ['bids', 'Subcontractor bids']]],
  ['Financials', [['financials', 'Summary'], ['invoices', 'Invoices'], ['bills', 'Bills'], ['expenses', 'Expenses'], ['costs', 'Job costing']]],
  ['Schedule', [['schedule', 'Schedule'], ['crew', 'Crew']]],
  ['Tasks', [['tasks', 'Open'], ['completed-tasks', 'Completed']]],
  ['Procurement', [['procurement', 'Procurement']]],
  ['Documents', [['documents', 'All documents'], ['packets', 'Packets'], ['attached', 'Signed & attached']]],
];

export function useJobTabs(): Section[] {
  const plugins = usePlugins();
  const billing = useSlot('jobBilling');
  const costs = useSlot('jobCosts');
  const views = new Map<string, Section['component']>([['overview', null]]);
  const registered = plugins.flatMap(p => p.jobTabs ?? []).sort((a, b) => a.order - b.order);
  for (const tab of registered) views.set(tab.id, tab.component);
  if (costs.length) views.set('costs', null);
  if (billing.length || costs.length || ['bills', 'invoices', 'expenses', 'estimating'].some(id => views.has(id))) {
    views.set('financials', null);
  }
  const tabs: Section[] = [];
  for (const [group, pages] of groups) {
    for (const [id, label] of pages) {
      if (views.has(id)) tabs.push({ id, label, group, component: views.get(id) ?? null });
    }
  }
  for (const tab of registered) {
    if (!tabs.some(t => t.id === tab.id)) tabs.push({ ...tab, group: tab.label });
  }
  return tabs;
}

export function jobTrail(job: Job, tabs: Section[], active: string): CrumbItem[] {
  const tab = tabs.find(t => t.id === active);
  if (!tab || active === 'overview') return [];
  const first = tabs.find(t => t.group === tab.group) ?? tab;
  return [
    { label: tab.group, to: jobHref(job.id, first.id) },
    ...(tab.label === tab.group ? [] : [{ label: tab.label, to: jobHref(job.id, active) }]),
  ];
}

export function JobBreadcrumb({ job, trail = [] }: { job: Job; trail?: CrumbItem[] }) {
  const customer = useLookups().customers(job.id)[0];
  return <Breadcrumb items={[
    { label: 'Jobs', to: '/jobs' },
    ...(customer ? [{ label: customer.name, to: customer.href }] : []),
    { label: job.name, to: jobHref(job.id) },
    ...trail,
  ]} />;
}

const areaIcons: Record<string, LucideIcon> = {
  Overview: LayoutDashboard, Estimating: Calculator, Financials: Wallet, Schedule: CalendarDays,
  Tasks: ListChecks, Procurement: Package, Documents: FolderOpen,
};

function MobileJobPicker({ job, tabs, primary, current, replace }: {
  job: Job; tabs: Section[]; primary: Section[]; current: Section; replace: boolean;
}) {
  const [expanded, setExpanded] = useState(current.group);
  const Icon = areaIcons[current.group] ?? FolderOpen;
  return (
    <Sheet onOpenChange={open => { if (open) setExpanded(current.group); }}>
      <div className="border-b bg-card px-4 py-2 md:hidden print:hidden">
        <SheetTrigger className="flex min-h-11 w-full items-center gap-2 rounded-lg border bg-background px-3 text-left text-sm shadow-xs">
          <Icon className="size-4 shrink-0 text-primary" />
          <span className="sr-only">Job sections: </span>
          <span className="font-semibold">{current.group}</span>
          {current.label !== current.group && <>
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate text-muted-foreground">{current.label}</span>
          </>}
          <ChevronDown className="ml-auto size-4 shrink-0" />
        </SheetTrigger>
      </div>
      <SheetContent side="bottom" showCloseButton={false} overlayClassName="z-[70]" className="z-[71] mx-auto h-[min(90dvh,42rem)] max-w-lg gap-0 rounded-t-2xl bg-card">
        <SheetHeader className="relative gap-0.5 border-b pr-16">
          <SheetTitle>Job sections</SheetTitle>
          <SheetDescription className="truncate">{job.name}</SheetDescription>
          <SheetClose asChild>
            <Button variant="outline" size="icon-lg" aria-label="Close" className="absolute right-3 top-3 size-11">
              <X className="size-5" />
            </Button>
          </SheetClose>
        </SheetHeader>
        <nav aria-label="Choose job view" className="overflow-y-auto overscroll-contain p-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {primary.map(({ group }) => {
            const items = tabs.filter(t => t.group === group);
            const AreaIcon = areaIcons[group] ?? FolderOpen;
            const open = expanded === group;
            const row = 'flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-sm font-semibold';
            const heading = <><AreaIcon className="size-5" />{group}</>;
            const destination = (item: Section, single = false) => (
              <SheetClose key={item.id} asChild>
                <Link to={jobHref(job.id, item.id)} replace={replace}
                  aria-current={current.id === item.id ? 'location' : undefined}
                  className={(single ? row : 'flex min-h-11 items-center rounded-lg pl-11 pr-3 text-sm') +
                    (current.id === item.id ? ' bg-primary/10 font-semibold text-primary' : ' hover:bg-muted')}>
                  {single ? heading : item.label}
                  {current.id === item.id && <Check className="ml-auto size-4" />}
                </Link>
              </SheetClose>
            );
            if (items.length === 1) return destination(items[0], true);
            return (
              <div key={group}>
                <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? '' : group)}
                  className={row + (group === current.group ? ' text-primary' : ' hover:bg-muted')}>
                  {heading}
                  <ChevronDown className={'ml-auto size-4 transition-transform' + (open ? ' rotate-180' : '')} />
                </button>
                {open && items.map(item => destination(item))}
              </div>
            );
          })}
        </nav>
      </SheetContent>
    </Sheet>
  );
}

export function JobSections({ job, tabs, active, replace = false }: {
  job: Job;
  tabs: ReturnType<typeof useJobTabs>;
  active: string;
  replace?: boolean;
}) {
  const current = tabs.find(t => t.id === active);
  const primary = tabs.filter((t, i) => tabs.findIndex(other => other.group === t.group) === i);
  const secondary = tabs.filter(t => t.group === current?.group);
  return (
    <>
      {current && <MobileJobPicker job={job} tabs={tabs} primary={primary} current={current} replace={replace} />}
      <nav className="j-tabs hidden flex-wrap md:flex" aria-label="Job sections">
        {primary.map(({ id, group }) => (
          <Link key={id} to={jobHref(job.id, id)} replace={replace}
            aria-current={group === current?.group ? 'location' : undefined}
            className={'j-tab inline-flex items-center' + (group === current?.group ? ' active' : '')}>
            {group}
          </Link>
        ))}
      </nav>
      {secondary.length > 1 && (
        <nav className="hidden flex-wrap gap-1 border-b bg-card px-3 py-2 sm:px-5 md:flex" aria-label="Job views">
          {secondary.map(({ id, label }) => (
            <Link key={id} to={jobHref(job.id, id)} replace={replace}
              aria-current={id === active ? 'location' : undefined}
              className="rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=location]:bg-primary/10 aria-[current=location]:text-primary">
              {label}
            </Link>
          ))}
        </nav>
      )}
    </>
  );
}

/** Child records keep their own heading and actions under the job navigation. */
export function JobRecordHeader({ job, section, record }: { job: Job; section: string; record: string }) {
  const tabs = useJobTabs();
  return (
    <div className="print:hidden">
      <div className="flex items-center gap-3 px-4 py-1.5 sm:px-6 xl:py-3">
        <div className="min-w-0">
          <div className="crumb">
            <JobBreadcrumb job={job} trail={[
              ...jobTrail(job, tabs, section),
              { label: record },
            ]} />
          </div>
          <Link className="hidden xl:block truncate text-lg font-semibold hover:underline" to={jobHref(job.id)}>{job.name}</Link>
        </div>
        {isJobClosed(job) && <Badge variant="secondary">Closed</Badge>}
      </div>
      <JobSections job={job} tabs={tabs} active={section} />
    </div>
  );
}
