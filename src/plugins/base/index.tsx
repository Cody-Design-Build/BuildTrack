import { relate, related } from '../../relations';
import { PageEvidence, PageChat } from '../../components/PageEvidence';
import { evaluate, initial, restore, textOf, type View } from './view';
import { ViewTools, Resize, width } from './ViewTools';
import { currentCompany, signedInAccount } from '../../cloud';
import { Fragment, useContext, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, NavLink, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, Database, Network, Table2 } from 'lucide-react';
import { BasePilot } from '../../components/BasePilot';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { useHistorySource, useStore } from '../../store';
import { usePlugins } from '../registry';
import { definePlugin } from '../sdk';
import { fmtDate, meOf, todayYmd } from '../../model';
import { jobHref } from '../../urls';
import { isHistoryEntryVisible, type ResolvedEntry } from '../../core/history/source';
import base from './base';
import { catalog, junctions, label, targets, title, type Catalog, type Row, type Table as Source } from './rows';

const path = (key: string, id?: string) => '/base/' + key + (id ? '?record=' + encodeURIComponent(id) : '');
const control = 'h-9 min-w-0 rounded-md border bg-card px-3 text-sm';
const link = 'text-primary hover:underline';
function useCatalog() {
  const { db } = useStore();
  const plugins = usePlugins();
  const pilot = useContext(BasePilot);
  return useMemo(() => (pilot ? catalog(db, plugins) : new Map<string, Source>()), [db, plugins, pilot]);
}

