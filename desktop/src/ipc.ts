import { isAbsolute, normalize } from 'node:path';
import {
  DESKTOP_CHANNELS,
  type DesktopBridge,
  type DesktopStatus,
  type LinkThreadInput,
  type ListThreadsOptions,
  type ListTriageOptions,
  type LocalMailMessage,
  type LocalMailThread,
  type LocalTriageItem,
  type SendReplyInput,
  type SendReplyResult,
  type TriageResolution,
  type TriageStatus,
} from '../../src/desktop';
import type { LocalDb } from './db';

export { DESKTOP_CHANNELS };

const MAX_LIST_LIMIT = 500;
const WORKSPACE_PATH_KEY = 'workspacePath';
const VALID_TRIAGE_STATUSES = new Set<string>(['pending', 'approved', 'dismissed']);
const VALID_TRIAGE_RESOLUTIONS = new Set<string>(['approved', 'dismissed']);

export class IpcValidationError extends Error {
  readonly code = 'IPC_VALIDATION_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'IpcValidationError';
  }
}

export type SendReplyHandler = (input: SendReplyInput) => Promise<SendReplyResult>;

export interface DesktopRuntimeInfo {
  version: string;
  dbPath: string;
  platform?: string;
  onSendReply?: SendReplyHandler;
}

export interface CreateIpcOptions {
  onSendReply?: SendReplyHandler;
}

