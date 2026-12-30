import { useEffect, useMemo, useState } from 'react';
import { NativeFiles } from './NativeFiles';
import { nativeStorage, saveDownload } from './native-storage';
import { useFilesAccess } from '../../useFilesAccess';
import { Navigate, Link, useSearchParams } from 'react-router-dom';
import { FileText, Folder, FolderOpen, ChevronRight, ExternalLink, Tags, Cloud } from 'lucide-react';
import { PageHeader, Modal } from '../../components/Layout';
import { getFile, putFile, MAX_FILE_BYTES, MISSING_FILE } from '../../files';
import { TeamDropbox } from '../../components/TeamDropbox';
import { hostedAgent, hostedRequest, WorkspaceError } from '../../nativeWorkspace';
import { uid } from '../../model';

import { cloud, currentCompany } from '../../cloud';
import { useStoreOf } from '../../store';
import { documentRefs } from '../../core/documents/kinds';
import { documentKinds, fileUses, usePlugins } from '../registry';
import { annotate, library, targets, type LibraryItem, type Target } from './file-library';
import { renameCompanyFile, searchCompanyFiles, editCompanyFile, type CompanyFile } from './company-files';
import type { DocumentsDb } from './types';

type Entry = { id: string; name: string; folder: boolean; path: string; modified?: string; size?: number };
type Page = { entries: Entry[]; cursor: string | null };
const field = 'w-full min-w-0 rounded-md border bg-background px-3 py-2 text-sm';
const link = 'inline-flex items-center gap-1 text-sm text-primary hover:underline';
async function browse(args: Record<string, string>): Promise<Page> {
  const session = (await cloud?.auth.getSession())?.data.session;
  if (!session) throw Error();
  const response = await fetch('/api/connections', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'browse', company: currentCompany(), id: 'dropbox', args }),
  });
  if (!response.ok) throw Error();
  return response.json();
}
async function download(id: string, name: string) {
  const company = currentCompany();
  const blob = await getFile(id).catch(() => undefined);
  if (company !== currentCompany()) return;
  if (!blob) return window.alert(MISSING_FILE);
  saveDownload(blob, name);
}
async function teamRead(_path: string, body: object) {
  const company = currentCompany();
  const session = (await cloud?.auth.getSession())?.data.session;
  if (!session?.user.email || !company) throw Error();
  const id = session.user.id;
  const request = () => hostedRequest('api/dropbox', id, body);
  const response = await request().catch(async (e) => {
    if (!(e instanceof WorkspaceError) || e.status !== 401 || currentCompany() !== company) throw e;
    await hostedRequest('auth/handoff', id, undefined, '', session.access_token);
    return request();
  });
  if (response.headers.get('X-Employee')?.toLowerCase() !== session.user.email.toLowerCase()) throw Error();
  const result = 'file' in body ? await response.blob() : await response.json();
  if (company !== currentCompany() || (await cloud?.auth.getSession())?.data.session?.user.id !== id)
    throw Error();
  return result;
}
async function openDropbox(id: string) {
  const tab = window.open('', '_blank');
  if (!tab) return;
  tab.opener = null;
  try {
    const [entry] = (await browse({ id })).entries;
    if (entry.id !== id || entry.folder) throw Error();
    const parts = entry.path.split('/');
    parts.pop();
    tab.location.href =
      'https://www.dropbox.com/home' +
      parts.map(encodeURIComponent).join('/') +
      '?preview=' +
      encodeURIComponent(entry.name);
  } catch {
    tab.close();
    window.alert('File unavailable. Check your Dropbox connection and access.');
  }
}
function Dropbox({ rows, edit }: { rows: LibraryItem[]; edit: (row: LibraryItem) => void }) {
  const [path, go] = useState(''),
    [cursor, next] = useState(''),
    [query, search] = useState('');
  const [page, setPage] = useState<Page>(),
    [error, fail] = useState(false),
    [busy, setBusy] = useState(false);
  const [retry, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    fail(false);
    setBusy(true);
    if (!cursor) setPage(undefined);
    browse(cursor ? { cursor } : { path })
      .then((result) => {
        if (live)
          setPage((old) => ({
            entries: cursor ? [...(old?.entries ?? []), ...result.entries] : result.entries,
            cursor: result.cursor,
          }));
      })
      .catch(() => {
        if (live) fail(true);
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [path, cursor, retry]);
  function navigate(p: string) {
    next('');
    go(p);
    setPage(undefined);
    search('');
    refresh((n) => n + 1);
  }
  const entries = page?.entries.filter((e) => e.name.toLowerCase().includes(query.toLowerCase()));
  return (
    <div data-agent-ui className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Browsing your Dropbox. Only references you add to the library are shared with the team.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {path.split('/').map((part, i, a) => (
          <button key={i} className={link} onClick={() => navigate(a.slice(0, i + 1).join('/'))}>
            {i ? <ChevronRight size={15} /> : <Cloud size={16} />}
            {part || 'Dropbox'}
          </button>
        ))}
      </div>
      <input
        className={field}
        type="search"
        placeholder="Filter loaded files and folders"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {error && (
        <p role="alert">
          Could not load this folder.{' '}
          <Link className={link} to="/settings?section=connections">
            Check Connections
          </Link>{' '}
          or{' '}
          <button className={link} onClick={() => refresh((n) => n + 1)}>
            try again
          </button>
          .
        </p>
      )}
      {entries?.map((e) => (
        <div key={e.id} className="flex flex-wrap items-center gap-3 border-b py-2">
          <button
            className="flex min-w-0 flex-1 items-center gap-3 text-left text-sm hover:underline"
            onClick={() => (e.folder ? navigate(e.path) : void openDropbox(e.id))}
          >
            {e.folder ? (
              <Folder className="shrink-0 text-primary" size={19} />
            ) : (
              <FileText className="shrink-0" size={19} />
            )}
            <span className="break-all">{e.name}</span>
          </button>
          {!e.folder && (
            <>
              <span className="text-xs text-muted-foreground">{e.modified?.slice(0, 10)}</span>
              <button
                className="btn btn-sm"
                onClick={() =>
                  edit(
                    rows.find((r) => r.id === 'dropbox:' + e.id) ?? {
                      id: 'dropbox:' + e.id,
                      source: 'dropbox',
                      name: e.name,
                      tags: [],
                      links: [],
                      folders: [],
                      records: [],
                    },
                  )
                }
              >
                {rows.some((r) => r.id === 'dropbox:' + e.id) ? 'Edit details' : 'Add to library'}
              </button>
            </>
          )}
        </div>
      ))}
      {busy ? (
        <p role="status">Loading folder…</p>
      ) : (
        !error && (
          <>
            {!entries?.length && <p>No files or folders to show.</p>}
            {page?.cursor && (
              <button className="btn" onClick={() => next(page.cursor!)}>
                Load more
              </button>
            )}
          </>
        )
      )}
    </div>
  );
}
async function companyCommand(command: Record<string, unknown>) {
  if (!cloud) throw Error('Sign in to a workspace.');
  const company = currentCompany();
  const { data, error } = await cloud.rpc('company_files', { company, command });
  if (error || currentCompany() !== company)
    throw Error('Could not access this version. Refresh and check your workspace access.');
  return data;
}
function IndexedFiles({
  pilot,
  choices,
  job,
  setJob,
}: {
  pilot: boolean;
  choices: Target[];
  job: string;
  setJob: (id: string) => void;
}) {
  const [query, search] = useState(''),
    [after, advance] = useState(''),
    [refresh, reload] = useState(0);
  const [response, show] = useState<Awaited<ReturnType<typeof searchCompanyFiles>>>();
  const [failed, fail] = useState(false),
    [editing, edit] = useState<CompanyFile>();
  useEffect(() => {
    let live = true;
    let timer: number;
    show(undefined);
    fail(false);
    async function load() {
      try {
        if (document.hidden) return;
        const result = await searchCompanyFiles(companyCommand, { query, job, after });
        if (live) {
          show(result);
          fail(false);
          if (!result.ready) edit(undefined);
        }
      } catch {
        if (live) {
          fail(true);
          show(undefined);
          edit(undefined);
        }
      } finally {
        if (live) timer = window.setTimeout(load, 60000);
      }
    }
    timer = window.setTimeout(load, 200);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query, job, after, refresh]);
  const labels = useMemo(() => new Map(choices.map((c) => [c.key, c])), [choices]);
  return (
    <section className="space-y-4" data-agent-ui>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          maxLength={256}
          className={field + ' sm:flex-1'}
          placeholder="Search Dropbox paths and tags"
          value={query}
          onChange={(e) => {
            advance('');
            search(e.target.value);
          }}
        />
        <select
          className={field + ' sm:max-w-64'}
          aria-label="Job"
          value={job}
          onChange={(e) => {
            advance('');
            setJob(e.target.value);
          }}
        >
          <option value="">All jobs</option>
          {choices
            .filter((c) => c.key.startsWith('jobs:'))
            .map((c) => (
              <option key={c.key} value={c.jobId}>
                {c.label}
              </option>
            ))}
        </select>
        <button
          className="btn"
          onClick={() => {
            advance('');
            reload((n) => n + 1);
          }}
        >
          Refresh
        </button>
      </div>
      {failed ? (
        <p role="alert">Company search unavailable. Check your workspace access and index setup.</p>
      ) : !response ? (
        <p role="status">Searching company files…</p>
      ) : !response.ready ? (
        <p role="status">The index is offline or updating. Refresh after the next sync.</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Last synced {new Date(response.checked).toLocaleString()} · Opening a file requires Dropbox
            access.
          </p>
          {!response.files.length && <p>No files found.</p>}
          <div className="divide-y rounded-xl border bg-card">
            {response.files.map((f) => {
              const parts = f.path.split('/'),
                name = parts.pop()!;
              const href =
                'https://www.dropbox.com/home' +
                parts.map(encodeURIComponent).join('/') +
                '?preview=' +
                encodeURIComponent(name);
              const keys = new Set([...f.links, ...(f.job ? ['jobs:' + f.job] : [])]);
              return (
                <div key={f.id} className="flex gap-3 p-4 items-start">
                  <FileText className="shrink-0 mt-1 text-primary" size={19} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm font-medium hover:underline break-all"
                    >
                      {name} <ExternalLink className="inline" size={12} />
                    </a>
                    <p className="text-xs text-muted-foreground break-all">
                      {parts.join('/')} · {f.modified.slice(0, 10)}
                    </p>
                    {f.rename && (
                      <p className="text-sm break-all">
                        Rename {f.rename.status} · {f.rename.name}
                      </p>
                    )}
                    {response.canRename && f.rename?.status !== 'queued' && (
                      <button
                        className={link}
                        onClick={async () => {
                          const next = window
                            .prompt('New Dropbox filename, including the extension', name)
                            ?.trim();
                          if (
                            !next ||
                            next === name ||
                            !window.confirm(
                              'Rename ' +
                                f.path +
                                ' to ' +
                                next +
                                ' for everyone on the next publishing run?',
                            )
                          )
                            return;
                          try {
                            await renameCompanyFile(companyCommand, {
                              id: f.id,
                              version: f.version,
                              name: next,
                            });
                            reload((n) => n + 1);
                          } catch {
                            window.alert(
                              'Could not queue rename. Refresh and check the filename, extension and permissions.',
                            );
                          }
                        }}
                      >
                        Rename in Dropbox
                      </button>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {[...keys].map((k) => {
                        const record = labels.get(k);
                        return (
                          record && (
                            <Link className={link} key={k} to={record.href}>
                              {record.label}
                            </Link>
                          )
                        );
                      })}
                      {[...new Set([...f.autoTags, ...f.tags])].map((t) => (
                        <span key={t} className="rounded bg-muted px-2 py-1 text-xs">
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>
                  {!pilot && <button className="btn btn-sm" aria-label={'Organize ' + name} onClick={() => edit(f)}>
                    <Tags size={16} />
                    <span className="hidden sm:inline">Organize</span>
                  </button>}
                </div>
              );
            })}
          </div>
          <div className="flex gap-2">
            {after && (
              <button className="btn" onClick={() => advance('')}>
                First page
              </button>
            )}
            {response.next && (
              <button className="btn" onClick={() => advance(response.next!)}>
                Next page
              </button>
            )}
          </div>
        </>
      )}
      {editing && (
        <Editor
          choices={choices}
          close={() => edit(undefined)}
          item={{
            id: editing.id,
            source: 'buildtrack',
            name: editing.path,
            tags: editing.tags,
            links: editing.links,
            records: [],
            folders: [],
          }}
          indexed={editing}
          saved={() => reload((n) => n + 1)}
        />
      )}
    </section>
  );
}
function Editor({
  item,
  choices,
  close,
  indexed,
  saved,
}: {
  item: LibraryItem;
  choices: Target[];
  close: () => void;
  indexed?: CompanyFile;
  saved?: () => void;
}) {
  const { db, update } = useStoreOf<DocumentsDb>();
  const [tags, setTags] = useState(item.tags.join(', ')),
    [links, setLinks] = useState(item.links),
    [q, search] = useState(''),
    [name, rename] = useState(item.name),
    [error, fail] = useState('');
  const [saving, setSaving] = useState(false);
  async function save() {
    try {
      if (indexed) {
        setSaving(true);
        await editCompanyFile(companyCommand, {
          id: indexed.id,
          version: indexed.version,
          tags: tags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          links,
        });
        saved?.();
        close();
        return;
      }
      const change = (d: DocumentsDb) => annotate(d, { ...item, name }, tags.split(','), links, choices);
      change(db);
      update(change, 'Organize file');
      close();
    } catch (e) {
      setSaving(false);
      fail((e as Error).message);
    }
  }
  return (
    <Modal title="File details" onClose={close}>
      <div data-agent-ui className="space-y-4 text-sm">
        {indexed && <p>Editing shared details only. Folder rules stay in effect.</p>}
        {item.source === 'dropbox' ? (
          <label className="block">
            Team label
            <input className={field} value={name} onChange={(e) => rename(e.target.value)} />
            Saving shares this label, file ID, tags and links with the company. Your Dropbox permissions stay
            unchanged.
          </label>
        ) : (
          <p className="break-all font-medium">{item.name}</p>
        )}
        <label className="block">
          Tags
          <input
            className={field}
            value={tags}
            placeholder="Plans, permits, approved"
            onChange={(e) => setTags(e.target.value)}
          />
        </label>
        <label className="block">
          Link to records
          <input
            className={field}
            value={q}
            placeholder="Search jobs, documents or companies"
            onChange={(e) => search(e.target.value)}
          />
        </label>
        {q.trim() &&
          choices
            .filter((c) => !links.includes(c.key) && c.label.toLowerCase().includes(q.trim().toLowerCase()))
            .slice(0, 8)
            .map((c) => (
              <button
                className="block text-left text-primary"
                key={c.key}
                onClick={() => {
                  setLinks([...links, c.key]);
                  search('');
                }}
              >
                + {c.label} · {c.key.split(':')[0]}
              </button>
            ))}
        {links.map((k) => (
          <div key={k} className="flex justify-between gap-3">
            {choices.find((c) => c.key === k)?.label || 'Unavailable record'}
            <button className={link} onClick={() => setLinks(links.filter((l) => l !== k))}>
              Unlink
            </button>
          </div>
        ))}
        {error && <p role="alert">{error}</p>}
        {item.alias && !item.file && (
          <button
            className={link}
            onClick={() => {
              if (
                !window.confirm(
                  'Remove this reference, tags and links for everyone? The Dropbox file will stay in place.',
                )
              )
                return;
              update(
                (d) => ({ ...d, libraryFiles: d.libraryFiles?.filter((m) => m.id !== item.id) }),
                'Remove Dropbox reference',
              );
              close();
            }}
          >
            Remove from library
          </button>
        )}
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={saving} onClick={save}>
            Save details
          </button>
        </div>
      </div>
    </Modal>
  );
}
export default function Files() {
  const access = useFilesAccess();
  if (!access) return <p role="status">Checking Files access…</p>;
  if (access === 'off') return <Navigate replace to="/documents" />;
  return <Library pilot={access === 'pilot'} />;
}

function Library({ pilot }: { pilot: boolean }) {
  const { db, update } = useStoreOf<DocumentsDb>(),
    plugins = usePlugins();
  const [params, setParams] = useSearchParams();
  const [q, search] = useState(''),
    [editing, edit] = useState<LibraryItem>(),
    [folder, setFolder] = useState('');
  const choices = useMemo(() => targets(db, documentRefs(db, documentKinds(plugins))), [db, plugins]);
  const rows = useMemo(() => library(db, fileUses(db), choices), [db, choices]);
  const storage = useMemo(() => nativeStorage(pilot), [pilot]);
  const [enabled, enable] = useState<boolean | undefined>(cloud ? undefined : false);
  useEffect(() => {
    let live = true;
    if (cloud)
      void storage.enabled().then(
        (value) => {
          if (live) enable(value);
        },
        () => {
          if (live) enable(false);
        },
      );
    return () => {
      live = false;
    };
  }, [storage]);
  const source = params.get('source');
  const native = enabled && (source === 'native' || (!source && !params.get('job')));
  const job = params.get('job') || '',
    indexed =
      !!cloud && (pilot || import.meta.env.VITE_COMPANY_FILES === '1') && params.get('source') === 'index',
    team = hostedAgent && params.get('source') === 'team',
    personal =
      !pilot && cloud && import.meta.env.VITE_CONNECTIONS === '1' && params.get('source') === 'dropbox';
  const [uploading, setUploading] = useState(false);
  async function upload(file: File) {
    if (!file.size || file.size > MAX_FILE_BYTES) return window.alert('Choose a nonempty file up to 25 MiB.');
    const company = currentCompany();
    setUploading(true);
    try {
      const id = uid('f');
      const upload = {
        fileId: id,
        name: file.name,
        size: file.size,
        type: file.type,
        uploaded: new Date().toISOString(),
      };
      await putFile(id, file);
      if (company !== currentCompany()) return;
      update(
        (d) => ({
          ...d,
          libraryFiles: [
            ...(d.libraryFiles ?? []),
            { id, upload, tags: [], links: job && d.jobs.some((j) => j.id === job) ? ['jobs:' + job] : [] },
          ],
        }),
        'Upload file',
      );
      setParams({source:'library', ...(job ? {job} : {})});
      setFolder('');
      search('');
    } catch {
      window.alert('Could not store file. Check browser storage.');
    } finally {
      setUploading(false);
    }
  }
  if (!source && !job && enabled === undefined) return <p role="status">Checking storage…</p>;
  const shown = rows.filter(
    (r) =>
      (!folder || r.folders.includes(folder)) &&
      (!job || r.records.some((t) => t.jobId === job)) &&
      [r.name, r.source, ...r.folders, ...r.tags, ...r.records.map((t) => t.label)]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  );
  return (
    <div className="page scroll job-page">
      <PageHeader
        title="Files"
        actions={
          <>
            {!native && source !== 'native' && !pilot && (
              <label className="btn btn-primary cursor-pointer">
                {uploading ? 'Uploading…' : indexed || personal || team ? 'Upload to library' : 'Upload file'}
                <input
                  className="sr-only"
                  type="file"
                  disabled={uploading}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void upload(file);
                  }}
                />
              </label>
            )}
            <Link className="btn" to="/documents">
              Documents
            </Link>
          </>
        }
      />
      <nav className="j-tabs" aria-label="File sources">
        {enabled && (
          <button
            className={'j-tab ' + (native ? 'active' : '')}
            onClick={() => setParams({ source: 'native' })}
          >
            {pilot ? 'Pilot files' : 'Company files'}
          </button>
        )}
        <button
          className={'j-tab ' + (!native && !personal && !team && !indexed ? 'active' : '')}
          onClick={() => setParams({ source: 'library' })}
        >
          Library
        </button>
        {cloud && (pilot || import.meta.env.VITE_COMPANY_FILES === '1') && (
          <button
            className={'j-tab ' + (indexed ? 'active' : '')}
            onClick={() => setParams({ source: 'index', ...(job ? { job } : {}) })}
          >
            Company search
          </button>
        )}
        {hostedAgent && (
          <button className={'j-tab ' + (team ? 'active' : '')} onClick={() => setParams({ source: 'team' })}>
            Team Dropbox
          </button>
        )}
        {!pilot && cloud && import.meta.env.VITE_CONNECTIONS === '1' && (
          <button
            className={'j-tab ' + (personal ? 'active' : '')}
            onClick={() => setParams({ source: 'dropbox' })}
          >
            My Dropbox
          </button>
        )}
      </nav>
      <div className="detail space-y-4">
        {native ? (
          <NativeFiles storage={storage} pilot={pilot} />
        ) : source === 'native' ? (
          <p role="status">
            {enabled === undefined
              ? 'Checking storage…'
              : 'Server storage unavailable. Check setup and access.'}
          </p>
        ) : indexed ? (
          <IndexedFiles
            pilot={pilot}
            key={currentCompany()}
            choices={choices}
            job={job}
            setJob={(value) => setParams({ source: 'index', ...(value ? { job: value } : {}) })}
          />
        ) : team ? (
          <div data-agent-ui>
            <TeamDropbox
              download
              busy={uploading}
              load={teamRead}
              add={(file) => saveDownload(file, file.name)}
              copy={pilot ? undefined : (file) => {
                if (
                  window.confirm('Save a separate copy of ' + file.name + ' for everyone in this workspace?')
                )
                  void upload(file);
              }}
            />
          </div>
        ) : personal ? (
          <Dropbox rows={rows} edit={edit} />
        ) : (
          <>
            <div className="grid gap-2 md:grid-cols-[2fr_1fr_1fr]">
              <input
                className={field}
                type="search"
                placeholder="Search files, tags or records"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
              <select
                className={field}
                aria-label="Job"
                value={job}
                onChange={(e) => setParams({source:'library', ...(e.target.value ? {job:e.target.value} : {})})}
              >
                <option value="">All jobs</option>
                {db.jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name}
                  </option>
                ))}
              </select>
              <select
                className={field}
                aria-label="Folder"
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
              >
                <option value="">All folders</option>
                {[...new Set(rows.flatMap((r) => r.folders))].sort().map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </div>
            <p className="text-sm text-muted-foreground">
              {shown.length} {shown.length === 1 ? 'file' : 'files'} · Issued and signed copies, attachments
              and shared references
            </p>
            <div className="divide-y rounded-xl border bg-card">
              {!shown.length && (
                <div className="p-10 text-center">
                  <FolderOpen className="mx-auto mb-2 text-muted-foreground" />
                  No matching files
                </div>
              )}
              {shown.map((row) => (
                <div key={row.id} className="flex items-start gap-3 p-4">
                  <FileText className="mt-1 shrink-0 text-muted-foreground" size={20} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <button
                      className="break-all text-left text-sm font-medium hover:underline"
                      onClick={() =>
                        row.source === 'dropbox'
                          ? void openDropbox(row.id.slice(8))
                          : row.file && void download(row.id, row.name)
                      }
                    >
                      {row.name} <ExternalLink className="inline" size={12} />
                    </button>
                    <div className="text-xs text-muted-foreground">
                      {row.folders.join(' · ') || 'Dropbox'} {row.file?.uploaded.slice(0, 10)}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {row.records.map((t) => (
                        <Link key={t.key} className={link} to={t.href}>
                          {t.label}
                        </Link>
                      ))}
                      {row.tags.map((t) => (
                        <span key={t} className="rounded bg-muted px-2 py-1 text-xs">
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>
                  {!pilot && <button
                    className="btn btn-sm"
                    onClick={() => edit(row)}
                    aria-label={'Organize ' + row.name}
                  >
                    <Tags size={16} />
                    <span className="hidden sm:inline">Organize</span>
                  </button>}
                </div>
              ))}
            </div>
          </>
        )}
        {editing && <Editor item={editing} choices={choices} close={() => edit(undefined)} />}
      </div>
    </div>
  );
}
