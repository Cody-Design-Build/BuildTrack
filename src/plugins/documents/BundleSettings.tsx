// Settings → Document templates, loaded when the page opens (./TemplateSettings.tsx): which
// templates documents are drawn with, the kit to design your own (src/documents/kit/), uploading
// an edited kit as a new version, previewing any version on a real document, and (owners and
// admins) activating one, rolling back or going back to Standard. The kit, the upload's unzipping
// and the preview load on demand.
import { lazy, Suspense, useRef, useState } from 'react';
import { Download, Eye, RotateCcw, Upload } from 'lucide-react';
import { SettingsCard } from '../../pages/SettingsCard';
import { Field } from '../../components/Page';
import { useStore } from '../../store';
import { useIsAdmin } from '../../lib/useIsAdmin';
import { putFile } from '../../files';
import { meOf } from '../../model';
import { activateBundle, activeBundleState, addBundleVersion, bundleOf, problemText, resetBundle, rollBackTarget, whyNotActivate, type BundleProblem, type BundleVersion } from '../../core/documents/bundle';
import { dataSources } from '../../core/documents/data';
import { documentKinds, installedPlugins, usePlugins } from '../registry';

const TemplateLibrary = lazy(() => import('./TemplateLibrary'));
const BundlePreview = lazy(() => import('./BundlePreview'));

const KIT_PARTS: [string, string][] = [
  ['GUIDE.md', 'how the templates work, every field a document gives them, and a worked example for each kind'],
  ['theme/', 'the stylesheet, its fonts, and any images (a logo) it uses'],
  ['documents/', 'the templates'],
  ['pages/', 'written pages in Markdown (a cover letter, terms, a Home Improvement Contract) and the frame every page is drawn in'],
  ['data-pages/ and blocks/', "how each kind of data (a contract summary, a payment schedule…) is laid out on a page of its own and inside a written page"],
  ['layouts/', 'packages Download PDF offers, a document with pages around it as one PDF (Proposal + contract)'],
  ['samples/', 'sample documents of every kind, awkward ones included'],
  ['preview.html', 'open it from disk to see every sample drawn with your changes'],
];

type Status = { state: 'idle' } | { state: 'busy'; what: string } | { state: 'done'; what: string } | { state: 'failed'; error: string };
type Uploaded = { state: 'idle' } | { state: 'checking' } | { state: 'refused'; name: string; problems: BundleProblem[] } | { state: 'kept'; number: number; problems: BundleProblem[] } | { state: 'same'; name: string; number: number } | { state: 'failed'; error: string };

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function Problems({ problems }: { problems: BundleProblem[] }) {
  return (
    <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
      {problems.map((p, i) => <li key={i}>{p.stops ? '' : 'Note: '}{problemText(p)}</li>)}
    </ul>
  );
}

