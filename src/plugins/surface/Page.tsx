import { useSurfaceDestinations } from '../../components/SurfaceDestinations';
import { CompositionView } from '../../components/CompositionView';
import { AgentDataView } from '../../components/AgentDataView';
import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, CalendarDays, CircleAlert, ListChecks, Wrench } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SearchInput } from '../../components/Detail';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { fmtDate, meOf, todayYmd } from '../../model';
import { useStore } from '../../store';
import { taskRefs, usePlugins } from '../registry';
import { surfaceRows } from './data';
import type { SurfacePage } from '../../surface';

const sources = {
  jobs: { icon: Wrench, label: 'Active jobs' },
  tasks: { icon: ListChecks, label: 'Open tasks' },
  overdue: { icon: CircleAlert, label: 'Overdue tasks' },
  lookahead: { icon: CalendarDays, label: 'Due in the next 14 days' },
};

type Rows = NonNullable<ReturnType<typeof surfaceRows>['tasks']>;

function Records({ rows, jobs, title }: { rows: Rows; jobs: boolean; title: string }) {
  const [limit, setLimit] = useState(12);
  return (
    <Card className="col-span-full min-w-0 gap-0 overflow-hidden py-0">
      <div className="flex items-center justify-between gap-4 px-5 py-4">
        <h2 className="font-semibold">{title}</h2>
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">{rows.length}</span>
      </div>
      {rows.length === 0 ? (
        <p className="border-t px-5 py-6 text-sm text-muted-foreground">No matching {jobs ? 'jobs' : 'tasks'}.</p>
      ) : (
        <Table aria-label={title}>
          <TableHeader className="border-t bg-muted/40">
            <TableRow>
              <TableHead className="pl-5">{jobs ? 'Job' : 'Task'}</TableHead>
              <TableHead>{jobs ? 'Status' : 'Job'}</TableHead>
              <TableHead className="pr-5 text-right">{jobs ? 'End date' : 'Due date'}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.slice(0, limit).map(row => (
              <TableRow key={row.href}>
                <TableCell className="min-w-36 whitespace-normal py-3 pl-5">
                  <Link className="font-medium hover:underline" to={row.href}>{row.name}</Link>
                  {row.meta && <div className="mt-1 text-xs text-muted-foreground">{row.meta}</div>}
                </TableCell>
                <TableCell className="whitespace-normal text-muted-foreground">{row.detail || '—'}</TableCell>
                <TableCell className="pr-5 text-right tabular-nums">{fmtDate(row.date) || '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {rows.length > limit && (
        <Button variant="ghost" className="rounded-none border-t" onClick={() => setLimit(n => n + 12)}>
          Show more ({rows.length - limit} remaining)
        </Button>
      )}
    </Card>
  );
}

type PageProps = { page: SurfacePage; action?: React.ReactNode };

export function Page({ page, action }: PageProps) {
  const destinations = useSurfaceDestinations();
  if (page.composition) return <CompositionView key={JSON.stringify(page)} title={page.title} value={page.composition} actions={() => action} />;
  if (page.view) return <AgentDataView action={action} view={{ ...page.view, title: page.title }} />;
  if (page.to) {
    const target = destinations.find(item => item.to === page.to);
    return <section className="rounded-lg border bg-card p-4">
      <h2 className="font-semibold">{page.title}</h2>
      <p className="text-sm text-muted-foreground">Built-in page · {target?.label ?? 'Module unavailable'} ({page.to})</p>
    </section>;
  }
  return <CustomPage key={page.id} page={page} action={action}/>;
}

function CustomPage({ page, action }: PageProps) {
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const { db } = useStore();
  const plugins = usePlugins();
  const [today, setToday] = useState(todayYmd);
  useEffect(() => {
    const timer = window.setInterval(() => setToday(todayYmd()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const routes = useMemo(() => new Set(plugins.flatMap(p => p.routes?.map(r => r.path) ?? [])), [plugins]);
  const viewer = meOf(db)?.id;
  const data = useMemo(() => surfaceRows(
    routes.has('/jobs') ? db.jobs : undefined,
    routes.has('/tasks') ? taskRefs(db) : undefined,
    viewer, today, db.team,
  ), [db, routes, viewer, today]);

  return (
    <article className="grid min-w-0 grid-cols-1 gap-4 break-words sm:grid-cols-2 xl:grid-cols-3">
      <header className="col-span-full flex flex-wrap items-center justify-between gap-2">
        <h1 className="min-w-0 text-2xl font-semibold tracking-tight">{page.title}</h1>
        {action}
      </header>
      {page.blocks.some(block => block.kind === 'table' || block.kind === 'card') &&
        <SearchInput value={search} onChange={setSearch} placeholder="Search dashboard" className="col-span-full" />}
      {page.blocks.map((block, index) => {
        if (block.kind === 'text') {
          return <p key={index} className="col-span-full whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">{block.text}</p>;
        }
        if (block.kind === 'link' && routes.has(block.to)) {
          return (
            <Link key={index} to={block.to} className="flex items-center justify-between gap-3 rounded-xl border bg-card px-5 py-4 text-sm font-medium hover:bg-accent">
              {block.title}<ArrowUpRight className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          );
        }
        const source = block.kind === 'link' ? undefined : data[block.source];
        const rows = needle ? source?.filter(row => [row.name, row.detail, row.date, row.meta].some(field => field?.toLowerCase().includes(needle))) : source;
        if (block.kind === 'link' || !rows) {
          return <p key={index} className="col-span-full rounded-xl border border-dashed p-4 text-sm text-muted-foreground">{block.title} · Module unavailable</p>;
        }
        if (block.kind === 'table') {
          return <Records key={index} title={block.title} jobs={block.source === 'jobs'} rows={rows} />;
        }
        const { icon: Icon, label } = sources[block.source];
        return (
          <Card key={index} className="gap-2 p-5">
            <h2 className="flex items-center justify-between gap-3 text-sm font-medium">
              {block.title}<Icon className="size-4 shrink-0 text-muted-foreground" />
            </h2>
            <span className="text-3xl font-semibold tabular-nums tracking-tight">{rows.length}</span>
            {label !== block.title && <span className="text-xs text-muted-foreground">{label}</span>}
          </Card>
        );
      })}
    </article>
  );
}
