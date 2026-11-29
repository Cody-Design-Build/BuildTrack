// Files from the command line: list a chosen Dropbox folder or a job's folder, tag files, link
// files to a record, and run a job's folder check. Each subcommand calls the Files plugin's tools
// (src/plugins/files/tools.ts).
import { CliError, UsageError } from './errors';
import type { Connection } from './mcp';
import { asJson, need, out, say, session, type Command, type Values } from './shell';

const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} kB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface JobRow {
  id: string;
  name: string;
  address?: string;
}

interface ChosenFolder {
  kind: string;
  folder: string;
  name: string;
  path: string;
  reachable: boolean;
}

type ListedEntry =
  | { kind: 'folder'; folder: string; name: string; path: string }
  | { kind: 'file'; file: string; name: string; path: string; size: number; modified: string; tags?: string[]; on?: string[] };

interface ListReply {
  folder: { folder: string; name: string; path: string; in: string } | null;
  chosen?: ChosenFolder[];
  total?: number;
  nextOffset?: number;
  entries?: ListedEntry[];
}

interface Finding {
  key: string;
  kind: string;
  ignorable: boolean;
  says: string;
  fix: string;
}

interface CheckReply {
  job: string;
  folder: { folder: string; path: string } | null;
  template: { name: string; subfolders: string[]; attachmentsGo: Record<string, string> } | null;
  fits: boolean;
  summary: string;
  total: number;
  nextOffset?: number;
  findings: Finding[];
  ignored: { key: string; kind: string }[];
}

/** Finds one job by its id, or a unique match on its name or address (e.g. "2243"). */
async function resolveJob(conn: Connection, given: string): Promise<JobRow> {
  const jobs: JobRow[] = [];
  for (;;) {
    const page = (await conn.call('list_records', { collection: 'jobs', limit: 200, offset: jobs.length })) as { total: number; records: JobRow[] };
    jobs.push(...page.records);
    if (!page.records.length || jobs.length >= page.total) break;
  }
  const exact = jobs.find((j) => j.id === given);
  if (exact) return exact;
  const q = given.trim().toLowerCase();
  if (!q) throw new UsageError('Give a job id, name or address.');
  const matches = jobs.filter((j) => j.name.toLowerCase().includes(q) || (j.address ?? '').toLowerCase().includes(q));
  if (matches.length === 1) return matches[0];
  if (!matches.length) throw new CliError(`No job matches "${given}".`);
  const list = matches.map((j) => `  ${j.id}  ${j.name}${j.address && !j.name.includes(j.address) ? ` (${j.address})` : ''}`).join('\n');
  throw new UsageError(`More than one job matches "${given}":\n${list}\nGive the job id or more of its name.`);
}

/** Reads every page of `list_folder` for one folder or job. */
async function listAllEntries(conn: Connection, args: { folder?: string; jobId?: string }): Promise<ListReply> {
  const entries: ListedEntry[] = [];
  let offset = 0;
  let head: ListReply | undefined;
  for (;;) {
    const r = (await conn.call('list_folder', { ...args, offset, limit: 200 })) as ListReply;
    head ??= r;
    if (!r.folder) return r;
    entries.push(...(r.entries ?? []));
    if (r.nextOffset === undefined) return { ...head, total: r.total ?? entries.length, entries };
    offset = r.nextOffset;
  }
}

/** Resolves a Dropbox path (e.g. "/Jobs/2243 Lincoln Way/Plans") by walking down from the chosen folders. */
async function resolvePath(conn: Connection, rawPath: string): Promise<string> {
  const norm = `/${rawPath.replace(/^\/+|\/+$/g, '')}`;
  const top = (await conn.call('list_folder', {})) as ListReply;
  const roots = (top.chosen ?? []).filter((r) => r.reachable);
  const lower = norm.toLowerCase();
  // longest chosen root prefix matching the asked path
  const root = roots
    .filter((r) => {
      const rp = `/${r.path.replace(/^\/+|\/+$/g, '')}`.toLowerCase();
      return lower === rp || lower.startsWith(`${rp}/`);
    })
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!root) throw new CliError(`"${rawPath}" isn't inside any chosen Dropbox folder.`);
  const rootNorm = `/${root.path.replace(/^\/+|\/+$/g, '')}`;
  const rest = norm.slice(rootNorm.length).split('/').filter(Boolean);
  let folderId = root.folder;
  let current = rootNorm;
  for (const seg of rest) {
    const listed = await listAllEntries(conn, { folder: folderId });
    const child = (listed.entries ?? []).find((e): e is Extract<ListedEntry, { kind: 'folder' }> => e.kind === 'folder' && e.name.toLowerCase() === seg.toLowerCase());
    if (!child) throw new CliError(`No folder "${seg}" in ${current}.`);
    folderId = child.folder;
    current = child.path;
  }
  return folderId;
}

/** Parses `<collection>/<id>`, e.g. `jobs/j1` or `bills/b2`. */
function parseRecord(raw: string): { collection: string; id: string } {
  const at = raw.indexOf('/');
  if (at < 1 || at === raw.length - 1) throw new UsageError(`Give a record as <collection>/<id>, e.g. jobs/j1 (got "${raw}").`);
  return { collection: raw.slice(0, at), id: raw.slice(at + 1) };
}

