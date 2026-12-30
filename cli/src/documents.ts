// Documents from the command line: a document's PDF (alone or as a package from a layout), and the
// company's document templates as a folder to change and upload. Each command calls the server's
// tools (download_pdf; download_bundle, upload_bundle, preview_bundle, activate_bundle) and saves
// what their signed links point to. The links are fetched here and never printed.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { CliError, UsageError } from './errors';
import type { Connection } from './mcp';
import { asJson, hide, need, out, say, session, type Command, type Values } from './shell';

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} kB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What's at a path: a folder, a file, or nothing. */
function kindOf(path: string): 'folder' | 'file' | null {
  try {
    return statSync(path).isDirectory() ? 'folder' : 'file';
  } catch (e) {
    if (code(e) === 'ENOENT') return null;
    throw e;
  }
}

/** A name the server gave ("Invoice 12-1.pdf") as one file name here. */
const safeName = (s: string) => s.replace(/[/\\\x00-\x1f]/g, '-').replace(/^\.+/, '') || 'download';

/** Downloads what a signed link points to, checking it is the file the server described. */
async function fetchSigned(url: string, what: string, sha256?: string): Promise<Uint8Array> {
  hide(url);
  const token = URL.canParse(url) ? new URL(url).searchParams.get('token') : null;
  if (token) hide(token);
  let res: Response;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new CliError(`The ${what} was made but couldn't be downloaded (${e instanceof Error ? e.message : String(e)}). Try again.`);
  }
  if (!res.ok) throw new CliError(`The ${what} was made but couldn't be downloaded (HTTP ${res.status}). Its link lasts 10 minutes: try again.`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (sha256 && createHash('sha256').update(bytes).digest('hex') !== sha256) throw new CliError(`The ${what} that downloaded isn't the one BuildTrack made (its sha256 differs). Try again.`);
  return bytes;
}

/** Writes a file, refusing (exit 2) to replace one unless `force`. */
function writeNew(path: string, bytes: Uint8Array, force: boolean) {
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(path, bytes, { flag: force ? 'w' : 'wx' });
  } catch (e) {
    if (code(e) === 'EEXIST') throw new CliError(`${path} already exists. Name another with -o, or add --force to replace it.`, 2);
    throw e;
  }
}

const refuseExisting = (path: string, force: boolean) => {
  if (!force && kindOf(path) === 'file') throw new CliError(`${path} already exists. Name another with -o, or add --force to replace it.`, 2);
};

/** Refuses (exit 2) a folder that holds anything, unless `force`; a file is never a folder. */
function checkFolder(dir: string, force: boolean) {
  const k = kindOf(dir);
  if (k === 'file') throw new UsageError(`${dir} is a file, not a folder.`);
  if (k === 'folder' && !force && readdirSync(dir).length) throw new CliError(`${dir} already holds files. Name a new or empty folder with -o, or add --force to write the kit's files over the ones there.`, 2);
}

// ---------- PDFs ----------
interface PdfReply { url: string; name: string; pages: number; bytes: number; sha256: string; warnings?: string[] }

async function pdf(v: Values, [document]: string[]) {
  const force = v.force === true;
  const given = typeof v.output === 'string' ? resolve(v.output) : undefined;
  if (given && kindOf(given) !== 'folder') refuseExisting(given, force); // before a PDF is made for nothing
  await session(v, async (conn) => {
    await need(conn, 'download_pdf');
    const args = { document, ...(typeof v.kind === 'string' ? { kind: v.kind } : {}), ...(typeof v.layout === 'string' ? { layout: v.layout } : {}) };
    let r: PdfReply;
    try {
      r = (await conn.call('download_pdf', args)) as PdfReply;
    } catch (e) {
      // several kinds share the number: the person says which
      if (e instanceof CliError && e.message.startsWith('More than one document')) throw new CliError(e.message.replace(/Say which kind\.$/, 'Run it again with --kind, e.g. --kind invoice.'), 2);
      throw e;
    }
    const file = !given ? resolve(safeName(r.name)) : kindOf(given) === 'folder' ? join(given, safeName(r.name)) : given;
    refuseExisting(file, force);
    writeNew(file, await fetchSigned(r.url, 'PDF', r.sha256), force);
    for (const w of r.warnings ?? []) say(`Note: ${w}`);
    if (v.json) return out(asJson({ file, name: r.name, pages: r.pages, bytes: r.bytes, sha256: r.sha256, warnings: r.warnings ?? [] }));
    out(`Saved ${r.name} (${plural(r.pages, 'page')}, ${kb(r.bytes)}) to ${file}.`);
  });
}

