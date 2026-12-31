import { createPortal } from 'react-dom';
import { useEffect, useState } from 'react';
import { Link2, Paperclip, X } from 'lucide-react';

export type Upload = { file: File; page?: number };
export type Receipt = { id: string; name: string; page?: number };
type RecordLink = { id: string; kind: 'job' | 'vendor' | 'customer' | 'change' | 'proposal'; related?: string[]; name: string };
export type ContextAction = 'api/context' | 'api/update' | 'api/brief' | 'api/file' | 'api/dropbox';
export function encodeFile({file, page}: Upload) {
  return new Promise<{name: string; data: string; page?: number}>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({name: file.name, page, data: String(reader.result).split(',')[1]});
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function appendFiles(files:Upload[], list:File[]) {
    const next = files.concat(list.map(file => ({file, page: /\.pdf$/i.test(file.name) ? 1 : undefined})));
    if (next.length > 3) throw Error('Choose up to three files.');
    if (next.some(({file}) => !file.size || !/\.(jpe?g|png|heic|heif|pdf)$/i.test(file.name)))
      throw Error('Choose a nonempty JPEG, PNG, HEIC, HEIF or PDF.');
    if (next.reduce((n, item) => n + item.file.size, 0) > 12 * 1024 * 1024) throw Error('Files must total 12 MiB or less.');
    return next;
}

export function Attachments({files, change, inputRef, reveal}: {reveal?: () => void; inputRef?: React.Ref<HTMLInputElement>; files: Upload[]; change: (files: Upload[]) => void}) {
  const [error, setError] = useState('');
  function add(list: FileList | null) {
    let next;
    try {next=appendFiles(files,Array.from(list ?? []));}
    catch(e){reveal?.(); return setError((e as Error).message);}
    setError('');
    change(next);
  }
  return <>
    <label className="btn cursor-pointer focus-within:ring-2" title="Up to 3 files, 12 MiB total">
      <Paperclip className="size-4"/> Attach
      <input ref={inputRef} className="sr-only" aria-label="Attach files" multiple type="file" accept=".jpg,.jpeg,.png,.heic,.heif,.pdf"
        onChange={e => { add(e.target.files); e.target.value = ''; }}/>
    </label>
    {files.map(({file,page}, i) => <div key={i} className="flex min-w-0 items-center gap-2 rounded-md bg-muted px-2 text-sm">
      <span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
      {page !== undefined && <label className="flex items-center gap-1">Page
        <input type="number" required min={1} max={9999} className="w-16 rounded-md border bg-background p-1" value={page || ''}
          onChange={e => change(files.map((item,j) => i === j ? {file, page: Number(e.target.value)} : item))}/>
      </label>}
      <button type="button" aria-label={'Remove ' + file.name} onClick={() => {change(files.filter((_,j) => j !== i)); setError('');}}><X className="size-4"/></button>
    </div>)}
    {error && <span role="alert">{error}</span>}
  </>;
}

type Directory = {directory: {status: string; records: RecordLink[]}; sessions: {id: string; links: string[]}[]};
export function JobContext({expandLinks,chips,showLinks,busy,id, draftLinks, change, load, save, brief, insert, reportJobs}: {
  expandLinks?:boolean; chips?:HTMLElement|null; showLinks?:()=>void; busy?:boolean;
  id: string | null; draftLinks: string[]; change: (ids: string[]) => void;
  reportJobs: (jobs: Map<string,string[]>, names:Map<string,string>) => void;
  load: () => Promise<Directory>; save: (ids: string[]) => Promise<void>;
  brief: (job: string) => Promise<string>; insert: (text: string) => void;
}) {
  const [records, setRecords] = useState<RecordLink[]>([]);
  const [saved, setSaved] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(()=>{if(expandLinks) setOpen(true);},[expandLinks]);
  const [query, setQuery] = useState('');
  const [decision,decide]=useState<string>();
  const [review, setReview] = useState<string>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(true);
  const ids = id ? saved : draftLinks;
  const [revision, retry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setPending(true);
    setError('');
    load().then(data => {
      if (cancelled) return;
      if (!data.directory || data.directory.status === 'unavailable') throw Error();
      const jobs = new Map(data.directory.records.filter(r=>r.kind==='job').map(r=>[r.id,r.name]));
      const labels = new Map<string,string[]>();
      const linked = new Map<string,string>();
      const namesById = new Map(data.directory.records.map(r=>[r.id,r.name]));
      for (const session of data.sessions) {
        const names = session.links.flatMap(key=>jobs.get(key) ?? []);
        if (names.length) labels.set(session.id,names);
        linked.set(session.id,session.links.map(key=>namesById.get(key)).join(' '));
      }
      reportJobs(labels,linked);
      setRecords(data.directory.records);
      setSaved(data.sessions.find(s => s.id === id)?.links ?? []);
    }).catch(() => { if (!cancelled) { reportJobs(new Map(),new Map()); setError('Directory unavailable. Links are unchanged.'); } })
      .finally(() => { if (!cancelled) setPending(false); });
    return () => { cancelled = true; };
  }, [id, revision]);
  async function toggle(key: string) {
    const row = records.find(r=>r.id===key);
    const next = ids.includes(key)
      ? ids.filter(x=>x!==key && !records.some(r=>r.id===x && (r.kind==='change'||r.kind==='proposal') && r.related?.includes(key)))
      : Array.from(new Set([...ids,...(row?.kind==='change'||row?.kind==='proposal'?row.related??[]:[]),key]));
    if(next.length>20) {setError('Choose at most 20 records.');return;}
    if (!id) return change(next);
    setPending(true);
    try { await save(next); setSaved(next); retry(n=>n+1); }
    catch { showLinks?.(); setError('Could not confirm the links. Reload the list.'); }
    finally { setPending(false); }
  }
  async function preview(key: string) {
    setPending(true);
    setOpen(false);
    try { setReview(await brief(key)); }
    catch { setError('Could not load this brief.'); }
    finally { setPending(false); }
  }
  const linkedRecords = records.filter(r=>ids.includes(r.id));
  return <>
    {chips && linkedRecords.length>0 && createPortal(<div className="mb-2 flex max-h-24 flex-wrap gap-1 overflow-auto" aria-label="Linked records">
      {linkedRecords.map(r=><span key={r.id} className="flex min-w-0 max-w-full items-center rounded-md border bg-muted text-xs">
        <button type="button" className="truncate px-2 py-1" title={r.name} onClick={showLinks}>{r.name}</button>
        <button type="button" className="p-1" aria-label={'Unlink '+r.name} disabled={busy||pending||!!error} onClick={()=>{setReview(undefined);void toggle(r.id);}}><X className="size-3.5"/></button>
      </span>)}
    </div>,chips)}
    <button type="button" className="btn" disabled={pending} aria-expanded={open} onClick={() => setOpen(!open)}>
      <Link2 className="size-4"/>{pending ? 'Loading context…' : 'Link records'}
    </button>
    {error && <button type="button" className="btn" onClick={() => retry(n => n+1)}>{error} Retry</button>}
    {!id && !pending && ids.some(key => !records.some(r => r.id === key)) &&
      <button type="button" className="btn" onClick={() => change(ids.filter(key => records.some(r => r.id === key)))}>Remove unavailable draft links</button>}
    {!chips && linkedRecords.map(r => <span key={r.id} className="flex items-center gap-2 rounded-md bg-muted p-2 text-sm">
      <span className="min-w-0 flex-1 break-words">{r.name}</span>
      <button type="button" disabled={pending} className="shrink-0 underline" onClick={() => preview(r.id)}>{r.kind === 'job' ? 'Job brief' : 'View brief'}</button>
      {r.kind==='job' && <button type="button" disabled={pending} className="underline" onClick={()=>{decide(r.name);setReview(undefined)}}>Draft decision</button>}
      <button type="button" disabled={pending} aria-label={'Unlink ' + r.name} onClick={() => {setReview(undefined); void toggle(r.id);}}><X className="size-4"/></button>
    </span>)}
    {open && <div className="w-full space-y-2 text-sm">
      <p>Link a proposal or change order to include its job. Open a brief to review notes and decisions.</p>
      <input className="w-full rounded-md border bg-background p-2" placeholder="Search jobs, proposals, change orders and contacts" value={query} onChange={e => setQuery(e.target.value)}/>
      <div className="max-h-44 overflow-y-auto">{records.filter(r => r.name.toLowerCase().includes(query.toLowerCase())).map(r =>
        <label key={r.id} className="flex gap-2 p-2 [overflow-wrap:anywhere] hover:bg-muted">
          <input type="checkbox" checked={ids.includes(r.id)} disabled={pending || !!error || (ids.length >= 20 && !ids.includes(r.id))} onChange={() => void toggle(r.id)}/>
          {r.name}<small className="ml-auto">{r.kind}</small>
        </label>)}</div>
    </div>}
    {decision && <form className="grid gap-2" onSubmit={event=>{
      event.preventDefault();
      const lines=Array.from(new FormData(event.currentTarget),([key,value])=>key+': '+String(value).trim());
      setReview(['Private decision draft · '+decision,...lines].join('\n'));decide(undefined);
    }}>
      <h4>Private decision draft · {decision}</h4>
      {['Decision','Decided by','Date','Source','Evidence'].map(label=><label key={label}>{label}
        <input required pattern=".*\S.*" className="block w-full rounded-md border p-2" type={label==='Date'?'date':'text'} name={label}/></label>)}
      <button className="btn">Review draft</button>
      <button type="button" className="btn" onClick={()=>decide(undefined)}>Cancel</button>
    </form>}
    {review !== undefined && <div className="w-full space-y-2">
      <label>Review and edit before inserting
        <textarea aria-label="Job brief" className="h-44 w-full rounded-md border bg-background p-2" value={review} onChange={e => setReview(e.target.value)}/>
      </label>
      <button type="button" className="btn" onClick={() => setReview(undefined)}>Cancel</button>
      <button type="button" className="btn primary" disabled={!review.trim()} onClick={() => {insert(review); setReview(undefined);}}>Insert into draft</button>
    </div>}
  </>;
}
