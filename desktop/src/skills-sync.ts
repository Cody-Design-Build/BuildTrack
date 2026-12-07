// Safe, manifest-tracked sync of company-governed BuildTrack skills into local agent skill folders.
// Only creates, updates, and removes skill folders tracked in .buildtrack-managed.json —
// never overwrites or deletes a user's personal skills.
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Db } from '../../src/data';
import { skillContentHash } from '../../src/mirror/render';
import type { PluginBase } from '../../src/plugins/sdk';
import { agentSkills, skillMarkdown, type Skill } from '../../src/skills';

export const SKILLS_MANIFEST_FILE = '.buildtrack-managed.json';
export const SKILLS_MANAGED_BY = 'buildtrack-companion';
const MANAGED_MARKER = 'managed-by: buildtrack-companion';

export interface SkillFolderPreset {
  id: string;
  label: string;
  agents: string;
  path: string;
}

export interface SyncedSkillEntry {
  name: string;
  dirName: string;
  hash: string;
  path: string;
}

export interface SkillsSyncResult {
  skillsDir: string;
  written: number;
  unchanged: number;
  removed: number;
  skippedConflicts: string[];
  skills: SyncedSkillEntry[];
}

export interface MultiDirSkillsSyncResult extends SkillsSyncResult {
  skillsDirs: string[];
  targets: SkillsSyncResult[];
}

interface ManagedManifest {
  v: 1;
  managedBy: string;
  companyName: string;
  updatedAt: string;
  skills: Record<string, { name: string; hash: string }>;
}

export function defaultSkillsDir(): string {
  return join(homedir(), '.agents', 'skills');
}

export function defaultSkillFolderPresets(home = homedir()): SkillFolderPreset[] {
  return [
    {
      id: 'agents',
      label: 'Shared agents standard',
      agents: 'Codex, Antigravity, OpenCode',
      path: join(home, '.agents', 'skills'),
    },
    {
      id: 'claude',
      label: 'Claude Code',
      agents: 'Claude Code',
      path: join(home, '.claude', 'skills'),
    },
    {
      id: 'hermes',
      label: 'Hermes',
      agents: 'Hermes Agent',
      path: join(home, '.hermes', 'skills'),
    },
  ];
}

export function expandHomeDir(raw: string, home = homedir()): string {
  const trimmed = raw.trim();
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(home, trimmed.slice(2));
  }
  return trimmed;
}

export function normalizeSkillsDirs(dirs: readonly string[], home = homedir()): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of dirs) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const abs = resolve(expandHomeDir(trimmed, home));
    if (seen.has(abs)) continue;
    seen.add(abs);
    normalized.push(abs);
  }
  return normalized;
}

export function skillFolderName(skillName: string): string {
  const safe = skillName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!safe) return 'buildtrack-skill';
  return safe.startsWith('buildtrack-') ? safe : `buildtrack-${safe}`;
}

