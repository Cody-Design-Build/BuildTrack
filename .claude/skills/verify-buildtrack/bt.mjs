#!/usr/bin/env node
// Drives BuildTrack the way a person does, for proof: its own dev server on sample data and its
// own headless browser with a throwaway profile. Usage is in SKILL.md next to this file.
// `start` leaves two background processes: the dev server, and a driver (this script as `_serve`)
// that owns the browser, so menus and focus survive from one command to the next.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HOME = path.join(REPO, 'verify.local'); // git-ignored by the `*.local` rule
const RUN_FILE = path.join(HOME, 'run.json');
const EVIDENCE = path.join(HOME, 'evidence');
const DB_KEY = 'buildtrack-db-v6'; // src/store.tsx

const fail = (msg) => {
  console.error(`bt: ${msg}`);
  process.exit(1);
};
const sh = (cmd, args, opts = {}) => {
  try {
    return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], ...opts }).toString().trim();
  } catch {
    return '';
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const readRun = () => (fs.existsSync(RUN_FILE) ? JSON.parse(fs.readFileSync(RUN_FILE, 'utf8')) : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Playwright from the repo if it's ever added, else the machine's own install. */
async function playwright() {
  const tries = [];
  if (process.env.PLAYWRIGHT_MODULE) tries.push(process.env.PLAYWRIGHT_MODULE);
  const local = createRequire(path.join(REPO, 'package.json'));
  for (const name of ['playwright', 'playwright-core']) {
    try {
      tries.push(local.resolve(name));
    } catch {
      /* not installed here */
    }
  }
  for (const bin of [sh('mise', ['which', 'playwright']), sh('which', ['playwright'])]) {
    if (!bin) continue;
    const real = fs.realpathSync(bin);
    for (const dir of [path.resolve(real, '..'), path.resolve(real, '../..')]) {
      for (const name of ['playwright', 'playwright-core']) {
        const candidate = path.join(dir, name === 'playwright' ? '' : `../${name}`);
        if (fs.existsSync(path.join(candidate, 'package.json'))) tries.push(candidate);
        const nested = path.join(dir, name);
        if (fs.existsSync(path.join(nested, 'package.json'))) tries.push(nested);
      }
    }
  }
  for (const t of tries) {
    try {
      const entry = fs.statSync(t).isDirectory() ? createRequire(path.join(t, 'package.json')).resolve(t) : t;
      const mod = await import(pathToFileURL(entry).href);
      const pw = mod.chromium ? mod : mod.default;
      if (pw?.chromium) return pw;
    } catch {
      /* try the next one */
    }
  }
  fail('Playwright not found. Install it (`mise use -g npm:playwright` or `npm i -g playwright`) or set PLAYWRIGHT_MODULE to its folder.');
}

function browserPath(pw) {
  const candidates = [process.env.CHROMIUM, pw.chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) fail('No Chromium found. Run `playwright install chromium` or set CHROMIUM to a browser binary.');
  return found;
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function waitFor(what, fn, ms = 60000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ''}`);
}

const term = (pid, signal = 'SIGTERM') => {
  try {
    process.kill(-pid, signal); // each was started as its own process group
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  }
};

/** Browser processes using this run's own profile folder (a unique temp path). */
function browserPids(run) {
  const mark = `--user-data-dir=${path.join(run.stateDir, 'profile')}`;
  return fs
    .readdirSync('/proc')
    .filter((d) => /^\d+$/.test(d))
    .filter((d) => {
      try {
        return `${fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').replace(/\0/g, ' ')} `.includes(`${mark} `);
      } catch {
        return false;
      }
    })
    .map(Number);
}

/** Stops only what `start` launched: by the pids it recorded and by its own profile folder. */
async function killRun(run) {
  if (run.driverPid && alive(run.driverPid)) {
    term(run.driverPid); // the driver closes its browser on the way out
    await waitFor('the driver to stop', () => !alive(run.driverPid), 8000).catch(() => term(run.driverPid, 'SIGKILL'));
  }
  if (run.stateDir) for (const pid of browserPids(run)) term(pid, 'SIGKILL');
  if (run.vitePid && alive(run.vitePid)) term(run.vitePid);
  if (run.stateDir?.startsWith(os.tmpdir())) fs.rmSync(run.stateDir, { recursive: true, force: true });
  fs.rmSync(RUN_FILE, { force: true });
}