// ---------- Templates ----------
/** A version as the tools take it: a number, an id, "active" or "standard". */
const versionArg = (s: string) => (/^\d+$/.test(s) ? Number(s) : s);

/**
 * What an upload leaves out anyway (leftOut in src/core/documents/bundle-check.ts): BuildTrack's
 * own GUIDE.md, preview.html and samples/, hidden files and __MACOSX. Left out here too, so the
 * zip sent is only what's kept.
 */
const leftOut = (path: string) => path === 'GUIDE.md' || path === 'preview.html' || path.startsWith('samples/') || path.split('/').some((p) => p.startsWith('.') || p === '__MACOSX');

/** Already compressed: stored as it is, as the app's kits store them (src/documents/kit/zip.ts). */
const PACKED = /\.(woff2?|png|jpe?g|gif|webp)$/i;

/** A kit folder as a zip, its paths relative to the folder. */
function packFolder(dir: string): { zip: Uint8Array; files: number } {
  const entries: Zippable = {};
  let files = 0;
  const walk = (at: string) => {
    for (const f of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, f.name);
      const path = relative(dir, full).split(sep).join('/');
      if (leftOut(path)) continue;
      if (f.isDirectory()) walk(full);
      else if (f.isFile()) {
        entries[path] = [new Uint8Array(readFileSync(full)), { level: PACKED.test(path) ? 0 : 6 }];
        files++;
      }
    }
  };
  walk(dir);
  if (!files) throw new UsageError(`${dir} holds no template files to upload.`);
  return { zip: zipSync(entries), files };
}

/** The most a kit's zip may be sent in a tool call: upload_bundle's base64 limit (MAX_UPLOAD_BASE64, src/documents/server/bundle.ts). */
const MAX_ZIP = 2 * 1024 * 1024;

