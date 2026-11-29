// Settings → Document templates: download the templates documents are drawn with, as a kit to
// design with outside BuildTrack (src/documents/kit/). The kit is built here, on demand.
import { useState } from 'react';
import { Download } from 'lucide-react';
import { SettingsCard } from '../../pages/SettingsCard';
import { useStore } from '../../store';
import { documentKinds, installedPlugins, usePlugins } from '../registry';

const KIT_PARTS: [string, string][] = [
  ['GUIDE.md', 'how the templates work, every field a document gives them, and a worked example for each kind'],
  ['theme/', 'the stylesheet and its fonts'],
  ['documents/', 'the templates'],
  ['samples/', 'sample documents of every kind, awkward ones included'],
  ['preview.html', 'open it from disk to see every sample drawn with your changes'],
];

type Status = { state: 'idle' } | { state: 'building' } | { state: 'saved'; name: string; size: string } | { state: 'failed'; error: string };

export function TemplateSettings() {
  const { db } = useStore();
  const kinds = documentKinds(usePlugins());
  const [status, setStatus] = useState<Status>({ state: 'idle' });
  const download = async () => {
    setStatus({ state: 'building' });
    try {
      const { downloadKit } = await import('../../documents/kit/browser');
      const { name, bytes } = await downloadKit(db.companyName, kinds, documentKinds(installedPlugins()));
      setStatus({ state: 'saved', name, size: `${Math.round(bytes / 1024)} KB` });
    } catch (e) {
      setStatus({ state: 'failed', error: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <SettingsCard
      title="Standard"
      note="Your documents use Standard, BuildTrack's own design. Download it as a kit to design your own, by hand or with an AI agent: HTML templates and a stylesheet, with a preview page that shows every kind of document on sample data."
    >
      <ul className="mb-4 space-y-1 text-sm">
        {KIT_PARTS.map(([path, what]) => (
          <li key={path}><code className="font-mono text-xs">{path}</code> <span className="text-muted-foreground">{what}</span></li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn primary" onClick={download} disabled={status.state === 'building'}>
          <Download size={14} /> {status.state === 'building' ? 'Building the kit…' : 'Download kit'}
        </button>
        <span className="text-sm text-muted-foreground" role="status">
          {status.state === 'saved' && `Saved ${status.name} (${status.size}).`}
          {status.state === 'failed' && `Couldn't build the kit: ${status.error}`}
        </span>
      </div>
      <p className="form-note mt-4 text-muted-foreground">Uploading your own design comes in a later version. Until then the kit is for designing and previewing.</p>
    </SettingsCard>
  );
}