/**
 * `bt start [--dropbox | --pdf]`: --dropbox runs the dev server in `--mode dropbox`, a connected fake
 * Dropbox (scripts/dev-dropbox.ts); --pdf in `--mode pdf`, a PDF function on the sample data (scripts/dev-pdf.ts).
 */
async function start(argv = []) {
  const mode = argv.includes('--dropbox') ? 'dropbox' : argv.includes('--pdf') ? 'pdf' : 'development';
  const old = readRun();
  if (old && (alive(old.vitePid) || alive(old.driverPid))) fail(`already running at ${old.url} (run ${old.id}). Use it, or \`bt stop\` first.`);
  if (old) await killRun(old);
  if (!fs.existsSync(path.join(REPO, 'node_modules/vite/bin/vite.js'))) fail('dependencies missing: run `npm ci` in this folder first.');
  browserPath(await playwright()); // fail now, with a clear message, if there's nothing to drive with
  const id = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildtrack-verify-'));
  const evidence = path.join(EVIDENCE, id);
  fs.mkdirSync(evidence, { recursive: true });
  const [port, ctlPort] = [await freePort(), await freePort()];
  const url = `http://127.0.0.1:${port}`;

  // Sample data only: no Supabase settings may reach this server, whatever the shell has set.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITE_')));
  const log = (name) => fs.openSync(path.join(stateDir, name), 'a');
  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--mode', mode, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: REPO,
    env,
    detached: true,
    stdio: ['ignore', log('vite.log'), log('vite.log')],
  });
  vite.unref();
  const run = { id, url, port, ctlPort, mode, vitePid: vite.pid, driverPid: null, stateDir, evidence, repo: REPO, commit: sh('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: REPO }) };
  const save = () => fs.writeFileSync(RUN_FILE, JSON.stringify(run, null, 2));
  fs.mkdirSync(HOME, { recursive: true });
  save();
  try {
    await waitFor('the dev server', async () => (await fetch(url)).ok);
    const driver = spawn(process.execPath, [fileURLToPath(import.meta.url), '_serve'], { cwd: REPO, detached: true, stdio: ['ignore', log('driver.log'), log('driver.log')] });
    driver.unref();
    run.driverPid = driver.pid;
    save();
    await waitFor('the browser', async () => alive(driver.pid) ? (await fetch(`http://127.0.0.1:${ctlPort}/`)).ok : Promise.reject(new Error('the driver exited')), 30000);
    await send(run, 'goto', ['/']); // the shell rendered with data
  } catch (e) {
    const tail = ['driver.log', 'vite.log'].map((f) => [f, sh('tail', ['-n', '15', path.join(stateDir, f)])]).filter(([, t]) => t).map(([f, t]) => `--- ${f} ---\n${t}`).join('\n');
    await killRun(run);
    fail(`start failed: ${e.message}${tail ? `\n${tail}` : ''}`);
  }
  console.log(`ready: ${url}  run ${id}${mode === 'dropbox' ? '  (fake Dropbox: POST to /__dev/dropbox to stage it)' : mode === 'pdf' ? '  (PDF function on sample data: POST to /__dev/pdf to stage it)' : ''}\nevidence: ${evidence}`);
}

/** The driver: owns the browser for the whole run and does one command at a time. */
async function serve() {
  const run = readRun();
  const pw = await playwright();
  const context = await pw.chromium.launchPersistentContext(path.join(run.stateDir, 'profile'), {
    executablePath: browserPath(pw),
    headless: true,
    viewport: { width: 1440, height: 900 },
  });
  const page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultTimeout(Number(process.env.BT_TIMEOUT) || 8000);
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`uncaught: ${e.message}`));
  page.on('requestfailed', (r) => errors.push(`request failed: ${r.url()}`));
  // The browser's own confirm/alert boxes: cancelled unless `bt dialog accept` came just before.
  const dialogs = { next: 'dismiss', seen: [] };
  page.on('dialog', async (d) => {
    const how = dialogs.next;
    dialogs.next = 'dismiss';
    dialogs.seen.push(`[browser ${d.type()} "${d.message()}" -> ${how === 'accept' ? 'accepted' : 'cancelled'}]`);
    await (how === 'accept' ? d.accept() : d.dismiss()).catch(() => {});
  });
  let queue = Promise.resolve();
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') return res.end('ok');
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      queue = queue.then(async () => {
        const at = () => page.url().replace(run.url, '');
        try {
          const { cmd, argv } = JSON.parse(body);
          const result = await actions[cmd](page, parse(argv), run, errors, dialogs);
          res.end(JSON.stringify({ ok: true, result: [result, ...dialogs.seen.splice(0)].filter(Boolean).join('\n'), at: at() }));
        } catch (e) {
          res.end(JSON.stringify({ ok: false, error: e.message.split('\nCall log')[0], at: at() }));
        }
      });
    });
  });
  server.listen(run.ctlPort, '127.0.0.1');
  const quit = async () => {
    await context.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', quit);
  process.on('SIGINT', quit);
}

