// Pure generator for cross-platform read-only `_tools/` helper shims in the BuildTrack mirror.
// Zero Node fs or React imports so this module bundles cleanly in browser, server, CLI, and Electron.

const README_MD = [
  '# Mirror Workspace Tools',
  '',
  'Back to [Workspace Map](../CONTEXT.md) · [AGENTS.md](../AGENTS.md).',
  '',
  'Cross-platform Node ESM helpers synced read-only (`0555`) with the mirror. They use only the Node standard library (zero npm installs, zero FUSE mounts).',
  '',
  '## `search.mjs` — Fast Local Substring Search',
  '',
  'Case-insensitive literal search across mirrored Markdown files. Makes zero network calls and prints workspace-relative POSIX paths.',
  '',
  '```bash',
  'node _tools/search.mjs "copper flashing"',
  'node _tools/search.mjs --skills "payment schedule"',
  'node _tools/search.mjs --templates "leveling"',
  'node _tools/search.mjs --jobs --projects "oak avenue"',
  'node _tools/search.mjs --contacts "stoneworks"',
  '```',
  '',
  'Flags: `--skills`, `--templates`, `--jobs`, `--projects`, `--contacts`, `--max <n>`, `--help`.',
  '',
  '## `bt.mjs` — BuildTrack MCP CLI Shim',
  '',
  'Calls BuildTrack MCP (hosted `/mcp` or Local Companion MCP) over Streamable HTTP JSON-RPC and automatically attaches `X-BuildTrack-Skill-Hashes` read from `_shared/skills/*/SKILL.md`.',
  '',
  'Configure via environment variables (or a JSON config file pointed to by `BUILDTRACK_MCP_CONFIG`):',
  '',
  '```bash',
  'export BUILDTRACK_MCP_URL="http://127.0.0.1:41872/mcp"',
  'export BUILDTRACK_MCP_TOKEN="<bearer-token>"',
  '',
  'node _tools/bt.mjs --list',
  'node _tools/bt.mjs --help create_budget',
  'node _tools/bt.mjs company_overview \'{}\'',
  '```',
  '',
  'Exits `0` on success and non-zero on HTTP, JSON-RPC, or tool errors (including stale skill-hash refusals).',
  '',
].join('\n');

