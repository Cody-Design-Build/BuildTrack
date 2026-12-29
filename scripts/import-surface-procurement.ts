// Generic read-only CDB Surface -> BuildTrack procurement importer CLI.
// Run via: node scripts/import-surface-procurement.mjs --help
// Never writes to Surface or live BuildTrack Supabase: merges onto a local BuildTrack backup JSON for preview.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readBackup } from '../src/seed';
import {
  formatSurfaceImportAudit,
  importSurfaceProcurement,
  type SurfaceImportSource,
} from '../src/plugins/procurement/surface-import';
import type { ProcurementDb } from '../src/plugins/procurement/types';

function usage(): string {
  return `Usage:
  node scripts/import-surface-procurement.mjs \\
    --input <surface-export.json> \\
    --backup <buildtrack-backup.json> \\
    --job-id <buildtrack-job-id> \\
    --out <output-backup.json> \\
    [--project-id <buildtrack-project-id>] \\
    [--surface-job-id <surface-job-id>] \\
    [--audit <audit-report.md>] \\
    [--today <yyyy-mm-dd>]

Input JSON formats supported:
  1. Key-mapped export:  { "selections": [...], "orders": [...] }
  2. Raw Surface dump:   { "types": [...], "records": [...] }

Strictly read-only: never modifies Surface or live BuildTrack Supabase.
Validates the merged backup through BuildTrack's readBackup() before writing.`;
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      out.help = '1';
      continue;
    }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error(`Missing value for --${key}`);
      out[key] = val;
      i += 1;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(usage());
  process.exit(0);
}

for (const req of ['input', 'backup', 'job-id', 'out']) {
  if (!args[req]) {
    console.error(`Missing required flag --${req}\n\n${usage()}`);
    process.exit(1);
  }
}

const inputPath = resolve(args.input);
const backupPath = resolve(args.backup);
const outPath = resolve(args.out);
const auditPath = args.audit ? resolve(args.audit) : '';

const rawBackup = readFileSync(backupPath, 'utf8');
const baseDb = readBackup(rawBackup) as ProcurementDb;

const rawSource = JSON.parse(readFileSync(inputPath, 'utf8')) as SurfaceImportSource;
const result = importSurfaceProcurement(baseDb, rawSource, {
  targetJobId: args['job-id'],
  targetProjectId: args['project-id'],
  surfaceJobId: args['surface-job-id'],
  today: args.today,
});

// Round-trip validate through readBackup() before writing
const serialized = JSON.stringify(result.db, null, 2);
readBackup(serialized);

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, serialized, 'utf8');

const auditMd = formatSurfaceImportAudit(result);
if (auditPath) {
  mkdirSync(dirname(auditPath), { recursive: true });
  writeFileSync(auditPath, auditMd, 'utf8');
}

console.log(
  `Imported ${result.audit.selectionsImported} selections and ${result.audit.ordersImported} orders onto "${result.audit.targetJobName}" (${result.audit.targetJobId}).`,
);
console.log(
  `Linked pairs: ${result.audit.linkedPairs} · At risk: ${result.audit.atRiskItems.length} · Supplier matches: ${result.audit.supplierMatches.length} (${result.audit.supplierUnmatched.length} text fallbacks).`,
);
console.log(`Wrote validated backup: ${outPath}`);
if (auditPath) console.log(`Wrote audit report:     ${auditPath}`);