export default function BundleSettings() {
  const { db, update } = useStore();
  const admin = useIsAdmin();
  const plugins = usePlugins();
  const kinds = documentKinds(plugins);
  const [kit, setKit] = useState<Status>({ state: 'idle' });
  const [uploaded, setUploaded] = useState<Uploaded>({ state: 'idle' });
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<string>();
  const [why, setWhy] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const active = activeBundleState(db);
  const versions = [...(db.documentBundles ?? [])].sort((a, b) => b.number - a.number);
  const back = rollBackTarget(db);
  const who = (id: string) => db.team.find((t) => t.id === id)?.name ?? 'Former member';

  const download = async () => {
    setKit({ state: 'busy', what: 'Building the kit…' });
    try {
      const { downloadKit } = await import('../../documents/kit/browser');
      const { name, bytes } = await downloadKit(db.companyName, kinds, documentKinds(installedPlugins()), dataSources(plugins));
      setKit({ state: 'done', what: `Saved ${name} (${Math.round(bytes / 1024)} KB).` });
    } catch (e) {
      setKit({ state: 'failed', error: e instanceof Error ? e.message : String(e) });
    }
  };

  const upload = async (file: File) => {
    setUploaded({ state: 'checking' });
    try {
      const { readKitZip, bundleFilesOf } = await import('../../documents/kit/upload');
      const read = readKitZip(new Uint8Array(await file.arrayBuffer()), { offered: dataSources(plugins), known: dataSources(installedPlugins()) });
      if (read.problems.some((p) => p.stops)) return setUploaded({ state: 'refused', name: file.name, problems: read.problems.filter((p) => p.stops) });
      const created = new Date().toISOString();
      const { files, uploads } = bundleFilesOf(read.files, new Set((db.bundleFiles ?? []).map((f) => f.id)), created);
      const meta = { note: note.trim() || file.name, createdBy: meOf(db)?.id ?? '', created, problems: read.problems };
      const made = addBundleVersion(db, files, meta);
      if (made.existing) return setUploaded({ state: 'same', name: file.name, number: made.version.number });
      for (const u of uploads) await putFile(u.fileId, new Blob([u.bytes as BlobPart], { type: u.type }));
      const number = made.version.number;
      update((d) => addBundleVersion(d, files, meta).db);
      setNote('');
      setUploaded({ state: 'kept', number, problems: read.problems });
    } catch (e) {
      setUploaded({ state: 'failed', error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (input.current) input.current.value = '';
    }
  };

  /** Makes a version active, or says why it can't be. The database refuses it from anyone but an owner or admin. */
  const activate = (id: string) => {
    const not = whyNotActivate(db, id);
    setWhy(not);
    if (!not) update((d) => (whyNotActivate(d, id) ? d : activateBundle(d, id)));
  };

  return (
    <>
      <Suspense fallback={<p role="status">Loading templates…</p>}>
        <div onFocusCapture={() => setPreview(undefined)}><TemplateLibrary /></div>
      </Suspense>
      <details className="space-y-4" onToggle={e => { if (!e.currentTarget.open) setPreview(undefined); }}>
        <summary className="cursor-pointer py-3 text-sm font-medium">Advanced · Template kits and version history</summary>
      <SettingsCard
        title="In use"
        note={active.bundle.version
          ? `Your documents use your own templates, version ${active.bundle.version.number}: on screen, in print and in every PDF.`
          : "Your documents use Standard, BuildTrack's own design. Download it as a kit to design your own, by hand or with an AI agent: HTML templates and a stylesheet, with a preview page that shows every kind of document on sample data. Then upload it here, preview it on your real documents and activate it."}
      >
        {active.problems.length > 0 && (
          <div role="alert" className="mb-4 rounded-md border border-[var(--warning)] p-3 text-sm">
            {`Version ${active.version?.number ?? ''} is active but can't be used, so documents use Standard until it's fixed or another version is activated:`}
            <Problems problems={active.problems} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {admin && db.documentBundle && (
            <button type="button" className="btn" onClick={() => { setWhy(''); update((d) => resetBundle(d)); }}>Reset to Standard</button>
          )}
          {admin && back && (
            <button type="button" className="btn" onClick={() => activate(back.id)}><RotateCcw size={14} /> Roll back to version {back.number}</button>
          )}
          {!admin && <p className="form-note text-muted-foreground">Owners and admins choose which version documents use.</p>}
        </div>
        {why && <p role="alert" className="mt-2 text-sm text-destructive">{why}</p>}
      </SettingsCard>

      <SettingsCard title="Design your own" note="Download the kit, change it, and upload the zip. The kit has:">
        <ul className="mb-4 space-y-1 text-sm">
          {KIT_PARTS.map(([path, what]) => (
            <li key={path}><code className="font-mono text-xs">{path}</code> <span className="text-muted-foreground">{what}</span></li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn" onClick={download} disabled={kit.state === 'busy'}>
            <Download size={14} /> {kit.state === 'busy' ? kit.what : 'Download kit'}
          </button>
          <span className="text-sm text-muted-foreground" role="status">
            {kit.state === 'done' && kit.what}
            {kit.state === 'failed' && `Couldn't build the kit: ${kit.error}`}
          </span>
        </div>
        <div className="mt-5 space-y-3 border-t pt-4">
          <Field label="What changed (optional)">
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Our logo and colours" />
          </Field>
          <input ref={input} type="file" accept=".zip,application/zip" className="hidden" aria-label="Kit to upload" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
          <button type="button" className="btn primary" disabled={uploaded.state === 'checking'} onClick={() => input.current?.click()}>
            <Upload size={14} /> {uploaded.state === 'checking' ? 'Checking…' : 'Upload kit'}
          </button>
          <div role="status" className="text-sm">
            {uploaded.state === 'refused' && (
              <div role="alert" className="rounded-md border border-destructive p-3">
                {`${uploaded.name} wasn't uploaded, and nothing was kept: fix ${uploaded.problems.length === 1 ? 'this' : `these ${uploaded.problems.length} problems`} and upload it again.`}
                <Problems problems={uploaded.problems} />
              </div>
            )}
            {uploaded.state === 'kept' && (
              <div>
                {`Uploaded as version ${uploaded.number}. Preview it below${admin ? ', then activate it' : ''}.`}
                {uploaded.problems.length > 0 && <Problems problems={uploaded.problems} />}
              </div>
            )}
            {uploaded.state === 'same' && <p>{`${uploaded.name} is exactly version ${uploaded.number}, so nothing new was kept.`}</p>}
            {uploaded.state === 'failed' && <p role="alert" className="text-destructive">{`Couldn't upload: ${uploaded.error}`}</p>}
          </div>
        </div>
      </SettingsCard>

      <SettingsCard title="Versions" note={versions.length ? undefined : 'No versions yet. Upload a kit to make the first.'}>
        {versions.length > 0 && (
          <ul className="divide-y">
            {versions.map((v) => (
              <VersionRow key={v.id} version={v} active={v.id === db.documentBundle} admin={admin} by={who(v.createdBy)} open={preview === v.id}
                onPreview={() => setPreview(preview === v.id ? undefined : v.id)} onActivate={() => activate(v.id)} />
            ))}
          </ul>
        )}
      </SettingsCard>
      </details>
    </>
  );
}

function VersionRow({ version, active, admin, by, open, onPreview, onActivate }: { version: BundleVersion; active: boolean; admin: boolean; by: string; open: boolean; onPreview: () => void; onActivate: () => void }) {
  const { db } = useStore();
  const { problems } = bundleOf(db, version);
  return (
    <li className="py-3" aria-label={`Version ${version.number}`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-medium">
            Version {version.number}
            {active && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs">Active</span>}
            {problems.length > 0 && <span className="ml-2 text-xs text-destructive">Can't be used</span>}
          </div>
          <div className="text-sm text-muted-foreground">{version.note} · {by}, {when(version.created)}</div>
        </div>
        <button type="button" className="btn" aria-expanded={open} onClick={onPreview}><Eye size={14} /> {open ? 'Hide preview' : 'Preview'}</button>
        {admin && !active && <button type="button" className="btn primary" disabled={problems.length > 0} onClick={onActivate}>Activate</button>}
      </div>
      {problems.length > 0 && <Problems problems={problems} />}
      {version.problems.length > 0 && !problems.length && <Problems problems={version.problems} />}
      {open && (
        <div className="mt-3">
          <Suspense fallback={<p className="text-sm text-muted-foreground">Loading the preview…</p>}>
            <BundlePreview version={version} />
          </Suspense>
        </div>
      )}
    </li>
  );
}
