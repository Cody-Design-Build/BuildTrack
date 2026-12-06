#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import ts from 'typescript';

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

function propNameText(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return '';
}

function findSkillsInfo(source, filePath) {
  if (!source) return { spans: [], importedFiles: new Set() };
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  const localDecls = new Map();
  const localImports = new Map();

  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          localDecls.set(decl.name.text, { node: stmt, init: decl.initializer });
        }
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      localDecls.set(stmt.name.text, { node: stmt, init: stmt });
    } else if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      if (!spec.startsWith('.')) continue;
      const clause = stmt.importClause;
      if (!clause) continue;
      if (clause.name) localImports.set(clause.name.text, spec);
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          localImports.set(clause.namedBindings.name.text, spec);
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            localImports.set(el.name.text, spec);
          }
        }
      }
    }
  }

  const spanOf = (node) => {
    const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
    return [start, end];
  };

  const spans = [];
  const importedModules = new Set();
  const visitedDecls = new Set();

  const collectRefs = (node) => {
    if (!node) return;
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const isNonRef =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node);
      if (!isNonRef) {
        const decl = localDecls.get(node.text);
        if (decl && !visitedDecls.has(node.text)) {
          visitedDecls.add(node.text);
          spans.push(spanOf(decl.node));
          collectRefs(decl.init);
        } else if (localImports.has(node.text)) {
          importedModules.add(localImports.get(node.text));
        }
      }
      return;
    }
    ts.forEachChild(node, collectRefs);
  };

  const visit = (node) => {
    if (ts.isPropertyAssignment(node) && propNameText(node.name) === 'skills') {
      spans.push(spanOf(node));
      collectRefs(node.initializer);
    } else if (ts.isShorthandPropertyAssignment(node) && node.name.text === 'skills') {
      spans.push(spanOf(node));
      collectRefs(node.name);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  const baseDir = posix.dirname(filePath);
  const importedFiles = new Set();
  for (const spec of importedModules) {
    const resolved = posix.normalize(posix.join(baseDir, spec));
    if (resolved.endsWith('.ts') || resolved.endsWith('.tsx')) {
      importedFiles.add(resolved);
    } else {
      importedFiles.add(`${resolved}.ts`);
      importedFiles.add(`${resolved}.tsx`);
      importedFiles.add(`${resolved}/index.ts`);
    }
  }

  return { spans, importedFiles };
}

function overlaps(rangeStart, rangeCount, spans) {
  if (!spans.length) return false;
  if (rangeCount === 0) {
    return spans.some(([s, e]) => s <= rangeStart && rangeStart < e);
  }
  const start = rangeStart;
  const end = rangeStart + rangeCount - 1;
  return spans.some(([s, e]) => start <= e && end >= s);
}

let diff = '';
let mergeBase = base;
try {
  mergeBase = git(['merge-base', base, 'HEAD']).trim() || base;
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
const flaggedSet = new Set();

for (const [file, hunks] of fileHunks) {
  if (!hunks.length) continue;
  if (WHOLE_FILES.has(file)) {
    flagged.push(file);
    flaggedSet.add(file);
    continue;
  }
  if (PLUGIN_BASE_RE.test(file)) {
    const oldInfo = findSkillsInfo(readAtRef(mergeBase, file), file);
    const newInfo = findSkillsInfo(readAtRef('HEAD', file), file);
    const touchesSkills = hunks.some(
      (h) => overlaps(h.oldStart, h.oldCount, oldInfo.spans) || overlaps(h.newStart, h.newCount, newInfo.spans),
    );
    if (touchesSkills) {
      const label = `${file} (skills: definition)`;
      flagged.push(label);
      flaggedSet.add(label);
    }
  }
}

const changedPluginFiles = new Set(
  git(['diff', '--name-only', `${base}...HEAD`, '--', ':(glob)src/plugins/**'])
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean),
);
if (changedPluginFiles.size > 0) {
  const baseFiles = git(['ls-files', ':(glob)src/plugins/*/base.ts'])
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const baseFile of baseFiles) {
    for (const ref of [mergeBase, 'HEAD']) {
      const { importedFiles } = findSkillsInfo(readAtRef(ref, baseFile), baseFile);
      for (const imp of importedFiles) {
        if (changedPluginFiles.has(imp)) {
          const label = `${imp} (imported by ${baseFile} skills)`;
          if (!flaggedSet.has(label)) {
            flagged.push(label);
            flaggedSet.add(label);
          }
        }
      }
    }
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