async function send(run, cmd, argv) {
  const res = await fetch(`http://127.0.0.1:${run.ctlPort}/`, { method: 'POST', body: JSON.stringify({ cmd, argv }) });
  const out = await res.json();
  if (!out.ok) throw new Error(out.error);
  return out;
}

async function doctor() {
  const run = readRun();
  const checks = [];
  const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
  check('run started by this folder', run && run.repo === REPO, run ? `run ${run.id}` : 'no run: `bt start`');
  if (run) {
    check('dev server process is ours', alive(run.vitePid) && sh('readlink', [`/proc/${run.vitePid}/cwd`]) === REPO, `pid ${run.vitePid}`);
    check('browser driver is ours', alive(run.driverPid) && browserPids(run).length > 0, `pid ${run.driverPid}`);
    const html = await fetch(run.url).then((r) => r.text()).catch(() => '');
    check('dev server answers with BuildTrack', /<title>[^<]*BuildTrack/i.test(html), run.url);
    const head = sh('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: REPO });
    check('started on the current commit', run.commit === head, `started ${run.commit}, now ${head}; edits hot-reload, but restart to relabel evidence`);
    try {
      const seen = JSON.parse((await send(run, '_doctor', [])).result);
      check('browser is on this run’s app', seen.url.startsWith(run.url), seen.url);
      check('sample data, no database ("This browser only")', seen.status?.includes('This browser only'), seen.status ?? 'status corner not found');
      check('data loaded in the browser', seen.lists > 0, `${seen.lists} lists under ${DB_KEY}`);
    } catch (e) {
      check('browser reachable', false, e.message.split('\n')[0]);
    }
  }
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.detail ? `  (${c.detail})` : ''}`);
  if (checks.some((c) => !c.ok)) process.exit(1);
}

/** Thrown for a mistake in the command itself. */
const bad = (msg) => {
  throw new Error(msg);
};

function parse(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) pos.push(a);
    else if (['exact', 'full', 'force'].includes(a.slice(2))) opt[a.slice(2)] = true;
    else opt[a.slice(2)] = argv[++i] ?? bad(`${a} needs a value`);
  }
  return { pos, opt };
}

/** --in "<role>:<name>" narrows to a region (a dialog, a table row); the rest picks the element. */
function locate(root, opt) {
  if (opt.in) {
    const [role, ...rest] = opt.in.split(':');
    const name = rest.join(':');
    root = name ? root.getByRole(role, { name }) : root.getByRole(role);
    if (opt['in-nth']) root = root.nth(Number(opt['in-nth']));
  }
  let l;
  if (opt.role) l = root.getByRole(opt.role, opt.name ? { name: opt.name, exact: !!opt.exact } : {});
  else if (opt.label) l = root.getByLabel(opt.label, { exact: !!opt.exact });
  else if (opt.placeholder) l = root.getByPlaceholder(opt.placeholder, { exact: !!opt.exact });
  else if (opt.text) l = root.getByText(opt.text, { exact: !!opt.exact });
  else if (opt.css) l = root.locator(opt.css);
  else if (opt.in) l = root;
  else bad('say which element: --role R [--name N] [--exact] | --label L | --placeholder P | --text T | --css S, optionally --in "<role>:<name>" and --nth N');
  if (opt.nth) l = l.nth(Number(opt.nth));
  return l;
}

/**
 * The page's frames that share its origin (a document drawn in a sandboxed frame), in page order.
 * Commands look inside them as well as the page; other frames (sandboxed plugins) stay closed.
 */
async function sameOriginFrames(page) {
  const origin = new URL(page.url()).origin;
  const frames = [];
  for (const f of page.frames().slice(1)) {
    if ((await f.evaluate(() => self.origin).catch(() => null)) === origin) frames.push(f);
  }
  return frames;
}

/**
 * The element in the page or, when the page has none, in its same-origin frames. Waits as long as
 * an action would for it to appear anywhere; after that, the page's locator, so a missing element
 * fails as it always did.
 */
async function find(page, opt) {
  const main = locate(page, opt);
  const end = Date.now() + (Number(process.env.BT_TIMEOUT) || 8000);
  for (;;) {
    if (await main.count()) return main;
    for (const f of await sameOriginFrames(page)) {
      const l = locate(f, opt);
      if (await l.count()) return l;
    }
    if (Date.now() > end) return main;
    await sleep(100);
  }
}

const picks = (opt) => opt.role || opt.label || opt.placeholder || opt.text || opt.css || opt.in;

const outPath = (run, p) => {
  const full = path.isAbsolute(p) ? p : path.join(run.evidence, p);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  return full;
};

/** Waits for the app shell: the sidebar's navigation, which is in the page (hidden) on narrow windows too. */
const shell = (page) => page.locator('nav[aria-label="Main"]').waitFor({ state: 'attached' });

/** A frame's title attribute, the name bt knows it by. */
const frameTitle = async (f) => (await (await f.frameElement()).getAttribute('title')) ?? '';

/**
 * Puts each visible same-origin frame's tree under the matching `- iframe` line of a snapshot
 * (Playwright stops at frames), with the frame's title.
 */
async function withFrames(scope, tree) {
  const page = scope.page();
  const origin = new URL(page.url()).origin;
  const frames = [];
  for (const el of await scope.locator('iframe').all()) {
    if (!(await el.isVisible())) continue;
    const f = await (await el.elementHandle()).contentFrame();
    frames.push(f && (await f.evaluate(() => self.origin).catch(() => null)) === origin ? f : null);
  }
  const lines = tree.split('\n');
  let i = 0;
  const out = [];
  for (const line of lines) {
    const m = /^(\s*)- iframe$/.exec(line);
    const f = m ? frames[i++] : null;
    if (!f) {
      out.push(line);
      continue;
    }
    out.push(`${m[1]}- iframe "${(await frameTitle(f)).replace(/"/g, '\\"')}":`);
    for (const inner of (await f.locator('body').ariaSnapshot()).split('\n')) out.push(`${m[1]}  ${inner}`);
  }
  return out.join('\n');
}