const SEARCH_MJS = `#!/usr/bin/env node
// Fast local case-insensitive literal substring search across BuildTrack mirror files.
// Standard library only, zero network calls, prints workspace-relative POSIX paths.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ROOTS = ['_shared', '_templates', 'jobs', 'projects', 'contacts'];
const DEFAULT_MAX = 100;

function printUsage(stream) {
  stream.write(
    [
      'Usage: node _tools/search.mjs [flags] <query>',
      '',
      'Flags:',
      '  --skills       Search _shared/skills/',
      '  --templates    Search _templates/',
      '  --jobs         Search jobs/',
      '  --projects     Search projects/ and jobs/*/projects/',
      '  --contacts     Search contacts/',
      '  --max <n>      Maximum matches to print (default 100)',
      '  -h, --help     Show this help',
      '',
    ].join('\\n'),
  );
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function walkMarkdown(absDir, relPrefix, out, seen) {
  if (!existsSync(absDir)) return;
  const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const absPath = join(absDir, entry.name);
    const relPath = relPrefix ? relPrefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) {
      if (!relPrefix && (entry.name === 'work' || entry.name === 'node_modules')) continue;
      walkMarkdown(absPath, relPath, out, seen);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      if (!seen.has(relPath)) {
        seen.add(relPath);
        out.push({ absPath, relPath });
      }
    }
  }
}

function collectProjectRoots() {
  const roots = ['projects'];
  const jobsAbs = join(WORKSPACE_ROOT, 'jobs');
  if (existsSync(jobsAbs) && statSync(jobsAbs).isDirectory()) {
    const entries = readdirSync(jobsAbs, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name));
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const projRel = 'jobs/' + entry.name + '/projects';
      if (existsSync(join(WORKSPACE_ROOT, projRel))) {
        roots.push(projRel);
      }
    }
  }
  return roots;
}

function main() {
  const argv = process.argv.slice(2);
  const scopes = [];
  const queryParts = [];
  let maxMatches = DEFAULT_MAX;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printUsage(process.stdout);
      process.exit(0);
    } else if (arg === '--skills') {
      scopes.push('_shared/skills');
    } else if (arg === '--templates') {
      scopes.push('_templates');
    } else if (arg === '--jobs') {
      scopes.push('jobs');
    } else if (arg === '--projects') {
      for (const r of collectProjectRoots()) scopes.push(r);
    } else if (arg === '--contacts') {
      scopes.push('contacts');
    } else if (arg === '--max') {
      const next = argv[++i];
      const parsed = Number.parseInt(next ?? '', 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        process.stderr.write('Invalid --max value: ' + String(next ?? '') + '\\n');
        process.exit(1);
      }
      maxMatches = parsed;
    } else if (arg === '--') {
      for (let j = i + 1; j < argv.length; j++) queryParts.push(argv[j]);
      break;
    } else if (arg.startsWith('--')) {
      process.stderr.write('Unknown flag: ' + arg + '\\n');
      printUsage(process.stderr);
      process.exit(1);
    } else {
      queryParts.push(arg);
    }
  }

  const query = queryParts.join(' ').trim();
  if (!query) {
    printUsage(process.stderr);
    process.exit(1);
  }

  const needle = query.toLowerCase();
  const roots = scopes.length > 0 ? scopes : DEFAULT_ROOTS;
  const files = [];
  const seen = new Set();
  for (const relRoot of roots) {
    const absRoot = join(WORKSPACE_ROOT, ...relRoot.split('/'));
    walkMarkdown(absRoot, relRoot, files, seen);
  }
  files.sort((a, b) => cmp(a.relPath, b.relPath));

  let printed = 0;
  for (const file of files) {
    if (printed >= maxMatches) break;
    const text = readFileSync(file.absPath, 'utf8');
    const lines = text.split(/\\r?\\n/);
    let matchedInBody = false;
    for (let idx = 0; idx < lines.length; idx++) {
      if (lines[idx].toLowerCase().includes(needle)) {
        matchedInBody = true;
        const snippet = lines[idx].trim().slice(0, 180);
        process.stdout.write(file.relPath + ':' + String(idx + 1) + ': ' + snippet + '\\n');
        printed++;
        if (printed >= maxMatches) break;
      }
    }
    if (!matchedInBody && file.relPath.toLowerCase().includes(needle) && printed < maxMatches) {
      process.stdout.write(file.relPath + ':0: (path match)\\n');
      printed++;
    }
  }
}

main();
`;

