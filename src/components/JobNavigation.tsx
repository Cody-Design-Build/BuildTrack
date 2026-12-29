import type { ComponentType } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import type { Job } from '../data';
import { isJobClosed } from '../jobs';
import { useLookups } from '../lookups';
import { Breadcrumb, type CrumbItem } from '../navigation';
import { usePlugins, useSlot } from '../plugins/registry';
import { jobHref } from '../urls';

/** Built-in Overview, Billing (when any money-in plugin is on), Costs (when any money-out plugin is on), plus plugin tabs. */
export function useJobTabs() {
  const plugins = usePlugins();
  const billingSections = useSlot('jobBilling');
  const costSections = useSlot('jobCosts');
  const tabs: { id: string; label: string; order: number; component: ComponentType<{ job: Job }> | null }[] = [
    { id: 'overview', label: 'Overview', order: 0, component: null },
    ...(billingSections.length ? [{ id: 'billing', label: 'Billing', order: 20, component: null }] : []),
    ...(costSections.length ? [{ id: 'costs', label: 'Costs', order: 30, component: null }] : []),
    ...plugins.flatMap((p) => p.jobTabs ?? []),
  ];
  return tabs.sort((x, y) => x.order - y.order);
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
  return (
    <nav className="j-tabs md:flex-wrap md:overflow-visible" aria-label="Job sections">
      {tabs.map(({ id, label }) => (
        <Link key={id} to={jobHref(job.id, id)} replace={replace}
          aria-current={id === active ? 'location' : undefined}
          className={'j-tab inline-flex items-center' + (id === active ? ' active' : '')}>
          {label}
        </Link>
      ))}
    </nav>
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
              { label: tabs.find(t => t.id === section)?.label ?? section, to: jobHref(job.id, section) },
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
