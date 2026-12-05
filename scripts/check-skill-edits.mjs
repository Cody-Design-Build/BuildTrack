#!/usr/bin/env node
// Guards built-in skills (src/skills.ts, src/plugins/authoring.ts, and `skills:` blocks in
// src/plugins/*/base.ts) against accidental edits or auto-merge by coding agents.
//
// Usage:
//   node scripts/check-skill-edits.mjs [base-ref]
//   node scripts/check-skill-edits.mjs --base origin/main
//   node scripts/check-skill-edits.mjs --allow-skill-edits
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
let allowSkillEdits = false;
let base = 'origin/main';

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--allow-skill-edits') {
    allowSkillEdits = true;
  } else if (a === '--base' && args[i + 1]) {
    base = args[++i];
  } else if (!a.startsWith('-')) {
    base = a;
  }
}

if (allowSkillEdits) {
  console.log('✓ Built-in skill edits explicitly allowed (--allow-skill-edits).');
  process.exit(0);
}

const WHOLE_FILES = new Set(['src/skills.ts', 'src/plugins/authoring.ts']);
const PLUGIN_BASE_RE = /^src\/plugins\/[^/]+\/base\.ts$/;

function git(gitArgs) {
  return execFileSync('git', gitArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function readAtRef(ref, file) {
  try {
    return git(['show', `${ref}:${file}`]);
  } catch {
    return '';
  }
}

/**
 * Finds 1-based inclusive [startLine, endLine] spans of `skills: [...]` properties in a TS file,
 * ignoring brackets inside comments, string literals, and template literals.
 */
function findSkillsSpans(source) {
  if (!source) return [];
  const spans = [];
  let line = 1;
  let i = 0;
  const n = source.length;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < n; k++, i++) {
      if (source[i] === '\n') line++;
    }
  };

  const skipString = (quote) => {
    advance(); // opening quote
    while (i < n) {
      if (source[i] === '\\') {
        advance(2);
        continue;
      }
      if (quote === '`' && source[i] === '$' && source[i + 1] === '{') {
        advance(2);
        let depth = 1;
        while (i < n && depth > 0) {
          if (source[i] === "'" || source[i] === '"' || source[i] === '`') skipString(source[i]);
          else if (source[i] === '/' && source[i + 1] === '/') skipLineComment();
          else if (source[i] === '/' && source[i + 1] === '*') skipBlockComment();
          else {
            if (source[i] === '{') depth++;
            else if (source[i] === '}') depth--;
            advance();
          }
        }
        continue;
      }
      if (source[i] === quote) {
        advance();
        return;
      }
      advance();
    }
  };

  const skipLineComment = () => {
    while (i < n && source[i] !== '\n') advance();
  };

  const skipBlockComment = () => {
    advance(2);
    while (i < n && !(source[i] === '*' && source[i + 1] === '/')) advance();
    if (i < n) advance(2);
  };

  while (i < n) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      skipString(ch);
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      skipLineComment();
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      skipBlockComment();
      continue;
    }

    // Match property `skills:` followed by `[`
    if (
      source.startsWith('skills', i) &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(source[i - 1])) &&
      !/[A-Za-z0-9_$]/.test(source[i + 6] ?? '')
    ) {
      let j = i + 6;
      while (j < n && /\s/.test(source[j])) j++;
      if (source[j] === ':') {
        j++;
        while (j < n && /\s/.test(source[j])) j++;
        if (source[j] === '[') {
          const startLine = line;
          advance(j - i + 1); // move past `[`
          let depth = 1;
          while (i < n && depth > 0) {
            const c = source[i];
            if (c === "'" || c === '"' || c === '`') skipString(c);
            else if (c === '/' && source[i + 1] === '/') skipLineComment();
            else if (c === '/' && source[i + 1] === '*') skipBlockComment();
            else {
              if (c === '[') depth++;
              else if (c === ']') depth--;
              advance();
            }
          }
          spans.push([startLine, line]);
          continue;
        }
      }
    }

    advance();
  }
  return spans;
}

function overlaps(rangeStart, rangeCount, spans) {
  if (!spans.length) return false;
  const start = rangeStart;
  const end = rangeCount === 0 ? rangeStart : rangeStart + rangeCount - 1;
  return spans.some(([s, e]) => start <= e && end >= s);
}

let diff = '';
try {
  diff = git([
    'diff',
    '--unified=0',
    `${base}...HEAD`,
    '--',
    'src/skills.ts',
    'src/plugins/authoring.ts',
    ':(glob)src/plugins/*/base.ts',
  ]);
} catch (err) {
  console.error(`Error running git diff against "${base}": ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

const fileHunks = new Map();
let currentFile = null;

for (const rawLine of diff.split('\n')) {
  const diffHeader = rawLine.match(/^diff --git a\/(.+) b\/(.+)$/);
  if (diffHeader) {
    currentFile = diffHeader[2];
    if (!fileHunks.has(currentFile)) fileHunks.set(currentFile, []);
    continue;
  }
  const hunk = rawLine.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
  if (hunk && currentFile) {
    fileHunks.get(currentFile).push({
      oldStart: Number(hunk[1]),
      oldCount: hunk[2] === undefined ? 1 : Number(hunk[2]),
      newStart: Number(hunk[3]),
      newCount: hunk[4] === undefined ? 1 : Number(hunk[4]),
    });
  }
}

const flagged = [];

for (const [file, hunks] of fileHunks) {
  if (!hunks.length) continue;
  if (WHOLE_FILES.has(file)) {
    flagged.push(file);
    continue;
  }
  if (PLUGIN_BASE_RE.test(file)) {
    const oldSpans = findSkillsSpans(readAtRef(base, file));
    const newSpans = findSkillsSpans(readAtRef('HEAD', file));
    const touchesSkills = hunks.some(
      (h) => overlaps(h.oldStart, h.oldCount, oldSpans) || overlaps(h.newStart, h.newCount, newSpans),
    );
    if (touchesSkills) flagged.push(`${file} (skills: definition)`);
  }
}

if (flagged.length) {
  console.error('✗ Built-in skill edits detected:');
  for (const f of flagged) console.error(`  - ${f}`);
  console.error('');
  console.error('Built-in skills shape every connected agent across every company (see AGENTS.md).');
  console.error('Do NOT auto-merge PRs that modify built-in skills; request explicit owner review,');
  console.error('or re-run with --allow-skill-edits when intentionally verifying a reviewed skill edit.');
  process.exit(1);
}

console.log(`✓ No built-in skill edits detected (base: ${base}).`);
