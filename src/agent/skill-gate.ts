// Session-scoped skill enforcement for MCP servers: hard refusal, once per session per skill
// content hash. Pure TypeScript (no React, no browser APIs); Node's node:crypto hashes the
// rendered SKILL.md markdown.
import { createHash } from 'node:crypto';

/** First 16 lowercase hex chars of SHA-256 over the UTF-8 SKILL.md markdown. */
export function skillContentHash(markdown: string): string {
  return createHash('sha256').update(markdown, 'utf8').digest('hex').slice(0, 16);
}

/** Default write tools that require reading a company skill before mutating data. */
export const DEFAULT_GATED_TOOLS: Record<string, string> = {
  create_project: 'managing-projects',
  update_project: 'managing-projects',
  link_to_project: 'managing-projects',
  unlink_from_project: 'managing-projects',
  create_task: 'managing-projects',
  update_task: 'managing-projects',
  add_note: 'keeping-context',
  update_about: 'keeping-context',
  create_budget: 'proposals-and-change-orders',
  create_invoice: 'progress-billing',
  create_bill: 'vendor-bills',
  propose_triage: 'triaging-email',
};

export interface SkillGate {
  /** Skill required before calling `toolName`, or undefined when the tool is not gated. */
  requiredSkill(toolName: string): string | undefined;
  /** Records that `sessionId` has read `skillName` at content hash `hash`. */
  markRead(sessionId: string, skillName: string, hash: string): void;
  /**
   * Unlocks `skillName` for `sessionId` when `hash` matches `liveHash` (e.g. from a synced local
   * SKILL.md). Returns '' on success, or an actionable error reason when the hash does not match.
   */
  acknowledge(sessionId: string, skillName: string, hash: string, liveHash: string): string;
  /**
   * Returns '' when `sessionId` may call `toolName` (ungated, skill inactive/uninstalled, or
   * already read at its current content hash), or an actionable refusal naming the skill,
   * `skill://<name>/SKILL.md`, and `read_skill`.
   */
  whyNotCall(
    sessionId: string,
    toolName: string,
    liveSkillHash: (skillName: string) => string | undefined,
  ): string;
  /** Drops all recorded skill reads for `sessionId`. */
  clearSession(sessionId: string): void;
}

const normalizeHash = (hash: string) => hash.trim().toLowerCase();

export function createSkillGate(
  gatedTools: Record<string, string> = DEFAULT_GATED_TOOLS,
): SkillGate {
  const rules = new Map<string, string>(Object.entries(gatedTools));
  const sessions = new Map<string, Map<string, string>>();

  const markRead = (sessionId: string, skillName: string, hash: string): void => {
    const normalized = normalizeHash(hash);
    if (!normalized) return;
    let read = sessions.get(sessionId);
    if (!read) {
      read = new Map<string, string>();
      sessions.set(sessionId, read);
    }
    read.set(skillName, normalized);
  };

  return {
    requiredSkill(toolName: string): string | undefined {
      return rules.get(toolName);
    },

    markRead,

    acknowledge(sessionId: string, skillName: string, hash: string, liveHash: string): string {
      const expected = normalizeHash(liveHash);
      const given = normalizeHash(hash);
      if (!expected) {
        return `Skill "${skillName}" is not active for this company.`;
      }
      if (!given || given !== expected) {
        return `Skill "${skillName}" hash "${hash}" does not match the live company skill (it may have been edited since disk sync). Read skill://${skillName}/SKILL.md or call read_skill({ name: "${skillName}" }) for the current version.`;
      }
      markRead(sessionId, skillName, expected);
      return '';
    },

    whyNotCall(
      sessionId: string,
      toolName: string,
      liveSkillHash: (skillName: string) => string | undefined,
    ): string {
      const skillName = rules.get(toolName);
      if (!skillName) return '';
      const rawLive = liveSkillHash(skillName);
      if (!rawLive) return '';
      const liveHash = normalizeHash(rawLive);
      if (!liveHash) return '';
      const seenHash = sessions.get(sessionId)?.get(skillName);
      if (seenHash === liveHash) return '';
      if (seenHash) {
        return `Skill "${skillName}" changed since you last read it in this session. Re-read skill://${skillName}/SKILL.md or call read_skill({ name: "${skillName}" }) before calling ${toolName}.`;
      }
      return `Read the "${skillName}" skill before calling ${toolName}: read skill://${skillName}/SKILL.md, call read_skill({ name: "${skillName}" }), or call ack_skill({ name: "${skillName}", hash }) with the content hash from your synced SKILL.md.`;
    },

    clearSession(sessionId: string): void {
      sessions.delete(sessionId);
    },
  };
}
