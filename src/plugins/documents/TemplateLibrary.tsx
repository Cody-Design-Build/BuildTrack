import { useSettingsDetail } from '../../components/SettingsContext';
import { useMemo, useState } from 'react';
import { ArrowLeft, Eye, FileText, Pencil, RotateCcw } from 'lucide-react';
import { useStore } from '../../store';
import { useIsAdmin } from '../../lib/useIsAdmin';
import { SettingsCard } from '../../pages/SettingsCard';
import { Field } from '../../components/Page';
import { activateBundle, activeBundleState, bundleOf, problemText, whyNotActivate } from '../../core/documents/bundle';
import { dataSources } from '../../core/documents/data';
import { pageFiles, pageTitle } from '../../documents/pages';
import { KIT, templatePath } from '../../documents/kit/layout';
import { documentKinds, installedPlugins, usePlugins } from '../registry';
import BundlePreview from './BundlePreview';
import { editVersion, headingOf, withHeading, introduction, libraryFiles, pathOf, standardText, withIntroduction, type Entry } from './library';

export default function TemplateLibrary() {
  const { db, update } = useStore();
  const admin = useIsAdmin();
  const plugins = usePlugins();
  const [selected, choose] = useState('');
  const versions = db.documentBundles ?? [];
  const source = versions.find(v => v.id === selected);
  const active = useMemo(() => source ? bundleOf(db, source) : activeBundleState(db), [db, source]);
  const versionId = active.problems.length ? 'standard' : active.version?.id ?? 'standard';
  const files = useMemo(() => libraryFiles(db, active.problems.length ? undefined : active.version), [db, active]);
  const [item, select] = useState<Entry>();
  const [edit, setEdit] = useState(false);
  const [value, setValue] = useState('');
  const [base, setBase] = useState<string>();
  const [notice, notify] = useState('');
  const items: Entry[] = [
    ...documentKinds(plugins).map(({ id, label }) => ({ id, label, page: false })),
    ...Object.keys(pageFiles(active.bundle).written).map(id => ({ id, label: pageTitle(id), page: true })),
  ];
  const original = (entry: Entry) => files[pathOf(entry)]?.text ??
    (entry.page ? standardText(entry) : files[templatePath(KIT.layout)].text!);
  const changed = item && edit && value !== original(item);
  const draft = useMemo(() => item && changed ? editVersion(db, files, item, value,
    { offered: dataSources(plugins), known: dataSources(installedPlugins()) }) : undefined,
    [db, files, item, changed, value, plugins]);
  const blocked = draft?.version.problems.find(p => p.stops);
  const empty = !!item && edit && !value.trim();
  const stale = base !== db.documentBundle;
  useSettingsDetail(item ? {
    label: item.label,
    target: { id: item.id, path: pathOf(item), version: versionId, activeVersion: db.documentBundle ?? 'standard', stale,
      mode: edit ? 'edit' : 'preview', unsaved: !!changed,
      inheritedFrom: !files[pathOf(item)] && !item.page ? templatePath(KIT.layout) : undefined },
    text: edit ? value : original(item),
  } : { label: 'Template library', target: { version: versionId, mode: 'library',
    versions: versions.slice(-20).map(v => ({ number: v.number, id: v.id })) } });
  function save(publish: boolean) {
    if (!draft || blocked || stale || (publish && !admin)) return;
    const { version } = draft;
    if (publish && !window.confirm('Apply this change to the whole company? Existing documents will use it when rendered again.')) return;
    update(d => {
      if (d.documentBundle !== base) return d;
      const next = d === db ? draft.db : editVersion(d, files, item!, value,
        { offered: dataSources(plugins), known: dataSources(installedPlugins()) }).db;
      return publish && !whyNotActivate(next, version.id) ? activateBundle(next, version.id) : next;
    });
    choose(publish ? '' : version.id);
    notify(publish ? 'Version ' + version.number + ' activated.' : 'Version ' + version.number + ' saved. Review it in Advanced → Versions.');
    select(undefined);
  }
  if (!item) return <SettingsCard title="Template library" note={source && source.id !== db.documentBundle ? 'Reviewing a saved version. Live documents are unchanged.' : active.bundle.version ? 'Using company version ' + active.bundle.version.number : 'Using BuildTrack’s standard design'}>
    {versions.some(v => v.id !== db.documentBundle) && <Field label="Template version">
      <select aria-label="Template version" value={source?.id === db.documentBundle ? '' : source?.id ?? ''} onChange={e => choose(e.target.value)}>
        <option value="">Active version</option>
        {versions.filter(v => v.id !== db.documentBundle).map(v =>
          <option key={v.id} value={v.id} disabled={v.problems.some(p => p.stops)}>Version {v.number} · {v.note}</option>)}
      </select>
    </Field>}
    {notice && <p role="status" className="mb-3 text-sm">{notice}</p>}
    {['Documents','Written pages'].map((group, i) => <div key={group} className="mb-4 last:mb-0">
      <h3 className="py-2 text-xs font-medium text-muted-foreground">{group}</h3>
      <div className="divide-y border-y">{items.filter(entry => entry.page === !!i).map(entry => {
        function open(editing: boolean) {
          setBase(db.documentBundle); setValue(original(entry)); setEdit(editing); select(entry); notify('');
        }
        return <div key={entry.id} className="flex items-center gap-2 py-2">
          <FileText size={16} className="shrink-0 text-muted-foreground"/>
          <button className="min-w-0 flex-1 text-left text-sm font-medium hover:underline" onClick={() => open(false)}>{entry.label}</button>
          <button className="btn" onClick={() => open(false)} aria-label={'Preview ' + entry.label}><Eye size={14}/><span className="hidden sm:inline">Preview</span></button>
          <button className="btn" onClick={() => open(true)} aria-label={'Edit ' + entry.label}><Pencil size={14}/>Edit</button>
        </div>;
      })}</div>
    </div>)}
  </SettingsCard>;

  return <SettingsCard title={item.label} note={source ? 'Version ' + source.number : undefined} action={<button className="btn" onClick={() => {
    if (!changed || window.confirm('Discard unsaved changes?')) select(undefined);
  }}><ArrowLeft size={14}/>Library</button>}>
    <div className="space-y-4">
      {!edit ? <button className="btn" onClick={() => setEdit(true)}><Pencil size={14}/>Edit</button> : <>
        {item.page ? <Field label="Page text">
          <textarea data-template-source={pathOf(item)} aria-label="Page text" rows={11} className="w-full" value={value} onChange={e => setValue(e.target.value)}/>
          <span className="form-note">Keep merge fields such as {'{{customer.name}}'} where job details should appear.</span>
        </Field> : <>
          {headingOf(value) !== undefined && <Field label="Document heading">
            <input placeholder={item.label} value={headingOf(value)} onChange={e => setValue(withHeading(value, e.target.value))}/>
          </Field>}
          <Field label="Introductory message">
            <textarea className="w-full" rows={3} placeholder="Optional text below the header" value={introduction(value)}
              onChange={e => setValue(withIntroduction(value, e.target.value))}/>
          </Field>
          <details><summary className="cursor-pointer text-sm">Edit layout source</summary>
            <textarea data-template-source={pathOf(item)} aria-label="Layout source" className="mt-2 w-full font-mono text-xs" rows={12} value={value} onChange={e => setValue(e.target.value)}/>
          </details>
        </>}
        <div className="flex flex-wrap gap-2">
          {admin && <button className="btn primary" disabled={!changed || empty || !!blocked || stale} onClick={() => save(true)}>Save and activate</button>}
          <button className="btn" disabled={!changed || empty || !!blocked || stale} onClick={() => save(false)}>Save version</button>
          {standardText(item) !== undefined && <button className="btn" onClick={() => setValue(standardText(item))}><RotateCcw size={14}/>Restore default</button>}
        </div>
        <p className="form-note">Saving a version leaves live documents unchanged. Owners and admins can activate it for the company.</p>
      </>}
      {stale && <p role="alert">The active version changed. Reopen this template before editing.</p>}
      {empty ? <p role="alert">Enter template content or restore the default.</p> : blocked ? <p role="alert" className="text-sm text-destructive">{problemText(blocked)}</p> :
        <BundlePreview version={draft?.version ?? active.version} draft={draft?.db} item={item}/>}
    </div>
  </SettingsCard>;
}