/** Unpacks a kit into `dir`, without its top folder. Every path stays inside `dir`. */
function unpackKit(zip: Uint8Array, dir: string): number {
  const all = Object.entries(unzipSync(zip)).filter(([p]) => !p.endsWith('/'));
  const top = all[0]?.[0].split('/')[0];
  const strip = top !== undefined && all.every(([p]) => p.startsWith(`${top}/`)) ? top.length + 1 : 0;
  mkdirSync(dir, { recursive: true });
  for (const [name, bytes] of all) {
    const path = name.slice(strip);
    const target = resolve(dir, path);
    if (!path || path.split('/').includes('..') || !target.startsWith(dir + sep)) throw new CliError(`The kit holds a file named "${name}", which would land outside ${dir}; nothing more was written.`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  return all.length;
}

type Kit = { url: string; name: string; bytes: number; sha256: string; version: number | 'Standard' };
type Kept = { version: number; id: string; existing: boolean; canBeUsed: boolean; problems: string[] };
type Preview = { showing: string; shown: string; pages: number; images: { page: number; url: string; width: number; height: number; bytes: number }[]; cut?: string; warnings: string[] };

/** A path as one word to paste into a shell. */
const shellWord = (s: string) => (/^[\w./~-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

const versionName = (v: number | string) => (typeof v === 'number' ? `version ${v}` : v);

const BUNDLE: Record<string, { tool: string; args: [number, number]; options: string[]; run(conn: Connection, v: Values, args: string[]): Promise<void> }> = {
  download: {
    tool: 'download_bundle',
    args: [0, 1],
    options: ['output', 'force'],
    async run(conn, v, [version]) {
      const force = v.force === true;
      const given = typeof v.output === 'string' ? resolve(v.output) : undefined;
      if (given) checkFolder(given, force);
      const r = (await conn.call('download_bundle', { version: versionArg(version ?? 'active') })) as Kit;
      const dir = given ?? resolve(safeName(r.name.replace(/\.zip$/i, '')));
      if (!given) checkFolder(dir, force);
      const files = unpackKit(await fetchSigned(r.url, 'kit', r.sha256), dir);
      if (v.json) return out(asJson({ folder: dir, version: r.version, files, bytes: r.bytes, sha256: r.sha256 }));
      out(`Saved ${versionName(r.version)} of the document templates (${plural(files, 'file')}) to ${dir}.\nGUIDE.md there explains them. Once you've changed them: buildtrack bundle upload ${shellWord(relative(process.cwd(), dir) || '.')}`);
    },
  },
  upload: {
    tool: 'upload_bundle',
    args: [1, 1],
    options: ['note', 'label'],
    async run(conn, v, [from]) {
      const path = resolve(from);
      const k = kindOf(path);
      if (!k) throw new UsageError(`There's no ${path}.`);
      const zip = k === 'folder' ? packFolder(path).zip : new Uint8Array(readFileSync(path));
      if (zip.length > MAX_ZIP) throw new CliError(`This kit is ${kb(zip.length)} zipped, and the command line can send at most ${kb(MAX_ZIP)} for now. Upload it in BuildTrack instead: Settings → Document templates.`);
      const r = (await conn.call('upload_bundle', { base64: Buffer.from(zip).toString('base64'), ...(typeof v.note === 'string' ? { note: v.note } : {}) })) as Kept;
      if (v.json) return out(asJson(r));
      out(r.existing ? `That's exactly version ${r.version}, already kept: no new version was made.` : `Kept as version ${r.version}, a draft: documents don't use it until it's activated.`);
      if (r.problems.length) out(r.problems.map((p) => `  ${p}`).join('\n'));
      out(r.canBeUsed ? `Preview it: buildtrack bundle preview ${r.version} document --on <number>\nUse it for every document: buildtrack bundle activate ${r.version}` : "It can't be used until its problems are fixed.");
    },
  },
  preview: {
    tool: 'preview_bundle',
    args: [2, 2],
    options: ['on', 'kind', 'output', 'force'],
    async run(conn, v, [version, part]) {
      if (typeof v.on !== 'string') throw new UsageError('Say which document to draw it on: --on <number>, e.g. --on 12-1 --kind invoice.');
      const force = v.force === true;
      const dir = resolve(typeof v.output === 'string' ? v.output : '.');
      if (kindOf(dir) === 'file') throw new UsageError(`${dir} is a file, not a folder.`);
      const on = { id: v.on, ...(typeof v.kind === 'string' ? { kind: v.kind } : {}) };
      let r: Preview;
      try {
        r = (await conn.call('preview_bundle', { version: versionArg(version), part, on })) as Preview;
      } catch (e) {
        if (e instanceof CliError && e.message.startsWith('More than one document')) throw new CliError(e.message.replace(/Say which kind\.$/, 'Run it again with --kind, e.g. --kind invoice.'), 2);
        throw e;
      }
      const base = safeName(`${r.showing} ${part} ${r.shown}`.replace(/[\s:]+/g, '-').toLowerCase());
      const files = r.images.map((img) => join(dir, `${base}-page-${img.page}.png`));
      for (const f of files) refuseExisting(f, force);
      for (const [i, img] of r.images.entries()) writeNew(files[i], await fetchSigned(img.url, 'page image'), force);
      for (const w of r.warnings) say(w.startsWith('Note: ') ? w : `Note: ${w}`);
      if (v.json) return out(asJson({ showing: r.showing, shown: r.shown, pages: r.pages, files, ...(r.cut ? { cut: r.cut } : {}), warnings: r.warnings }));
      out(`Saved ${plural(files.length, 'page image')} of ${r.shown}, drawn with ${r.showing}:\n${files.map((f) => `  ${f}`).join('\n')}`);
      if (r.cut) out(r.cut);
    },
  },
  activate: {
    tool: 'activate_bundle',
    args: [1, 1],
    options: ['yes', 'label'],
    async run(conn, v, [version]) {
      const r = (await conn.call('activate_bundle', { version: versionArg(version) })) as { active: number };
      if (v.json) return out(asJson(r));
      out(`Version ${r.active} is active: every document, on screen, in print and in every PDF, uses it.`);
    },
  },
};

/** An option as people type it. */
const flag = (name: string) => (name === 'output' ? '-o' : `--${name}`);

export const DOCUMENT_COMMANDS: Record<string, Command> = {
  pdf: {
    usage: 'pdf <number> [--kind <kind>] [--layout <name>] [-o <file or folder>] [--force]',
    about: 'Saves a document\'s PDF, the same file Download PDF gives: the latest draft packet if present, otherwise the document alone. Use --layout for a package from one of its kind\'s layouts (e.g. proposal-contract). The kind (invoice, proposal…) is found from the number; when documents of several kinds share it, say which with --kind. Saved under its own name in this folder unless -o names a file or folder. An existing file is never replaced without --force.',
    example: 'pdf 12-1 --kind invoice -o invoice.pdf',
    options: { kind: { type: 'string' }, layout: { type: 'string' }, output: { type: 'string', short: 'o' }, force: { type: 'boolean' }, json: { type: 'boolean' } },
    args: 1,
    run: pdf,
  },
  bundle: {
    usage: 'bundle download [<version>] [-o <folder>] [--force] | upload <folder or zip> [--note <text>] | preview <version> <part> --on <number> [--kind <kind>] [-o <folder>] | activate <version> [--yes]',
    about: [
      'The company\'s document templates, the files that decide how every document and PDF looks.',
      'download saves a version (the active one unless you name it: a number, "active" or "standard") into a new or empty folder, with GUIDE.md explaining them; --force writes over the files of a folder that holds some.',
      'upload keeps a folder (or the kit\'s zip) as a new draft version and prints its number and every problem the check finds, by file and line; one that stops it is refused (exit 1). Documents keep their look until a version is activated.',
      'preview draws a version on a document as page images (part: document, page:<name> or data:<source>) and saves them in this folder or -o.',
      'activate makes a version the one every document uses (owners and admins). It asks first; without a terminal, only --yes goes ahead.',
    ].join('\n'),
    example: 'bundle download -o templates',
    options: { output: { type: 'string', short: 'o' }, force: { type: 'boolean' }, note: { type: 'string' }, on: { type: 'string' }, kind: { type: 'string' }, yes: { type: 'boolean' }, label: { type: 'string' }, json: { type: 'boolean' } },
    args: [1, 3],
    run: (v, [sub, ...args]) => {
      const spec = Object.prototype.hasOwnProperty.call(BUNDLE, sub) ? BUNDLE[sub] : undefined;
      if (!spec) throw new UsageError(`bundle takes download, upload, preview or activate, not "${sub}".`);
      const [least, most] = spec.args;
      if (args.length < least || args.length > most) throw new UsageError(`bundle ${sub} ${least === most ? `needs ${plural(least, 'argument')}` : `takes at most ${plural(most, 'argument')}`}: ${COMMANDS_USAGE[sub]}.`);
      const wrong = Object.keys(v).filter((k) => k !== 'json' && v[k] !== undefined && !spec.options.includes(k));
      if (wrong.length) throw new UsageError(`bundle ${sub} doesn't take ${wrong.map(flag).join(' or ')}.`);
      return session(v, async (conn) => {
        await need(conn, spec.tool);
        await spec.run(conn, v, args);
      });
    },
  },
};

const COMMANDS_USAGE: Record<string, string> = {
  download: 'buildtrack bundle download [<version>] [-o <folder>] [--force]',
  upload: 'buildtrack bundle upload <folder or zip> [--note <text>]',
  preview: 'buildtrack bundle preview <version> <part> --on <number> [--kind <kind>] [-o <folder>]',
  activate: 'buildtrack bundle activate <version> [--yes]',
};
