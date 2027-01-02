// Local-only harness. Each browser login gets a distinct offline gateway session.
import { createServer } from 'vite';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { once } from 'node:events';

const cwd = resolve(process.env.AGENT_CHECKOUT ?? 'agent');
const root = mkdtempSync(tmpdir() + '/bt-agent-');
const env = { ...process.env, BUILDTRACK_TEAM: root, BUILDTRACK_OPERATIONS: root + '/procedures', PORT: '4397' };
const password = crypto.randomUUID();
const gateway = 'http://127.0.0.1:' + env.PORT;
const origin = 'http://127.0.0.1:5197';
const accounts = ['field', 'office'];
const sessions = new Map();
for (const user of accounts) execFileSync(process.execPath, ['accounts.ts', 'add', user], { cwd, env, input: password + '\n' });
const child = spawn(process.execPath, ['--import', './temporary.ts', 'team.ts', '--offline', '--temporary-parent=' + process.pid], { cwd, env, stdio: ['ignore','pipe','inherit'] });
await Promise.race([once(child.stdout, 'data'), once(child,'exit').then(() => { throw Error('Gateway failed'); })]);
const server = await createServer({
  define: { 'import.meta.env.VITE_TEST_SURFACES': '"1"', 'import.meta.env.VITE_NATIVE_AGENT': 'true' },
  server: { host: '127.0.0.1', port: 5197, strictPort: true },
  plugins: [{ name: 'offline-agent', configureServer(vite) {
    vite.middlewares.use('/__agent', async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers.host !== '127.0.0.1:5197') return res.writeHead(403).end();
      try {
        const token = req.headers.authorization;
        const cookie = sessions.get(token);
        const path = req.url === '/api/context' ? '/api' : req.url;
        if (!['/auth/login','/auth/logout','/api','/api/send','/api/file','/api/update','/api/brief'].includes(path)) return res.writeHead(404).end();
        let body = '';
        for await (const part of req) body += part;
        if (path === '/auth/login') {
          const { username } = JSON.parse(body);
          if (!accounts.includes(username)) return res.writeHead(403).end();
          body = JSON.stringify({ username, password });
        } else if (!cookie) return res.writeHead(401).end();
        const reply = await fetch(gateway + path, {
          method: path === '/api' ? 'GET' : 'POST',
          headers: { origin: gateway, cookie: cookie || '', 'content-type': 'application/json', 'x-workspace': req.headers['x-workspace'] || '' },
          body: path === '/api' ? undefined : body,
        });
        if (path === '/auth/logout') sessions.delete(token);
        if (path === '/auth/login' && reply.ok) {
          const key = crypto.randomUUID();
          sessions.set(key, reply.headers.get('set-cookie').split(';')[0]);
          return res.end(JSON.stringify({ key }));
        }
        res.writeHead(reply.status, { 'X-Employee': reply.headers.get('x-employee') || '' }).end(Buffer.from(await reply.arrayBuffer()));
      } catch { res.writeHead(502).end(); }
    });
  }}],
});
await server.listen();
let stopping = false;
child.once('exit', stop);
if (child.exitCode !== null || child.signalCode) await stop();
console.log(origin + '/agent');
async function stop() {
  if (stopping) return;
  stopping = true;
  await server.close();
  if (child.exitCode === null && !child.signalCode) {
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  }
  rmSync(root, { recursive: true, force: true });
  process.exit();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
