import { useContext, useState } from 'react';
import { ChevronsUpDown } from 'lucide-react';
import { CompanyOwner } from '../components/BasePilot';
import { WorkspaceBrand, type Brand } from '../components/WorkspaceBrand';
import { useStore } from '../store';
import { SettingsCard } from './SettingsCard';

async function resize(file: File, icon: boolean) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error('Choose a PNG, JPEG or WebP file up to 5 MB.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min((icon ? 96 : 480) / bitmap.width, 96 / bitmap.height, 1);
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error();
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/webp', 0.92);
    if (!url.startsWith('data:image/webp;')) throw new Error();
    return url;
  } finally {
    bitmap.close();
  }
}

export function BrandSettings() {
  const owner = useContext(CompanyOwner);
  const { db, update } = useStore();
  const [draft, setDraft] = useState<Brand>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const brand = draft ?? db.workspaceBrand ?? {};
  if (!owner) return null;

  async function upload(key: 'icon' | 'logo', file: File) {
    setBusy(true);
    setError('');
    try {
      const src = await resize(file, key === 'icon');
      setDraft({ ...brand, [key]: src });
    } catch (e) {
      setError(e instanceof Error && e.message.startsWith('Choose') ? e.message : 'Could not read that image. Try another file.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard title="Workspace branding" note="Shown in the Surface and Base switcher for everyone in this company. Documents and sign-in keep their existing names.">
      <div className="mb-4 flex h-14 w-60 max-w-full items-center gap-2 rounded-lg border bg-sidebar px-4">
        <WorkspaceBrand brand={brand} view="Surface" /><ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
      </div>
      <fieldset disabled={busy} className="grid min-w-0 gap-4">
        <label className="grid gap-1 text-sm font-medium">Workspace name
          <input className="min-w-0 rounded-md border bg-background px-3 py-2" placeholder="BuildTrack" maxLength={80}
            value={brand.name ?? ''} onChange={e => setDraft({ ...brand, name: e.target.value })} />
        </label>
        {(['icon', 'logo'] as const).map(key => (
          <div key={key} className="flex items-end gap-2">
            <label className="grid min-w-0 flex-1 gap-1 text-sm font-medium">
              {key === 'icon' ? 'Icon · square' : 'Logo · replaces the displayed name'}
              <input type="file" aria-label={key === 'icon' ? 'Upload icon' : 'Upload logo'} accept="image/png,image/jpeg,image/webp"
                className="min-w-0 text-xs text-muted-foreground file:mr-2 file:cursor-pointer file:rounded-md file:border file:bg-muted file:px-3 file:py-2 file:text-foreground"
                onChange={e => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void upload(key, file);
                }} />
            </label>
            {brand[key] && <button type="button" className="btn" onClick={() => setDraft({ ...brand, [key]: undefined })}>Remove {key}</button>}
          </div>
        ))}
        <p className="text-xs text-muted-foreground">PNG, JPEG or WebP up to 5 MB. Images are resized in your browser.</p>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button className="btn" onClick={() => { setDraft({}); setError(''); }}>Reset to default</button>
          <button className="btn primary" disabled={!draft} onClick={() => {
            const name = brand.name?.trim() || undefined;
            const workspaceBrand = name || brand.logo || brand.icon ? { ...brand, name } : undefined;
            update(d => ({ ...d, workspaceBrand }));
            setDraft(undefined);
            setError('');
          }}>Save branding</button>
        </div>
      </fieldset>
    </SettingsCard>
  );
}