const actions = {
  async goto(page, { pos }, run) {
    // A file the app saved (a downloaded kit's preview.html, say) opens as it is, without the app's shell.
    if (pos[0]?.startsWith('file://')) {
      await page.goto(pos[0]);
      return page.url();
    }
    await page.goto(new URL(pos[0] ?? '/', run.url).href);
    await shell(page);
    return page.url().replace(run.url, '');
  },
  async reload(page, _a, run) {
    await page.reload();
    await shell(page);
    return page.url().replace(run.url, '');
  },
  async url(page, _a, run) {
    return page.url().replace(run.url, '');
  },
  async click(page, { opt }) {
    await (await find(page, opt)).click({ force: !!opt.force });
  },
  async fill(page, { opt }) {
    if (opt.value === undefined) bad('fill needs --value');
    await (await find(page, opt)).fill(opt.value);
  },
  async type(page, { opt }) {
    if (opt.value === undefined) bad('type needs --value');
    // with no element, types into whatever has focus (a search box a menu just opened)
    if (opt.role || opt.label || opt.placeholder || opt.text || opt.css) await (await find(page, opt)).pressSequentially(opt.value);
    else await page.keyboard.type(opt.value);
  },
  async select(page, { opt }) {
    await (await find(page, opt)).selectOption(opt.value ?? bad('select needs --value'));
  },
  async press(page, { opt }) {
    if (!opt.key) bad('press needs --key');
    if (opt.role || opt.label || opt.placeholder || opt.text || opt.css) await (await find(page, opt)).press(opt.key);
    else await page.keyboard.press(opt.key);
  },
  /** Clicks what starts a download and saves the file (--path, relative to the evidence folder). */
  async download(page, { opt }, run) {
    const file = outPath(run, opt.path ?? bad('download needs --path'));
    const [download] = await Promise.all([page.waitForEvent('download'), locate(page, opt).click()]);
    await download.saveAs(file);
    return `saved ${download.suggestedFilename()} as ${file} (${fs.statSync(file).size} bytes)`;
  },
  async upload(page, { opt }) {
    await locate(page, opt).setInputFiles(opt.file ?? bad('upload needs --file'));
  },
  /** Waits for the element to be visible (or --state hidden|attached|detached), in the page or a same-origin frame. */
  async wait(page, { opt }) {
    const state = opt.state ?? 'visible';
    if (state === 'visible' || state === 'attached') return void (await (await find(page, opt)).first().waitFor({ state }));
    await locate(page, opt).first().waitFor({ state });
    for (const f of await sameOriginFrames(page)) await locate(f, opt).first().waitFor({ state });
  },
  /** Matches in the page and its same-origin frames together. */
  async count(page, { opt }) {
    let n = await locate(page, opt).count();
    for (const f of await sameOriginFrames(page)) n += await locate(f, opt).count();
    return String(n);
  },
  /** The element's visible text; with no element, the page's main area, then each same-origin frame's text. */
  async text(page, { opt }) {
    if (picks(opt)) return (await (await find(page, opt)).first().innerText()).trim();
    const parts = [(await page.locator('main').first().innerText()).trim()];
    for (const f of await sameOriginFrames(page)) parts.push(`[frame "${await frameTitle(f)}"]\n${(await f.locator('body').innerText()).trim()}`);
    return parts.join('\n');
  },
  async value(page, { opt }) {
    return await (await find(page, opt)).inputValue();
  },
  /**
   * Accessibility tree: the names and roles to drive by. Printed, and saved with --path. A
   * same-origin frame's tree is shown under its `iframe` line.
   */
  async snapshot(page, { opt }, run) {
    const l = picks(opt) ? (await find(page, opt)).first() : page.locator('body');
    const tree = await withFrames(l, await l.ariaSnapshot());
    if (opt.path) fs.writeFileSync(outPath(run, opt.path), `# ${page.url().replace(run.url, '')}  run ${run.id}  commit ${run.commit}\n${tree}\n`);
    return opt.path ? `saved ${outPath(run, opt.path)}` : tree;
  },
  /** The page, or with --frame <title> one frame's whole document. */
  async screenshot(page, { opt }, run) {
    const file = outPath(run, opt.path ?? bad('screenshot needs --path'));
    if (opt.frame) {
      const frame = page.locator(`iframe[title="${opt.frame.replace(/["\\]/g, '\\$&')}"]`);
      if (!(await frame.count())) bad(`no frame titled "${opt.frame}" (frames: ${(await page.locator('iframe').evaluateAll((fs) => fs.map((f) => `"${f.title}"`))).join(', ') || 'none'})`);
      await frame.first().screenshot({ path: file });
    } else await page.screenshot({ path: file, fullPage: !!opt.full });
    return `saved ${file}`;
  },
  /** Makes the browser window this size: `bt viewport --width 800 [--height 900]`. */
  async viewport(page, { opt }) {
    const width = Number(opt.width ?? bad('viewport needs --width')), height = Number(opt.height ?? page.viewportSize().height);
    await page.setViewportSize({ width, height });
    return `${width}×${height}`;
  },
  /**
   * What the app saved, read from the browser's storage (never written): `bt db` lists the
   * lists; `bt db invoices --where number=INV-1001` prints matching records as JSON.
   */
  async db(page, { pos, opt }) {
    const db = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) || 'null'), DB_KEY);
    if (!db) bad('no saved data in this browser yet');
    if (!pos[0]) {
      return Object.entries(db)
        .map(([k, v]) => (Array.isArray(v) ? `${k}: ${v.length} records` : `${k}: ${JSON.stringify(v).slice(0, 80)}`))
        .join('\n');
    }
    let rows = db[pos[0]] ?? bad(`no list or value "${pos[0]}" (run \`bt db\` to see them)`);
    if (!Array.isArray(rows)) return JSON.stringify(rows, null, 2);
    if (opt.where) {
      const [k, ...v] = opt.where.split('=');
      rows = rows.filter((r) => String(r[k]) === v.join('='));
    }
    if (opt.fields) rows = rows.map((r) => Object.fromEntries(opt.fields.split(',').map((f) => [f, r[f]])));
    return JSON.stringify(rows, null, 2);
  },
  /** `bt dialog accept` answers OK to the next browser confirm box (one only); the default is Cancel. */
  async dialog(_page, { pos }, _run, _errors, dialogs) {
    if (!['accept', 'dismiss'].includes(pos[0])) bad('dialog accept | dialog dismiss');
    dialogs.next = pos[0];
    return `the next browser dialog will be ${pos[0] === 'accept' ? 'accepted' : 'cancelled'}`;
  },
  /** Console errors, uncaught exceptions and failed requests since the last `bt errors`. */
  async errors(_page, _a, _run, errors) {
    return errors.splice(0).join('\n') || 'none';
  },
  /** Read-only facts for `bt doctor`. */
  async _doctor(page) {
    const status = await page.getByRole('button', { name: /^(?:Build|Version) / }).first().getAttribute('aria-label', { timeout: 3000 }).catch(() => null);
    const lists = await page.evaluate((key) => {
      const db = JSON.parse(localStorage.getItem(key) || 'null');
      return db ? Object.keys(db).filter((k) => Array.isArray(db[k])).length : 0;
    }, DB_KEY).catch(() => 0);
    return JSON.stringify({ url: page.url(), status, lists });
  },
};

