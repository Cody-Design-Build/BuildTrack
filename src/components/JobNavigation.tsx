import type { ComponentType } from 'react';
import { Link } from 'react-router-dom';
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
  ['Materials', [['procurement', 'Materials']]],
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
      <nav className="j-tabs flex-wrap" aria-label="Job sections">
        {primary.map(({ id, group }) => (
          <Link key={id} to={jobHref(job.id, id)} replace={replace}
            aria-current={group === current?.group ? 'location' : undefined}
            className={'j-tab inline-flex items-center' + (group === current?.group ? ' active' : '')}>
            {group}
          </Link>
        ))}
      </nav>
      {secondary.length > 1 && (
        <nav className="flex flex-wrap gap-1 border-b bg-card px-3 py-2 sm:px-5" aria-label="Job views">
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