const FILES: Record<string, { tools: string[]; args: [number, number]; options: string[]; run(conn: Connection, v: Values, args: string[]): Promise<void> }> = {
  ls: {
    tools: ['list_folder'],
    args: [0, 1],
    options: [],
    async run(conn, v, [target]) {
      let r: ListReply;
      if (!target) r = (await conn.call('list_folder', {})) as ListReply;
      else if (/^id:[\w-]+$/.test(target)) r = await listAllEntries(conn, { folder: target });
      else if (target.startsWith('/')) r = await listAllEntries(conn, { folder: await resolvePath(conn, target) });
      else {
        await need(conn, 'list_records');
        const job = await resolveJob(conn, target);
        r = await listAllEntries(conn, { jobId: job.id });
      }
      if (v.json) return out(asJson(r));
      if (!r.folder) {
        const chosen = r.chosen ?? [];
        if (!chosen.length) return say('No Dropbox folders are chosen yet.');
        for (const c of chosen) out(`${c.folder}  ${c.name}/  ${c.path}${c.reachable ? '' : '  (unreachable)'}`);
        return;
      }
      const entries = r.entries ?? [];
      out(`${r.folder.path}  (${r.folder.folder})`);
      if (!entries.length) return say('Empty folder.');
      for (const e of entries) {
        if (e.kind === 'folder') out(`  ${e.name}/  ${e.folder}`);
        else {
          const tags = e.tags?.length ? `  [${e.tags.join(', ')}]` : '';
          out(`  ${e.name}  (${kb(e.size)})${tags}  ${e.file}`);
        }
      }
      say(`${plural(entries.length, 'item')}.`);
    },
  },
  tag: {
    tools: ['tag_files'],
    args: [2, 21],
    options: ['remove', 'label'],
    async run(conn, v, [file, ...tags]) {
      const remove = v.remove === true;
      const tool = remove ? 'untag_files' : 'tag_files';
      await need(conn, tool);
      const r = (await conn.call(tool, { files: [file], tags })) as { changed: boolean; files?: string[] };
      if (v.json) return out(asJson(r));
      const name = r.files?.[0] ?? file;
      out(r.changed ? `${remove ? 'Removed' : 'Added'} ${tags.join(', ')} ${remove ? 'from' : 'on'} ${name}.` : `No change to ${name}.`);
    },
  },
  link: {
    tools: ['link_files'],
    args: [2, 2],
    options: ['remove', 'label'],
    async run(conn, v, [file, record]) {
      const remove = v.remove === true;
      const tool = remove ? 'unlink_files' : 'link_files';
      await need(conn, tool);
      const target = parseRecord(record);
      const r = (await conn.call(tool, remove ? { files: [file], from: target } : { files: [file], to: target })) as { changed: boolean; files?: string[]; to?: string };
      if (v.json) return out(asJson(r));
      const name = r.files?.[0] ?? file;
      out(r.changed ? `${remove ? 'Unlinked' : 'Linked'} ${name} ${remove ? 'from' : 'to'} ${r.to ?? record}.` : `No change to ${name}.`);
    },
  },
  check: {
    tools: ['folder_check', 'list_records'],
    args: [1, 1],
    options: [],
    async run(conn, v, [target]) {
      const job = await resolveJob(conn, target);
      const findings: Finding[] = [];
      let offset = 0;
      let head: CheckReply | undefined;
      for (;;) {
        const r = (await conn.call('folder_check', { jobId: job.id, offset, limit: 200 })) as CheckReply;
        head ??= r;
        findings.push(...r.findings);
        if (r.nextOffset === undefined) {
          head = { ...head, total: r.total, findings };
          break;
        }
        offset = r.nextOffset;
      }
      if (v.json) return out(asJson(head));
      out(`${head.job}${head.folder ? `  ${head.folder.path}` : ''}`);
      out(head.summary);
      for (const f of head.findings) {
        out(`  - ${f.says} [${f.key}]`);
        out(`    ${f.fix}`);
      }
    },
  },
};

const FILES_USAGE: Record<string, string> = {
  ls: 'buildtrack files ls [<path | job | folder id>]',
  tag: 'buildtrack files tag <file id> <tag>… [--remove]',
  link: 'buildtrack files link <file id> <collection>/<id> [--remove]',
  check: 'buildtrack files check <job>',
};

export const FILES_COMMANDS: Record<string, Command> = {
  files: {
    usage: 'files ls [<path|job>] | tag <file> <tag>… [--remove] | link <file> <collection>/<id> [--remove] | check <job>',
    about: [
      'Browse the company\'s chosen Dropbox folders, tag and link files, and check a job\'s folder.',
      'ls lists the chosen folders, a Dropbox folder by its path (/Jobs/…) or id (id:…), or a job\'s folder by its id, name or address (e.g. 2243).',
      'tag adds one or more tags to a file (dropbox:id:… or stored:…); --remove takes them off.',
      'link links a file to a record (<collection>/<id>, e.g. jobs/j1); --remove unlinks it.',
      'check runs the folder check on a job (by id, name or address) and lists every finding and fix.',
    ].join('\n'),
    example: 'files ls 2243',
    options: { remove: { type: 'boolean' }, label: { type: 'string' }, json: { type: 'boolean' } },
    args: [1, 22],
    run: (v, [sub, ...args]) => {
      const spec = Object.prototype.hasOwnProperty.call(FILES, sub) ? FILES[sub] : undefined;
      if (!spec) throw new UsageError(`files takes ls, tag, link or check, not "${sub}".`);
      const [least, most] = spec.args;
      if (args.length < least || args.length > most) throw new UsageError(`files ${sub} ${least === most ? `needs ${plural(least, 'argument')}` : least > 0 ? `needs at least ${plural(least, 'argument')}` : `takes at most ${plural(most, 'argument')}`}: ${FILES_USAGE[sub]}.`);
      const wrong = Object.keys(v).filter((k) => k !== 'json' && v[k] !== undefined && !spec.options.includes(k));
      if (wrong.length) throw new UsageError(`files ${sub} doesn't take ${wrong.map((k) => `--${k}`).join(' or ')}.`);
      return session(v, async (conn) => {
        await need(conn, ...spec.tools);
        await spec.run(conn, v, args);
      });
    },
  },
};
