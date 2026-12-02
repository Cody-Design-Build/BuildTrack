// Safe, manifest-tracked sync of company-governed BuildTrack skills into ~/.agents/skills/.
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
  const root = resolve(skillsDir);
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