const BT_MJS = `#!/usr/bin/env node
// Cross-platform BuildTrack MCP shim for mirrored ICM workspaces.
// Standard library only: reads skill_hash frontmatter from _shared/skills/*/SKILL.md,
// attaches X-BuildTrack-Skill-Hashes, and calls MCP over Streamable HTTP JSON-RPC.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function printUsage(stream) {
  stream.write(
    [
      'Usage:',
      '  node _tools/bt.mjs --list',
      '  node _tools/bt.mjs --help <tool>',
      "  node _tools/bt.mjs <tool> '<json>'",
      '',
      'Environment:',
      '  BUILDTRACK_MCP_URL     MCP endpoint URL (e.g. https://app.buildtrack.run/mcp or http://127.0.0.1:<port>/mcp)',
      '  BUILDTRACK_MCP_TOKEN   Bearer token for the MCP endpoint',
      '  BUILDTRACK_MCP_CONFIG  Optional JSON file containing { url, token } (or mcpUrl/mcpToken)',
      '',
    ].join('\\n'),
  );
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function loadConfig() {
  let url = (process.env.BUILDTRACK_MCP_URL || '').trim();
  let token = (process.env.BUILDTRACK_MCP_TOKEN || '').trim();
  const cfgPath = (process.env.BUILDTRACK_MCP_CONFIG || '').trim();

  if ((!url || !token) && cfgPath && existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(readFileSync(cfgPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        if (!url) {
          const candidateUrl = parsed.url || parsed.mcpUrl || parsed.localMcpUrl || '';
          if (typeof candidateUrl === 'string') url = candidateUrl.trim();
        }
        if (!token) {
          const candidateToken = parsed.token || parsed.mcpToken || parsed.localMcpToken || '';
          if (typeof candidateToken === 'string') token = candidateToken.trim();
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error('Failed to read BUILDTRACK_MCP_CONFIG (' + cfgPath + '): ' + msg);
    }
  }

  if (!url || !token) {
    throw new Error(
      'Missing MCP connection settings. Set BUILDTRACK_MCP_URL and BUILDTRACK_MCP_TOKEN (or BUILDTRACK_MCP_CONFIG).',
    );
  }
  return { url, token };
}

function collectSkillHashes() {
  const skillsDir = join(WORKSPACE_ROOT, '_shared', 'skills');
  if (!existsSync(skillsDir)) return '';
  const pairs = [];
  const entries = readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name));
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const skillPath = join(skillsDir, entry.name, 'SKILL.md');
    if (!existsSync(skillPath)) continue;
    const text = readFileSync(skillPath, 'utf8');
    const fmMatch = text.match(/^---\\r?\\n([\\s\\S]*?)\\r?\\n---\\r?\\n/);
    if (!fmMatch) continue;
    let name = '';
    let hash = '';
    for (const line of fmMatch[1].split(/\\r?\\n/)) {
      const kv = line.match(/^([A-Za-z_][\\w-]*):[ \\t]*(.*)$/);
      if (!kv) continue;
      const key = kv[1];
      const val = kv[2].trim().replace(/^["']|["']$/g, '');
      if (key === 'name') name = val;
      if (key === 'skill_hash') hash = val.toLowerCase();
    }
    if (name && hash) {
      pairs.push([name, hash]);
    }
  }
  pairs.sort((a, b) => cmp(a[0], b[0]));
  return pairs.map((pair) => pair[0] + '=' + pair[1]).join(',');
}

function parseSseMessages(rawText) {
  const messages = [];
  const blocks = rawText.split(/\\r?\\n\\r?\\n/);
  for (const block of blocks) {
    const dataLines = [];
    for (const line of block.split(/\\r?\\n/)) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join('\\n').trim();
    if (!payload) continue;
    try {
      const parsed = JSON.parse(payload);
      if (Array.isArray(parsed)) {
        for (const item of parsed) messages.push(item);
      } else {
        messages.push(parsed);
      }
    } catch {
      // ignore non-JSON keepalive or comment frames
    }
  }
  return messages;
}

async function decodeRpcResponse(res, expectedId) {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const bodyText = await res.text();
  if (!res.ok) {
    throw new Error('MCP HTTP ' + String(res.status) + ': ' + (bodyText.trim() || res.statusText));
  }
  if (!bodyText.trim()) return null;

  let messages = [];
  if (contentType.includes('text/event-stream')) {
    messages = parseSseMessages(bodyText);
  } else {
    const parsed = JSON.parse(bodyText);
    messages = Array.isArray(parsed) ? parsed : [parsed];
  }

  if (expectedId === undefined) return messages[0] ?? null;
  const matched = messages.find((m) => m && typeof m === 'object' && m.id === expectedId);
  if (!matched) {
    throw new Error('MCP server returned no JSON-RPC response for id ' + String(expectedId) + '.');
  }
  return matched;
}

function createRpcClient(url, token, skillHashHeader) {
  let sessionId = '';
  let nextId = 1;

  function buildHeaders() {
    const headers = {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (skillHashHeader) headers['x-buildtrack-skill-hashes'] = skillHashHeader;
    if (sessionId) headers['mcp-session-id'] = sessionId;
    return headers;
  }

  async function request(method, params) {
    const id = nextId++;
    const res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    const msg = await decodeRpcResponse(res, id);
    if (msg && msg.error) {
      const detail = msg.error.message || JSON.stringify(msg.error);
      throw new Error('MCP RPC error: ' + detail);
    }
    return msg ? msg.result : null;
  }

  async function notify(method, params) {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', method, params: params ?? {} }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    if (res.body) {
      try {
        await res.text();
      } catch {
        // ignore body drain errors for notifications
      }
    }
  }

  async function initialize() {
    await request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'buildtrack-mirror-bt', version: '1.0.0' },
    });
    await notify('notifications/initialized', {});
  }

  return { initialize, request };
}

function formatToolText(result) {
  if (!result || typeof result !== 'object') return '';
  if (Array.isArray(result.content)) {
    const texts = result.content
      .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
      .map((item) => item.text);
    if (texts.length > 0) return texts.join('\\n');
  }
  if (result.structuredContent !== undefined) {
    return JSON.stringify(result.structuredContent, null, 2);
  }
  return JSON.stringify(result, null, 2);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || ((argv[0] === '--help' || argv[0] === '-h') && argv.length === 1)) {
    printUsage(process.stdout);
    process.exit(0);
  }

  const { url, token } = loadConfig();
  const skillHashHeader = collectSkillHashes();
  const client = createRpcClient(url, token, skillHashHeader);
  await client.initialize();

  if (argv[0] === '--list') {
    const res = await client.request('tools/list', {});
    const tools = Array.isArray(res && res.tools) ? [...res.tools].sort((a, b) => cmp(a.name, b.name)) : [];
    for (const tool of tools) {
      const title = tool.title ? ' — ' + tool.title : '';
      process.stdout.write(tool.name + title + '\\n');
    }
    return;
  }

  if (argv[0] === '--help' || argv[0] === '-h') {
    const toolName = argv[1];
    const res = await client.request('tools/list', {});
    const tools = Array.isArray(res && res.tools) ? res.tools : [];
    const found = tools.find((t) => t.name === toolName);
    if (!found) {
      throw new Error('Unknown tool "' + toolName + '". Run --list to see available tools.');
    }
    process.stdout.write(found.name + (found.title ? ' — ' + found.title : '') + '\\n');
    if (found.description) process.stdout.write(found.description + '\\n');
    if (found.inputSchema) {
      process.stdout.write(JSON.stringify(found.inputSchema, null, 2) + '\\n');
    }
    return;
  }

  const toolName = argv[0];
  let toolArgs = {};
  if (argv.length > 1) {
    const rawJson = argv.slice(1).join(' ');
    try {
      toolArgs = JSON.parse(rawJson);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error('Tool arguments must be valid JSON: ' + msg);
    }
    if (!toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) {
      throw new Error('Tool arguments must be a JSON object.');
    }
  }

  const callResult = await client.request('tools/call', { name: toolName, arguments: toolArgs });
  if (callResult && callResult.isError) {
    const errText = formatToolText(callResult) || 'Tool call failed.';
    process.stderr.write(errText + '\\n');
    process.exit(1);
  }
  if (callResult && callResult.structuredContent !== undefined) {
    process.stdout.write(JSON.stringify(callResult.structuredContent, null, 2) + '\\n');
  } else {
    process.stdout.write(formatToolText(callResult) + '\\n');
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(msg + '\\n');
  process.exit(1);
});
`;

/** Renders the read-only `_tools/` scripts and README for the BuildTrack mirror workspace. */
export function renderMirrorTools(): Map<string, string> {
  return new Map<string, string>([
    ['_tools/README.md', README_MD],
    ['_tools/bt.mjs', BT_MJS],
    ['_tools/search.mjs', SEARCH_MJS],
  ]);
}