function Sidebar({ collapsed }: { collapsed: boolean }) {
  const tables = useCatalog();
  const [q, search] = useState('');
  const groups = new Set([...tables.values()].map((t) => t.group));
  const item =
    'flex h-9 items-center gap-2 rounded-md px-2 text-sm hover:bg-muted aria-[current=page]:bg-primary/10 aria-[current=page]:text-primary';
  return (
    <nav aria-label="Main" className="min-h-0 flex-1 overflow-auto p-3">
      <NavLink to="/base/overview" end className={item} title="Overview">
        <Database size={16} />
        {!collapsed && 'Overview'}
      </NavLink>
      <NavLink to="/base/relationships" className={item} title="Relationships">
        <Network size={16} />
        {!collapsed && 'Relationships'}
      </NavLink>
      {!collapsed && (
        <input
          type="search"
          aria-label="Find table"
          placeholder="Find table"
          className={control + ' my-2 w-full'}
          value={q}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {!collapsed &&
        [...groups].map((group) => {
          const list = [...tables.values()].filter(
            (t) => t.group === group && label(t.key).toLowerCase().includes(q.trim().toLowerCase()),
          );
          return list.length ? (
            <details open key={group}>
              <summary className="cursor-pointer px-2 py-2 text-xs font-semibold text-muted-foreground">{group}</summary>
              {list.map((t) => (
                <NavLink key={t.key} className={item} to={path(t.key)}>
                  <Table2 className="size-4 shrink-0" />
                  {label(t.key)}
                  <span className="ml-auto text-xs tabular-nums">{t.rows.length}</span>
                </NavLink>
              ))}
            </details>
          ) : null;
        })}
    </nav>
  );
}

function History({ table, id }: { table: Source; id?: string }) {
  const history = useHistorySource();
  const { db } = useStore();
  const me = meOf(db)?.id;
  const [entries, set] = useState<ResolvedEntry[]>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    let live = true;
    const collection = table.key;
    const lists = collection === 'links' ? [...junctions, 'links'] : [collection];
    Promise.all(lists.map(async key => {
      const prefix = key === 'links' || collection !== 'links' ? '' : key + ':';
      if (id && prefix && !id.startsWith(prefix)) return [];
      const events = await history.list({ limit: 100, ...(id ? { record: { collection: key, id: id.slice(prefix.length) } } : { collection: key }) });
      return events.map(e => ({ ...e, recordId: prefix + e.recordId }));
    })).then(groups => groups.flat().sort((a,b) => b.seq - a.seq).slice(0,100))
      .then((rows) => {
        if (live) set(rows);
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [history, table.key, id]);
  if (failed) return <p role="alert">Could not load history.</p>;
  if (!entries) return <p>Loading history…</p>;
  const visible = entries.filter((e) => table.index.has(e.recordId) && isHistoryEntryVisible(e, me));
  return (
    <div className="divide-y text-sm">
      <p className="py-3 text-muted-foreground">Recent changes to visible records · last 100 events</p>
      {!visible.length && <p className="py-3">No visible changes.</p>}
      {visible.map((e) => (
        <div key={e.seq} className="py-3">
          <Link className={link} to={path(table.key, e.recordId)}>
            {title(table, table.index.get(e.recordId)!)}
          </Link>
          <div>
            {e.op} · {e.who.name} · {e.via.kind}
          </div>
          <time className="text-xs text-muted-foreground">{new Date(e.at).toLocaleString()}</time>
        </div>
      ))}
    </div>
  );
}

function display(tables: Catalog, table: Source, row: Row, field: string) {
  const value = row[field];
  if (value == null || value === '') return '—';
  if (table.key === 'links' && (field === 'from' || field === 'to')) {
    return <Link className={link} to={path(String(row[field + 'Collection']), String(row[field + 'Id']))}>{value}</Link>;
  }
  const keys = targets(table.key, field);
  if (keys.length)
    return (Array.isArray(value) ? value : [String(value)]).map((id, i) => {
      const target = keys.map((k) => tables.get(k)).find((t) => t?.index.has(id));
      return (
        <span key={id + i}>
          {i ? ', ' : ''}
          {target ? (
            <Link className={link} to={path(target.key, id)}>
              {title(target, target.index.get(id)!)}
            </Link>
          ) : (
            'Unavailable'
          )}
        </span>
      );
    });
  if (field === 'done') return value ? 'Done' : 'Open';
  if (field === 'progress') return value + '%';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)) return fmtDate(value);
  return Array.isArray(value) ? value.join(', ') : String(value);
}

function Relations({ tables, current }: { tables: Catalog; current?: Source }) {
  return (
    <ul className="divide-y rounded-lg border bg-card text-sm">
      {[...tables.values()].flatMap((t) =>
        t.fields.flatMap((f) =>
          targets(t.key, f).map((key) => {
            const dest = tables.get(key);
            if (!dest || (current && t !== current && dest !== current)) return null;
            const count = t.rows.filter((r) => [r[f]].flat().some((v) => typeof v === 'string' && dest.index.has(v))).length;
            return (
              <li key={t.key + f + key} className="flex flex-wrap items-center gap-2 p-3">
                <Link className={link} to={path(t.key)}>
                  {label(t.key)}
                </Link>
                <code className="text-xs">{f}</code> →
                <Link className={link} to={path(key)}>
                  {label(key)}
                </Link>
                <span className="ml-auto text-xs text-muted-foreground">{count} linked rows</span>
              </li>
            );
          }),
        ),
      )}
      <li className="hidden p-3 only:block">No declared relationships.</li>
    </ul>
  );
}

function Relationships({tables,table,row}:{tables:Catalog; table:Source; row:Row}) {
  const {db,update}=useStore();
  const plugins=usePlugins();
  const [query,search]=useState('');
  const ref={collection:table.key,id:row.id};
  const existing=related(db,tables,ref);
  const term=query.trim().toLowerCase();
  const choices=term ? [...tables.values()].filter(t=>t.key!=='links').flatMap(t=>t.rows.filter(r=>
    !(t.key===table.key && r.id===row.id) &&
    !existing.some(e=>e.collection===t.key && e.id===r.id) &&
    (label(t.key)+' '+title(t,r)).toLowerCase().includes(term)
  ).slice(0,10).map(r=>({collection:t.key,id:r.id}))).slice(0,10) : [];
  function change(other:typeof ref,remove=false){
    update(current=>relate(current,catalog(current,plugins),ref,other,remove),remove?'Unlink records':'Link records');
    search('');
  }
  function name(other:typeof ref){
    const source=tables.get(other.collection)!;
    return label(source.key)+' · '+title(source,source.index.get(other.id)!);
  }
  return <section className="space-y-2 border-t py-3 text-sm">
    <h3 className="font-semibold">Related records</h3>
    {existing.map(other=><div className="flex justify-between gap-2" key={path(other.collection,other.id)}>
      <Link className={link} to={path(other.collection,other.id)}>{name(other)}</Link>
      <button onClick={()=>change(other,true)}>Unlink</button>
    </div>)}
    <input className={control+' w-full px-2'} placeholder="Search records to link" aria-label="Search records to link" value={query} onChange={e=>search(e.target.value)}/>
    {term && !choices.length && <p>No matching records</p>}
    {choices.map(other=><button className="block text-left text-primary" key={path(other.collection,other.id)} onClick={()=>change(other)}>Link {name(other)}</button>)}
  </section>;
}

function Incoming({ tables, table, row }: { tables: Catalog; table: Source; row: Row }) {
  return (
    <>
      {[...tables.values()].map((source) => {
        const keys = source.key === 'links' ? ['from', 'to'] : source.fields.filter((f) => targets(source.key, f).includes(table.key));
        if (!keys.length) return null;
        const matches = source.rows.filter((r) => keys.some((k) => source.key === 'links'
          ? r[k + 'Collection'] === table.key && r[k + 'Id'] === row.id && r.relationship !== 'Related to'
          : [r[k]].flat().includes(row.id)));
        if (!matches.length) return null;
        return (
          <details key={source.key} className="border-t py-2 text-sm">
            <summary className="cursor-pointer font-medium">
              {label(source.key)} · {matches.length}
            </summary>
            {matches.map((r) => (
              <Link className={link + ' block break-words py-1'} key={r.id} to={path(source.key, r.id)}>
                {title(source, r)}
              </Link>
            ))}
          </details>
        );
      })}
    </>
  );
}

function Grid({ table, tables }: { table: Source; tables: Catalog }) {
  const Editor = usePlugins().find(p => p.collections?.includes(table.key) && p.explorerCell)?.explorerCell;
  function cell(id: string, field: string, content: React.ReactNode) {
    return Editor ? <Editor collection={table.key} id={id} field={field}>{content}</Editor> : content;
  }
  const chat=useContext(PageChat);
  const [params, setParams] = useSearchParams();
  const [q, search] = useState('');
  const [tab, show] = useState('Data');
  const [detail, inspect] = useState('Details');
  const navigate = useNavigate();
  const selected = table.index.get(params.get('record') ?? '');
  const draftKey = JSON.stringify(['base-view-v1', currentCompany(), signedInAccount()?.email, table.key, table.fields]);
  const [view, setView] = useState<View>(() => {
    try {
      const saved = sessionStorage.getItem(draftKey);
      if (saved) return restore(table, saved);
    } catch {
      /* Storage can be disabled. */
    }
    return initial(table);
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify(view));
    } catch {
      /* Keep the in-memory draft. */
    }
  }, [draftKey, view]);
  const today = todayYmd();
  const { rows, groups } = useMemo(() => evaluate(tables, table, view, q, today), [tables, table, view, q, today]);
  const reset = () => {
    setView(initial(table));
    search('');
  };
  const size = view.columns.reduce((sum, f) => sum + width(view, f), 0);
  const jobIds = new Set(table.rows.map((r) => r.jobId));
  const jobs = tables.get('jobs')?.rows.filter((r) => jobIds.has(r.id)) ?? [];
  const href =
    selected &&
    (table.key === 'jobs'
      ? jobHref(selected.id)
      : table.key === 'tasks'
        ? '/tasks?id=' + encodeURIComponent(selected.id)
        : '');
  function tabs(names: string[], active: string, change: (s: string) => void) {
    return (
      <div className="flex flex-wrap gap-1 border-b">
        {names.map((n) => (
          <button
            key={n}
            aria-pressed={active === n}
            onClick={() => change(n)}
            className="border-b-2 border-transparent px-2 py-2 text-sm text-muted-foreground hover:text-foreground aria-pressed:border-primary aria-pressed:text-foreground"
          >
            {n}
          </button>
        ))}
      </div>
    );
  }
  return (
    <>
      {chat?.open && <PageEvidence label={'Base · '+label(table.key)+(selected?' · '+title(table,selected):'')}
        jobName={selected && table.key==='jobs'?String(selected.name):undefined}
        scope={selected?{selection:'Selected record',fields:table.fields}:{tab,query:q,filters:view.filters,sorts:view.sorts,group:view.group,columns:view.columns,
          numericSums:Object.fromEntries(view.columns.filter(f=>rows.some(r=>typeof r[f]==='number')).map(f=>[f,rows.reduce((n,r)=>n+(typeof r[f]==='number'?Number(r[f]):0),0)]))}}
        rows={(selected?[selected]:rows).map(row=>Object.fromEntries((selected?table.fields:view.columns).map(f=>[f,targets(table.key,f).length?textOf(tables,table,row,f):row[f]])))}/>}
      {selected && chat?.open && <button className={control} onClick={()=>setParams({}, {replace:true})}>Clear selection · {title(table,selected)}</button>}
      {tabs(['Data', 'Fields', 'Relationships', 'History'], tab, show)}
      {tab === 'Data' && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input
              className={control + ' w-44'}
              type="search"
              aria-label="Search records"
              placeholder="Search records"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            {jobs.length > 0 && (
              <select
                className={control + ' max-w-48'}
                aria-label="Jump to job"
                value=""
                onChange={(e) => navigate(path('jobs', e.target.value))}
              >
                <option value="" disabled>
                  Jump to job
                </option>
                {jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name}
                  </option>
                ))}
              </select>
            )}
            <span className="ml-auto text-xs text-muted-foreground">
              {rows.length} of {table.rows.length} records
            </span>
          </div>
          <ViewTools table={table} view={view} change={setView} reset={reset} />
          <div className="min-h-0 overflow-hidden rounded-lg border bg-card [&>div]:max-h-full [&>div]:overflow-auto">
            <Table aria-label={label(table.key)} className="table-fixed" style={{ width: size }}>
              <colgroup>
                {view.columns.map((f) => (
                  <col key={f} style={{ width: width(view, f) }} />
                ))}
              </colgroup>
              <TableHeader className="sticky top-0 z-10 bg-muted">
                <TableRow>
                  {view.columns.map((f) => (
                    <TableHead
                      key={f}
                      className="relative truncate border-r pr-3 first:sticky first:left-0 first:z-10 first:bg-muted"
                    >
                      {label(f)}
                      <Resize field={f} view={view} change={setView} />
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.map((group) => (
                  <Fragment key={group.key}>
                    {view.group && (
                      <TableRow>
                        <TableCell colSpan={view.columns.length} className="bg-muted/60">
                          <span className="sticky left-2 font-medium">
                            {label(view.group)} · {group.name || 'Empty'} ({group.rows.length})
                          </span>
                        </TableCell>
                      </TableRow>
                    )}
                    {group.rows.map((r) => (
                      <TableRow key={r.id}>
                        {view.columns.map((f, i) => (
                          <TableCell key={f} className="truncate border-r py-0 first:sticky first:left-0 first:bg-card">
                            {i ? (
                              cell(r.id, f, display(tables, table, r, f))
                            ) : (
                              <div className="flex min-h-10 min-w-0 overflow-hidden items-center gap-2">
                                <button
                                  aria-label={'Inspect ' + title(table, r)}
                                  className="shrink-0 rounded p-1 hover:bg-muted"
                                  onClick={() => setParams({ record: r.id })}
                                  onKeyDown={(e) => {
                                    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
                                    e.preventDefault();
                                    const tr = e.currentTarget.closest('tr');
                                    const buttons = Array.from(
                                      tr
                                        ?.closest('tbody')
                                        ?.querySelectorAll<HTMLButtonElement>('button[aria-label^="Inspect "]') ?? [],
                                    );
                                    buttons[buttons.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
                                  }}
                                >
                                  <ArrowUpRight size={16} />
                                </button>
                                {cell(r.id, f, targets(table.key, f).length || (table.key === 'links' && ['from','to'].includes(f)) ? (
                                  display(tables, table, r, f)
                                ) : (
                                  <button
                                    className="truncate font-medium hover:underline"
                                    onClick={() => setParams({ record: r.id })}
                                  >
                                    {display(tables, table, r, f)}
                                  </button>
                                ))}
                              </div>
                            )}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
            {!rows.length && (
              <p className="p-6 text-sm">
                No matching records.{' '}
                <button className={link} onClick={reset}>
                  Reset view
                </button>
              </p>
            )}
          </div>
        </>
      )}
      {tab === 'Fields' && (
        <div className="overflow-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                {['Field', 'Stored key', 'Type or linked table', 'Filled'].map((s) => (
                  <TableHead key={s}>{s}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {table.fields.map((f) => {
                const values = table.rows.map((r) => r[f]).filter((v) => v != null && v !== '');
                return (
                  <TableRow key={f}>
                    <TableCell>{label(f)}</TableCell>
                    <TableCell>
                      <code>{f}</code>
                    </TableCell>
                    <TableCell>
                      {targets(table.key, f).join(' / ') ||
                        [...new Set(values.map((v) => (Array.isArray(v) ? 'list' : typeof v)))].join(', ') ||
                        'Unknown'}
                    </TableCell>
                    <TableCell>
                      {values.length} / {table.rows.length}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {tab === 'Relationships' && (
        <div className="overflow-auto">
          <Relations tables={tables} current={table} />
        </div>
      )}
      {tab === 'History' && (
        <div className="overflow-auto">
          <History table={table} />
        </div>
      )}
      <Sheet
        open={!!selected && !chat?.open}
        onOpenChange={(open) => {
          if (!open) {
            setParams({}, { replace: true });
            inspect('Details');
          }
        }}
      >
        {selected && (
          <SheetContent className="overflow-auto p-4">
            <SheetHeader>
              <SheetDescription>{label(table.key)} · Link records</SheetDescription>
              <SheetTitle className="break-all">{title(table, selected)}</SheetTitle>
            </SheetHeader>
            {chat && <button className={control} onClick={chat.toggle}>Ask Agent about this record</button>}
            {tabs(['Details', 'Raw JSON', 'History'], detail, inspect)}
            {detail === 'Details' && (
              <dl className="divide-y">
                {table.fields.map((f) => (
                  <div key={f} className="py-2 text-sm">
                    <dt className="text-xs text-muted-foreground">{label(f)}</dt>
                    <dd className="break-words">{display(tables, table, selected, f)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {detail === 'Details' && table.key !== 'links' && <Relationships key={path(table.key,selected.id)} tables={tables} table={table} row={selected} />}
            {detail === 'Details' && <Incoming tables={tables} table={table} row={selected} />}
            {detail === 'Raw JSON' && (
              <>
                <p className="text-xs text-muted-foreground">Approved fields only · public.records.data</p>
                <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
                  {JSON.stringify(selected, null, 2)}
                </pre>
              </>
            )}
            {detail === 'History' && <History key={selected.id} table={table} id={selected.id} />}
            {href && (
              <Link className={link} to={href}>
                Open in Surface ↗
              </Link>
            )}
          </SheetContent>
        )}
      </Sheet>
    </>
  );
}

function Explorer() {
  const tables = useCatalog();
  const key = useLocation().pathname.split('/')[2] || '';
  const navigate = useNavigate();
  const [params] = useSearchParams();
  if (junctions.includes(key)) {
    const id = params.get('record');
    return <Navigate to={path('links', id ? key + ':' + id : undefined)} replace />;
  }
  if (!key) return <Navigate to="/base/overview" replace />;
  const table = tables.get(key);
  const list = [...tables.values()];
  if (!tables.size)
    return (
      <p role="status" className="p-6">
        Base is in an owner-only pilot.
      </p>
    );
  return (
    <section className="flex [&>header]:shrink-0 h-[calc(100dvh-var(--top-h)-var(--tabs-h))] min-w-0 flex-col gap-3 overflow-auto p-3 sm:h-[calc(100dvh-var(--top-h))] sm:p-5">
      <header className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Base table"
          value={key}
          onChange={(e) => navigate(path(e.target.value))}
          className={control + ' max-w-full font-semibold'}
        >
          <option value="overview">Overview</option>
          <option value="relationships">Relationships</option>
          {list.map((t) => (
            <option key={t.key} value={t.key}>
              {label(t.key)}
            </option>
          ))}
        </select>
        <span className="ml-auto text-xs text-muted-foreground">Base · Link records</span>
      </header>
      {table ? (
        <Grid key={key} tables={tables} table={table} />
      ) : key === 'relationships' ? (
        <Relations tables={tables} />
      ) : key !== 'overview' ? (
        <p>
          This table is unavailable.{' '}
          <Link to="/base" className={link}>
            View tables
          </Link>
        </p>
      ) : (
        <>
          <h1 className="text-xl font-semibold">
            {list.length} tables · {list.reduce((sum, t) => sum + t.rows.length, 0)} visible records
          </h1>
          <p className="text-sm text-muted-foreground">
            Each row in public.records belongs to a company and collection. Its data column holds the record’s JSON. Counts
            reflect visible business records in this workspace. Private settings and system data are excluded.
          </p>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {[...new Set(list.map((t) => t.group))].map((group) => (
              <section key={group} className="rounded-lg border bg-card p-3">
                <h2 className="mb-2 px-2 text-xs font-semibold text-muted-foreground">{group}</h2>
                {list
                  .filter((t) => t.group === group)
                  .map((t) => (
                    <Link
                      key={t.key}
                      className="flex justify-between rounded px-2 py-2 text-sm hover:bg-muted"
                      to={path(t.key)}
                    >
                      {label(t.key)}
                      <span className="tabular-nums">{t.rows.length}</span>
                    </Link>
                  ))}
              </section>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
function RecordLinks({collection,id}:{collection:string;id:string}) {
  const tables=useCatalog();
  const [open,setOpen]=useState(false);
  const table=tables.get(collection);
  const row=table?.index.get(id);
  if(!table || !row) return null;
  return <>
    <button className={control+' flex items-center gap-1 px-3'} onClick={()=>setOpen(true)}><Network size={15}/>Links</button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent className="overflow-auto p-4">
        <SheetHeader>
          <SheetTitle>{title(table,row)}</SheetTitle>
          <SheetDescription>Links are visible from both records.</SheetDescription>
        </SheetHeader>
        <Relationships key={path(collection,id)} tables={tables} table={table} row={row}/>
        <Incoming tables={tables} table={table} row={row}/>
      </SheetContent>
    </Sheet>
  </>;
}

export default definePlugin({
  ...base,
  recordActions:[{id:'related-records',order:90,component:RecordLinks}],
  routes: ['/base', '/base/:table'].map((path) => ({ path, component: Explorer, sidebar: Sidebar })),
});