function renderManagedSkillFile(skill: Skill, companyName: string): { content: string; hash: string } {
  const canonical = skillMarkdown(skill);
  const hash = skillContentHash(canonical);
  const body = skill.body.trim();
  const yamlDesc = JSON.stringify(skill.description);
  const yamlCompany = JSON.stringify(companyName || 'BuildTrack');
  const content = [
    '---',
    `name: ${skill.name}`,
    `description: ${yamlDesc}`,
    `hash: ${hash}`,
    `company: ${yamlCompany}`,
    MANAGED_MARKER,
    '---',
    '',
    body,
    '',
  ].join('\n');
  return { content, hash };
}

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(tmpPath, content, 'utf8');
    renameSync(tmpPath, targetPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function readManifest(skillsDir: string): ManagedManifest | null {
  const manifestPath = join(skillsDir, SKILLS_MANIFEST_FILE);
  if (!existsSync(manifestPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as Partial<ManagedManifest>;
    if (raw && raw.managedBy === SKILLS_MANAGED_BY && raw.skills && typeof raw.skills === 'object') {
      return {
        v: 1,
        managedBy: SKILLS_MANAGED_BY,
        companyName: typeof raw.companyName === 'string' ? raw.companyName : '',
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
        skills: raw.skills as Record<string, { name: string; hash: string }>,
      };
    }
  } catch {
    /* ignore corrupt manifest */
  }
  return null;
}

export function hasExistingManagedSkills(skillsDir: string): boolean {
  return readManifest(resolve(expandHomeDir(skillsDir))) !== null;
}

export function resolveDefaultSkillsSyncEnabled(opts: {
  storedEnabled: string | null;
  storedSkillsDir: string | null;
  storedSkillsDirs: string | null;
  defaultDir?: string;
}): boolean {
  if (opts.storedEnabled === '1') return true;
  if (opts.storedEnabled === '0') return false;
  if (opts.storedSkillsDirs !== null && opts.storedSkillsDirs.trim().length > 0) return true;
  if (opts.storedSkillsDir !== null && opts.storedSkillsDir.trim().length > 0) return true;
  return hasExistingManagedSkills(opts.defaultDir ?? defaultSkillsDir());
}

function isOwnedByBuildTrack(skillDirPath: string): boolean {
  const mdPath = join(skillDirPath, 'SKILL.md');
  if (!existsSync(mdPath)) return false;
  try {
    const head = readFileSync(mdPath, 'utf8').slice(0, 512);
    return head.includes(MANAGED_MARKER);
  } catch {
    return false;
  }
}

/**
 * Syncs the company's active BuildTrack skills into `skillsDir` (default `~/.agents/skills/`).
 * Never overwrites or removes any folder not owned by BuildTrack.
 */
export function syncCompanySkillsToDir(
  skillsDir: string,
  db: Db,
  activePlugins: readonly PluginBase[],
): SkillsSyncResult {
  const root = resolve(expandHomeDir(skillsDir));
  mkdirSync(root, { recursive: true });

  const prev = readManifest(root);
  const prevSkills = prev?.skills ?? {};
  const active = agentSkills(db, activePlugins);

  const nextSkills: Record<string, { name: string; hash: string }> = {};
  const synced: SyncedSkillEntry[] = [];
  const skippedConflicts: string[] = [];
  let written = 0;
  let unchanged = 0;
  let removed = 0;

  for (const skill of active) {
    const dirName = skillFolderName(skill.name);
    const dirPath = join(root, dirName);
    const mdPath = join(dirPath, 'SKILL.md');
    const { content, hash } = renderManagedSkillFile(skill, db.companyName);

    const previouslyManaged = Object.prototype.hasOwnProperty.call(prevSkills, dirName);
    if (existsSync(dirPath) && !previouslyManaged && !isOwnedByBuildTrack(dirPath)) {
      skippedConflicts.push(dirName);
      continue;
    }

    nextSkills[dirName] = { name: skill.name, hash };
    synced.push({ name: skill.name, dirName, hash, path: mdPath });

    if (previouslyManaged && prevSkills[dirName]?.hash === hash && existsSync(mdPath)) {
      unchanged++;
      continue;
    }

    atomicWrite(mdPath, content);
    written++;
  }

  for (const prevDirName of Object.keys(prevSkills)) {
    if (Object.prototype.hasOwnProperty.call(nextSkills, prevDirName)) continue;
    const dirPath = join(root, prevDirName);
    if (existsSync(dirPath) && isOwnedByBuildTrack(dirPath)) {
      rmSync(dirPath, { recursive: true, force: true });
      removed++;
    }
  }

  const manifest: ManagedManifest = {
    v: 1,
    managedBy: SKILLS_MANAGED_BY,
    companyName: db.companyName || 'BuildTrack',
    updatedAt: new Date().toISOString(),
    skills: nextSkills,
  };
  if (written > 0 || removed > 0 || !prev) {
    atomicWrite(join(root, SKILLS_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  }

  return {
    skillsDir: root,
    written,
    unchanged,
    removed,
    skippedConflicts,
    skills: synced.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/**
 * Syncs the company's active BuildTrack skills across multiple normalized local agent skill folders.
 * Never overwrites or removes any folder not owned by BuildTrack in any target directory.
 */
export function syncCompanySkillsToDirs(
  skillsDirs: readonly string[],
  db: Db,
  activePlugins: readonly PluginBase[],
): MultiDirSkillsSyncResult {
  const normalizedDirs = normalizeSkillsDirs(skillsDirs);
  const targets: SkillsSyncResult[] = [];
  let written = 0;
  let unchanged = 0;
  let removed = 0;
  const conflictSet = new Set<string>();

  for (const dir of normalizedDirs) {
    const res = syncCompanySkillsToDir(dir, db, activePlugins);
    targets.push(res);
    written += res.written;
    unchanged += res.unchanged;
    removed += res.removed;
    for (const conflict of res.skippedConflicts) {
      conflictSet.add(conflict);
    }
  }

  return {
    skillsDir: normalizedDirs[0] ?? defaultSkillsDir(),
    skillsDirs: normalizedDirs,
    written,
    unchanged,
    removed,
    skippedConflicts: Array.from(conflictSet),
    skills: targets[0]?.skills ?? [],
    targets,
  };
}
