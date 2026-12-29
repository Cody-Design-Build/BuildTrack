// Run from the built checkout. Caddy serves dist/ and terminates HTTPS.
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as mcp from '../../api/mcp.js';
import * as pdf from '../../api/pdf.js';
import * as share from '../../api/share.js';

const origin = new URL(process.env.APP_URL).origin;
const routes = new Map([
  ['/api/pdf', pdf], ['/api/share', share], ['/api/mcp', mcp], ['/mcp', mcp],
  ['/.well-known/oauth-protected-resource', mcp],
  ['/.well-known/oauth-protected-resource/mcp', mcp],
]);

createServer(async (req, res) => {
  try {
    const url = new URL(origin + req.url);
    const route = routes.get(url.pathname);
    if (!route) return res.writeHead(404).end();
    const handle = route[req.method];
    if (!handle) return res.writeHead(405, { Allow: Object.keys(route).join(', ') }).end();
    const request = new Request(url, {
      method: req.method, headers: req.headers,
      body: req.method === 'GET' ? undefined : req, duplex: 'half',
    });
    const response = await handle(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(Readable.fromWeb(response.body), res);
    else res.end();
  } catch (error) {
    console.error('API request failed', error.name);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
}).listen(3100, '127.0.0.1');