export function isAllowedExternalUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new IpcValidationError(`${label} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new IpcValidationError(`${label} must not be empty`);
  }
  if (trimmed.includes('\0')) {
    throw new IpcValidationError(`${label} must not contain NUL bytes`);
  }
  return trimmed;
}

function assertPlainObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new IpcValidationError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function parseOptionalLimit(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_LIST_LIMIT) {
    throw new IpcValidationError(`limit must be an integer between 1 and ${MAX_LIST_LIMIT}`);
  }
  return value;
}

function parseListTriageOptions(raw: unknown): ListTriageOptions {
  if (raw === undefined) return {};
  const obj = assertPlainObject(raw, 'options');
  const options: ListTriageOptions = {};
  if (obj.status !== undefined) {
    if (typeof obj.status !== 'string' || !VALID_TRIAGE_STATUSES.has(obj.status)) {
      throw new IpcValidationError('status must be pending, approved, or dismissed');
    }
    options.status = obj.status as TriageStatus;
  }
  const limit = parseOptionalLimit(obj.limit);
  if (limit !== undefined) options.limit = limit;
  return options;
}

function parseListThreadsOptions(raw: unknown): ListThreadsOptions {
  if (raw === undefined) return {};
  const obj = assertPlainObject(raw, 'options');
  const options: ListThreadsOptions = {};
  if (obj.accountId !== undefined) {
    options.accountId = assertNonEmptyString(obj.accountId, 'accountId');
  }
  if (obj.linkedJobId !== undefined) {
    options.linkedJobId = assertNonEmptyString(obj.linkedJobId, 'linkedJobId');
  }
  if (obj.linkedProjectId !== undefined) {
    options.linkedProjectId = assertNonEmptyString(obj.linkedProjectId, 'linkedProjectId');
  }
  if (obj.includeIgnored !== undefined) {
    if (typeof obj.includeIgnored !== 'boolean') {
      throw new IpcValidationError('includeIgnored must be a boolean');
    }
    options.includeIgnored = obj.includeIgnored;
  }
  const limit = parseOptionalLimit(obj.limit);
  if (limit !== undefined) options.limit = limit;
  return options;
}

function parseWorkspacePath(raw: unknown): string {
  const path = assertNonEmptyString(raw, 'workspacePath');
  if (!isAbsolute(path)) {
    throw new IpcValidationError('workspacePath must be an absolute path');
  }
  return normalize(path);
}

function parseSendReplyInput(raw: unknown): SendReplyInput {
  const obj = assertPlainObject(raw, 'input');
  const threadId = assertNonEmptyString(obj.threadId, 'threadId');
  const bodyText = assertNonEmptyString(obj.bodyText, 'bodyText');
  const result: SendReplyInput = { threadId, bodyText };
  if (obj.inReplyTo !== undefined) {
    result.inReplyTo = assertNonEmptyString(obj.inReplyTo, 'inReplyTo');
  }
  return result;
}

function parseLinkThreadInput(raw: unknown): LinkThreadInput {
  const obj = assertPlainObject(raw, 'link');
  const link: LinkThreadInput = {};
  if (obj.projectId !== undefined) {
    link.projectId = obj.projectId === null ? null : assertNonEmptyString(obj.projectId, 'projectId');
  }
  if (obj.jobId !== undefined) {
    link.jobId = obj.jobId === null ? null : assertNonEmptyString(obj.jobId, 'jobId');
  }
  if (obj.ignored !== undefined) {
    if (typeof obj.ignored !== 'boolean') {
      throw new IpcValidationError('ignored must be a boolean');
    }
    link.ignored = obj.ignored;
  }
  return link;
}

export interface DesktopIpcHandlers extends DesktopBridge {
  setWorkspacePath(path: unknown): Promise<{ workspacePath: string }>;
  listTriage(options?: unknown): Promise<LocalTriageItem[]>;
  resolveTriage(id: unknown, resolution: unknown): Promise<LocalTriageItem>;
  listThreads(options?: unknown): Promise<LocalMailThread[]>;
  getThreadMessages(threadId: unknown): Promise<LocalMailMessage[]>;
  sendReply(input: unknown): Promise<SendReplyResult>;
  linkThread(threadId: unknown, link: unknown): Promise<LocalMailThread>;
}

export function createIpcHandlers(
  db: LocalDb,
  info: DesktopRuntimeInfo,
  options?: CreateIpcOptions,
): DesktopIpcHandlers {
  const platform = info.platform ?? process.platform;
  const onSendReply = options?.onSendReply ?? info.onSendReply;

  return {
    async ping(): Promise<{ ok: true; version: string }> {
      return { ok: true, version: info.version };
    },

    async getStatus(): Promise<DesktopStatus> {
      return {
        desktop: true,
        version: info.version,
        platform,
        dbPath: info.dbPath,
        workspacePath: db.getSetting(WORKSPACE_PATH_KEY),
        pendingTriageCount: db.pendingTriageCount(),
      };
    },

    async getWorkspacePath(): Promise<string | null> {
      return db.getSetting(WORKSPACE_PATH_KEY);
    },

    async setWorkspacePath(rawPath: unknown): Promise<{ workspacePath: string }> {
      const workspacePath = parseWorkspacePath(rawPath);
      db.setSetting(WORKSPACE_PATH_KEY, workspacePath);
      return { workspacePath };
    },

    async listTriage(rawOptions?: unknown): Promise<LocalTriageItem[]> {
      const options = parseListTriageOptions(rawOptions);
      return db.listTriageItems(options);
    },

    async resolveTriage(rawId: unknown, rawResolution: unknown): Promise<LocalTriageItem> {
      const id = assertNonEmptyString(rawId, 'id');
      if (typeof rawResolution !== 'string' || !VALID_TRIAGE_RESOLUTIONS.has(rawResolution)) {
        throw new IpcValidationError('resolution must be approved or dismissed');
      }
      return db.resolveTriageItem(id, rawResolution as TriageResolution);
    },

    async listThreads(rawOptions?: unknown): Promise<LocalMailThread[]> {
      const options = parseListThreadsOptions(rawOptions);
      return db.listThreads(options);
    },

    async getThreadMessages(rawThreadId: unknown): Promise<LocalMailMessage[]> {
      const threadId = assertNonEmptyString(rawThreadId, 'threadId');
      return db.listThreadMessages(threadId);
    },

    async sendReply(rawInput: unknown): Promise<SendReplyResult> {
      const input = parseSendReplyInput(rawInput);
      if (!onSendReply) {
        throw new Error('Mail reply is not configured yet. Connect a mail account to send replies.');
      }
      return onSendReply(input);
    },

    async linkThread(rawThreadId: unknown, rawLink: unknown): Promise<LocalMailThread> {
      const threadId = assertNonEmptyString(rawThreadId, 'threadId');
      const link = parseLinkThreadInput(rawLink);
      return db.linkThread(threadId, link);
    },
  };
}
