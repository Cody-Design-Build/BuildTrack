// Preview in Settings → Document templates: any document of any real job drawn with one version of
// the company's document templates, in the same sealed frame document pages use. Loaded only when
// someone opens a preview.
import { useMemo, useState } from 'react';
import { useStore } from '../../store';
import { Field } from '../../components/Page';
import { DocumentFrame } from '../../components/DocumentFrame';
import { useScreenBundle } from '../../components/useDocumentBundle';
import { bundleOf, problemText, type BundleVersion } from '../../core/documents/bundle';
import { documentRefs } from '../../core/documents/kinds';
import { documentKinds, usePlugins } from '../registry';

export default function BundlePreview({ version }: { version: BundleVersion }) {
  const { db } = useStore();
  const kinds = documentKinds(usePlugins());
  const refs = useMemo(() => documentRefs(db, kinds), [db, kinds]);
  const jobs = useMemo(() => db.jobs.filter((j) => refs.some((r) => r.jobId === j.id)), [db.jobs, refs]);
  const first = refs.find((r) => r.kind === 'invoice') ?? refs[0];
  const [jobId, setJobId] = useState(first?.jobId ?? '');
  const forJob = refs.filter((r) => r.jobId === jobId);
  const [pick, setPick] = useState(first ? `${first.kind}:${first.id}` : '');
  const ref = forJob.find((r) => `${r.kind}:${r.id}` === pick) ?? forJob[0];
  const kind = ref && kinds.find((k) => k.id === ref.kind);
  const record = ref && kind && ((db as unknown as Record<string, { id: string }[]>)[kind.collection] ?? []).find((r) => r.id === ref.id);
  const model = useMemo(() => (kind && record ? kind.build(db, record as never) : undefined), [db, kind, record]);
  const look = useScreenBundle(bundleOf(db, version));
  if (!refs.length) return <p className="text-sm text-muted-foreground">There are no documents to preview yet.</p>;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Job">
          <select value={jobId} onChange={(e) => { setJobId(e.target.value); setPick(''); }}>
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        </Field>
        <Field label="Document">
          <select value={ref ? `${ref.kind}:${ref.id}` : ''} onChange={(e) => setPick(e.target.value)}>
            {forJob.map((r) => <option key={`${r.kind}:${r.id}`} value={`${r.kind}:${r.id}`}>{r.name}{r.title ? ` · ${r.title}` : ''}</option>)}
          </select>
        </Field>
      </div>
      {look.problems.length > 0 && (
        <p role="alert" className="rounded-md border border-[var(--warning)] p-3 text-sm">{`Version ${version.number} can't be drawn, so this is Standard: ${problemText(look.problems[0])}`}</p>
      )}
      {!look.bundle && <p className="text-sm text-muted-foreground" role="status">Loading the version's images and fonts…</p>}
      {model && look.bundle && (
        <div className="isolate rounded-md bg-muted/40 px-2">
          <DocumentFrame model={model} title={`${model.name}, drawn with version ${version.number}`} bundle={look.bundle} />
        </div>
      )}
    </div>
  );
}
