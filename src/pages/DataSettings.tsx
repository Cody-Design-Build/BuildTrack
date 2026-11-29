// Settings → Data: what the data holds, backups, and starting over with the sample data.
import { useRef, useState } from 'react';
import { useStore, KEY } from '../store';
import { readBackup } from '../seed';
import type { Db } from '../data';
import { installedPlugins } from '../plugins/registry';
import { cloud } from '../cloud';
import { SettingsCard } from './SettingsCard';

type Table = { key: string; label: string; what: string };

/** Core's lists. Each plugin describes its own (`collectionNotes`); those rows go where they say, else before LAST. */
const TABLES: (Table & { key: keyof Db })[] = [
  { key: 'people', label: 'people', what: 'People (first/last name, email, phone, address, notes) — one record per real person' },
  { key: 'accounts', label: 'accounts', what: 'Households, companies, vendors and other organisations (name, types, phone, email, address, trade, notes)' },
  { key: 'memberships', label: 'account memberships', what: 'Which people belong to which accounts, with their title and whether they are the main contact' },
  { key: 'jobLinks', label: 'job links', what: 'Which people and accounts are involved in each job, and their role (Customer, Architect, Subcontractor…)' },
  { key: 'jobs', label: 'jobs', what: 'Jobs (name, site address, status, contract total, dates)' },
  { key: 'budgets', label: 'budgets', what: 'Proposals and change orders per job (number, title, status, who it is addressed to, notes)' },
  { key: 'budgetLines', label: 'budget lines', what: 'Line items of each budget (group, cost code, cost type, vendor, qty, unit cost, markup)' },
  { key: 'costCodes', label: 'cost codes', what: 'Job-costing codes that budget lines and expenses are recorded against' },
  { key: 'expenses', label: 'expenses', what: 'Money spent per job and cost code, optionally linked to a budget line' },
  { key: 'invoices', label: 'invoices', what: 'Progress invoices per job: which approved budgets they bill, percent complete to date per line, status and dates' },
  { key: 'bills', label: 'bills', what: 'Bills from vendors and subcontractors per job: their invoice number, dates, charges by cost code, status and attachments' },
  { key: 'payments', label: 'payments', what: 'Money received against invoices and paid out against bills (date, amount, method, check or reference number, notes)' },
];
const LAST: (Table & { key: keyof Db })[] = [
  { key: 'notes', label: 'notes', what: 'The log on jobs, people, companies and documents: calls, emails, meetings, site visits, decisions and notes, each linked to the records it is about' },
  { key: 'abouts', label: 'abouts', what: 'A short summary of where things stand on a job, person or company, with the notes it was drawn from and its version' },
  { key: 'documentBundles', label: 'document template versions', what: 'Each uploaded version of the company\'s document templates: its number, note, who made it and when, and which file each path of the kit is' },
  { key: 'bundleFiles', label: 'document template files', what: 'The templates, stylesheets, images and fonts of those versions, one record per distinct file (an image or font is a stored file)' },
  { key: 'activity', label: 'activity', what: 'Document events shown in the Home feed' },
  { key: 'team', label: 'team', what: 'Your own team members' },
];

export function DataSettings() {
  const { reset } = useStore();
  return (
    <>
      <DataCard />
      <SettingsCard
        title="Start over"
        note={cloud ? 'Resetting replaces your company’s shared data, for everyone on the team, with the sample data.' : 'Your data is saved in this browser. Resetting brings back the sample data.'}
      >
        <button
          type="button"
          className="btn danger"
          onClick={() => confirm(cloud ? 'Reset your company’s data, for everyone, to the sample data?' : 'Reset all data to the sample data?') && reset()}
        >
          Reset sample data
        </button>
      </SettingsCard>
    </>
  );
}

/** Every installed plugin's lists, on or off (turning one off keeps its data), in plain words. The Changes page labels record types with it too. */
export function dataLists(): Table[] {
  const tables: Table[] = [...TABLES, ...LAST];
  for (const n of installedPlugins().flatMap((p) => p.collectionNotes ?? [])) {
    const after = n.after ? tables.findIndex((t) => t.key === n.after) : -1;
    tables.splice(after < 0 ? tables.length - LAST.length : after + 1, 0, n);
  }
  return tables;
}

function DataCard() {
  const { db, update } = useStore();
  const tables = dataLists();
  const lists = db as unknown as Record<string, unknown>;
  const file = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState('');
  const backup = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' }));
    a.download = `buildtrack-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };
  const restore = async (f: File) => {
    try {
      const next = readBackup(await f.text());
      if (!confirm(cloud ? 'Replace all of your company’s data, for everyone on the team, with this backup?' : 'Replace all current data with this backup?')) return;
      update(() => next);
      setNote('Backup restored.');
    } catch {
      setNote('That file is not a BuildTrack backup, or it was saved before BuildTrack went live.');
    }
  };
  return (
    <SettingsCard
      title="Your data"
      note={
        cloud ? (
          <>
            This is your company’s shared data: it’s saved online, and everyone on the team sees and edits the same records. This browser also keeps a
            copy, removed when you sign out. Use <b>Download backup</b> to keep a copy as a file; restoring a backup replaces the
            data for everyone.
          </>
        ) : (
          <>
            Everything is saved in this web browser's own storage (one record named <b>{KEY}</b>), so it stays on this computer and isn't shared with
            other devices. The browser keeps it inside its own private profile folder, not as a file you can open — use <b>Download backup</b> to get a
            copy as a file (it lands in your Downloads folder) to keep or move to another computer. Each browser (Chrome, Firefox…) keeps its own
            separate copy.
          </>
        )
      }
    >
      <table className="grid-table data-table">
        <thead><tr><th>Table</th><th className="num">Records</th><th>What it holds</th></tr></thead>
        <tbody>
          {tables.map((t) => (
            <tr key={t.key}>
              <td className="bold">{t.label}</td>
              <td className="num">{Array.isArray(lists[t.key]) ? (lists[t.key] as unknown[]).length : 0}</td>
              <td>{t.what}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row-end">
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && restore(e.target.files[0])} />
        <button type="button" className="btn" onClick={() => file.current?.click()}>Restore backup</button>
        <button type="button" className="btn primary" onClick={backup}>Download backup</button>
      </div>
      {note && <p className="form-note small">{note}</p>}
    </SettingsCard>
  );
}
