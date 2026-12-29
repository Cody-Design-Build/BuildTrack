// Preview in Settings → Document templates: any document, page or data page of any real job drawn
// with one version of the company's document templates, in the same sealed frame document pages
// use. A page or data page is drawn with the job's merge fields and the data sources of the
// features that are on, with one of the job's documents when one is chosen (a payment schedule
// needs its proposal). Loaded only when someone opens a preview, so micromark (src/documents/
// pages.ts) loads only here.
import { useMemo, useState } from 'react';
import { useStore } from '../../store';
import { Field } from '../../components/Page';
import { DocumentFrame, type FramedPage } from '../../components/DocumentFrame';
import { useScreenBundle } from '../../components/useDocumentBundle';
import { bundleOf, problemText, type BundleVersion } from '../../core/documents/bundle';
import { documentRefs, type DocumentRef } from '../../core/documents/kinds';
import { dataAt, dataSources } from '../../core/documents/data';
import { mergeFields } from '../../core/documents/merge';
import { pageFiles, pageHtml, pageTitle, renderDataPage, renderPage, type DrawnPage } from '../../documents/pages';
import { documentKinds, usePlugins } from '../registry';

const key = (r: DocumentRef) => `${r.kind}:${r.id}`;

/** The document a page is drawn with unless another is chosen: the job's approved proposal, else its newest proposal, else none. */
function defaultWith(refs: DocumentRef[]): string {
  const proposals = refs.filter((r) => r.kind === 'proposal');
  const pick = proposals.find((r) => r.status === 'Approved') ?? proposals[proposals.length - 1];
  return pick ? key(pick) : '';
}

export default function BundlePreview({ version }: { version: BundleVersion }) {
  const { db } = useStore();
  const plugins = usePlugins();
  const kinds = documentKinds(plugins);
  const sources = useMemo(() => dataSources(plugins), [plugins]);
  const refs = useMemo(() => documentRefs(db, kinds), [db, kinds]);
  const first = refs.find((r) => r.kind === 'invoice') ?? refs[0];
  const [jobId, setJobId] = useState(first?.jobId ?? db.jobs[0]?.id ?? '');
  const forJob = refs.filter((r) => r.jobId === jobId);
  const [pick, setPick] = useState(first ? `doc:${key(first)}` : '');
  const [withDoc, setWithDoc] = useState<string>();
  const look = useScreenBundle(bundleOf(db, version));
  const files = useMemo(() => pageFiles(look.bundle), [look.bundle]);

  const page = pick.startsWith('page:') ? pick.slice(5) : undefined;
  const source = pick.startsWith('data:') ? sources.find((s) => `data:${s.id}` === pick) : undefined;
  const drawingPage = page !== undefined || source !== undefined;
  const ref = drawingPage ? undefined : forJob.find((r) => `doc:${key(r)}` === pick) ?? forJob[0];
  const kind = ref && kinds.find((k) => k.id === ref.kind);
  const record = ref && kind && ((db as unknown as Record<string, { id: string }[]>)[kind.collection] ?? []).find((r) => r.id === ref.id);
  const model = useMemo(() => (kind && record ? kind.build(db, record as never) : undefined), [db, kind, record]);

  const withKey = withDoc ?? defaultWith(forJob);
  const withRef = forJob.find((r) => key(r) === withKey);
  const drawn = useMemo<(DrawnPage & { title: string }) | undefined>(() => {
    if (!drawingPage || !look.bundle) return undefined;
    const at = dataAt(db, kinds, jobId, withRef);
    const fields = mergeFields(db, at);
    const data = Object.fromEntries(sources.map((s) => [s.id, s.build(db, at)]));
    if (source) return { ...renderDataPage(source, fields, data, look.bundle), title: source.label };
    const markdown = files.written[page!];
    return markdown === undefined ? undefined : { ...renderPage(markdown, fields, data, look.bundle), title: pageTitle(page!) };
  }, [db, kinds, jobId, withRef, sources, source, page, files, look.bundle, drawingPage]);
  const framed = useMemo<FramedPage | undefined>(() => {
    const bundle = look.bundle;
    return drawn && bundle ? { body: drawn.body, html: (fonts: string) => pageHtml(drawn.body, drawn.title, bundle, fonts) } : undefined;
  }, [drawn, look.bundle]);

  if (!db.jobs.length) return <p className="text-sm text-muted-foreground">There are no jobs to preview on yet.</p>;
  const what = drawingPage ? drawn?.title ?? '' : model?.name ?? '';
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Job">
          <select value={jobId} onChange={(e) => { setJobId(e.target.value); setWithDoc(undefined); if (!drawingPage) setPick(''); }}>
            {db.jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        </Field>
        <Field label="Show">
          <select value={ref ? `doc:${key(ref)}` : pick} onChange={(e) => setPick(e.target.value)}>
            {forJob.length > 0 && (
              <optgroup label="Documents">
                {forJob.map((r) => <option key={key(r)} value={`doc:${key(r)}`}>{r.name}{r.title ? ` · ${r.title}` : ''}</option>)}
              </optgroup>
            )}
            <optgroup label="Pages">
              {Object.keys(files.written).sort().map((name) => <option key={name} value={`page:${name}`}>{pageTitle(name)}</option>)}
            </optgroup>
            <optgroup label="Data pages">
              {sources.filter((s) => files.data[s.id] !== undefined).map((s) => <option key={s.id} value={`data:${s.id}`}>{s.label}</option>)}
            </optgroup>
          </select>
        </Field>
        {drawingPage && (
          <Field label="With document">
            <select value={withRef ? key(withRef) : ''} onChange={(e) => setWithDoc(e.target.value)}>
              <option value="">None</option>
              {forJob.map((r) => <option key={key(r)} value={key(r)}>{r.name}{r.title ? ` · ${r.title}` : ''}</option>)}
            </select>
          </Field>
        )}
      </div>
      {look.problems.length > 0 && (
        <p role="alert" className="rounded-md border border-[var(--warning)] p-3 text-sm">{`Version ${version.number} can't be drawn, so this is Standard: ${problemText(look.problems[0])}`}</p>
      )}
      {drawn && drawn.warnings.length > 0 && (
        <ul aria-label="Warnings" className="list-disc space-y-1 rounded-md border border-[var(--warning)] p-3 pl-7 text-sm">
          {drawn.warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      {!look.bundle && <p className="text-sm text-muted-foreground" role="status">Loading the version's images and fonts…</p>}
      {!drawingPage && !model && <p className="text-sm text-muted-foreground">This job has no documents yet: choose a page or a data page.</p>}
      {look.bundle && (framed || model) && (
        <div className="isolate rounded-md bg-muted/40 px-2">
          <DocumentFrame model={framed ? undefined : model} page={framed} title={`${what}, drawn with version ${version.number}`} bundle={look.bundle} />
        </div>
      )}
    </div>
  );
}
