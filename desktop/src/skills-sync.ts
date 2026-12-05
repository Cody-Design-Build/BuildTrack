// Safe, manifest-tracked sync of company-governed BuildTrack skills into ~/.agents/skills/.
// Only creates, updates, and removes skill folders tracked in .buildtrack-managed.json —
// never overwrites, chmods, or deletes a user's personal skills.
// Managed SKILL.md files are written OS read-only (0o444) and auto-healed if modified on disk.
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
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
const READ_ONLY_MODE = 0o444;
const WRITABLE_MODE = 0o644;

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
  healed: number;
  healedSkills: string[];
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

const errCode = (e: unknown) => (e as NodeJS.ErrnoException).code;

function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function makeWritableIfExists(filePath: string): void {
  try {
    chmodSync(filePath, WRITABLE_MODE);
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err;
  }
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

function atomicWrite(targetPath: string, content: string, readOnly = false): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(tmpPath, content, 'utf8');
    if (readOnly) chmodSync(tmpPath, READ_ONLY_MODE);
    makeWritableIfExists(targetPath);
    renameSync(tmpPath, targetPath);
    if (readOnly) chmodSync(targetPath, READ_ONLY_MODE);
  } catch (err) {
    makeWritableIfExists(tmpPath);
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
 * Managed SKILL.md files are written OS read-only (0o444) and auto-healed on drift.
 * Never overwrites, chmods, or removes any folder not owned by BuildTrack.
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
  const active = agentSkills(db, [...activePlugins]);
  const companyName = db.companyName || 'BuildTrack';
  const sameCompany = prev?.companyName === companyName;

  const nextSkills: Record<string, { name: string; hash: string }> = {};
  const synced: SyncedSkillEntry[] = [];
  const skippedConflicts: string[] = [];
  const healedSkills: string[] = [];
  let written = 0;
  let unchanged = 0;
  let removed = 0;
  let healed = 0;

  for (const skill of active) {
    const dirName = skillFolderName(skill.name);
    const dirPath = join(root, dirName);
    const mdPath = join(dirPath, 'SKILL.md');
    const { content, hash } = renderManagedSkillFile(skill, db.companyName);
    const expectedDiskHash = sha256Hex(content);

    const previouslyManaged = Object.prototype.hasOwnProperty.call(prevSkills, dirName);
    if (existsSync(dirPath) && !previouslyManaged && !isOwnedByBuildTrack(dirPath)) {
      skippedConflicts.push(dirName);
      continue;
    }

    nextSkills[dirName] = { name: skill.name, hash };
    synced.push({ name: skill.name, dirName, hash, path: mdPath });

    if (previouslyManaged && sameCompany && prevSkills[dirName]?.hash === hash && existsSync(mdPath)) {
      const diskHash = sha256Hex(readFileSync(mdPath));
      if (diskHash !== expectedDiskHash) {
        atomicWrite(mdPath, content, true);
        healed++;
        healedSkills.push(skill.name);
      } else {
        if ((statSync(mdPath).mode & 0o222) !== 0) {
          chmodSync(mdPath, READ_ONLY_MODE);
        }
        unchanged++;
      }
      continue;
    }

    atomicWrite(mdPath, content, true);
    written++;
  }

  for (const prevDirName of Object.keys(prevSkills)) {
    if (Object.prototype.hasOwnProperty.call(nextSkills, prevDirName)) continue;
    const dirPath = join(root, prevDirName);
    if (existsSync(dirPath) && isOwnedByBuildTrack(dirPath)) {
      makeWritableIfExists(join(dirPath, 'SKILL.md'));
      rmSync(dirPath, { recursive: true, force: true });
      removed++;
    }
  }

  const manifest: ManagedManifest = {
    v: 1,
    managedBy: SKILLS_MANAGED_BY,
    companyName,
    updatedAt: new Date().toISOString(),
    skills: nextSkills,
  };
  if (written > 0 || removed > 0 || !prev) {
    atomicWrite(join(root, SKILLS_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, false);
  }

  return {
    skillsDir: root,
    written,
    unchanged,
    removed,
    healed,
    healedSkills: healedSkills.sort((a, b) => a.localeCompare(b)),
    skippedConflicts,
    skills: synced.sort((a, b) => a.name.localeCompare(b.name)),
  };
}