async function drive(cmd, argv) {
  const run = readRun() ?? fail('nothing running: `bt start` first.');
  if (!alive(run.vitePid) || !alive(run.driverPid)) fail('this run has died: `bt stop`, then `bt start`.');
  const line = `$ bt ${[cmd, ...argv].map((a) => (/[\s"$]/.test(a) ? `'${a}'` : a)).join(' ')}`;
  const transcript = path.join(run.evidence, 'transcript.log');
  try {
    const out = await send(run, cmd, argv);
    fs.appendFileSync(transcript, `${line}\n${out.result ? `${out.result}\n` : ''}[ok at ${out.at}]\n`);
    if (out.result) console.log(out.result);
  } catch (e) {
    fs.appendFileSync(transcript, `${line}\n[FAILED] ${e.message}\n`);
    fail(`${cmd} failed: ${e.message}`);
  }
}

const [cmd, ...argv] = process.argv.slice(2);
if (cmd === 'start') await start(argv);
else if (cmd === '_serve') await serve();
else if (cmd === 'doctor') await doctor();
else if (cmd === 'stop') {
  const run = readRun();
  if (!run) console.log('nothing running');
  else {
    await killRun(run);
    console.log(`stopped run ${run.id}; evidence kept in ${run.evidence}`);
  }
} else if (cmd === 'status') console.log(JSON.stringify(readRun(), null, 2));
else if (actions[cmd] && !cmd.startsWith('_')) await drive(cmd, argv);
else {
  console.log(`bt: drive BuildTrack for proof (see SKILL.md next to this file)
  start [--dropbox | --pdf] | doctor | stop | status
  goto <path or file:// URL> | reload | url | errors
  click | fill --value V | type --value V | select --value V | press --key K | upload --file F | download --path F
  wait [--state hidden] | count | text | value | dialog accept
  snapshot [--path F] | screenshot --path F [--full | --frame <title>] | viewport --width W [--height H]
  db [list] [--where field=value] [--fields a,b]
element: --role R [--name N] [--exact] | --label L | --placeholder P | --text T | --css S
         [--in "<role>:<name>"] [--nth N]`);
  process.exit(cmd ? 1 : 0);
}
