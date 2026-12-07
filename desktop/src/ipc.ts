import { isAbsolute, normalize } from 'node:path';
import {
  type AddMailRuleInput,
  type AddMailRuleResult,
  type CandidateThreadMatch,
  type ConnectImapInput,
  type ConnectImapResult,
  type CrmAutoLinkBackfillResult,
  type DbSnapshotInput,
  type DesktopBridge,
  type DesktopGmailConfig,
  type DesktopImapConfig,
  type DesktopLocalSettings,
  type DesktopMcpInfo,
  type DesktopStatus,
  type DesktopUpdateState,
  type GmailSyncResult,
  type LinkThreadInput,
  type LinkThreadRecordInput,
  type ListCandidateThreadsInput,
  type ListLinkedThreadsInput,
  type ListLocalDirInput,
  type ListThreadsOptions,
  type ListTriageOptions,
  type LocalDirListing,
  type LocalFileBytesResult,
  type LocalFilePreview,
  type LocalFileRoot,
  type LocalMailAttachment,
  type LocalMailMessage,
  type LocalMailRule,
  type LocalMailThread,
  type LocalThreadLink,
  type LocalTriageItem,
  type MailLinkCollection,
  type MailProviderPreset,
  type MailRuleAction,
  type MailRuleMatchType,
  type MailSyncNowResult,
  type MailSyncProgress,
  type MirrorSyncNowResult,
  type PickLocalRootResult,
  type RemoveLocalRootResult,
  type SendReplyInput,
  type SendReplyResult,
  type SetGmailConfigInput,
  type SetGmailConfigResult,
  type SkillsSyncSummary,
  type ThreadTriageStatus,
  type TriageResolution,
  type TriageStatus,
  type UpdateLocalSettingsInput,
} from '../../src/desktop';
import {
  sanitizeMailStateItem,
  type ImportMailStateResult,
  type UserMailStateItem,
} from '../../src/core/mail-state-sync';
import type { LocalDb } from './db';
import {
  buildLocalRoots,
  listLocalDirectory,
  LOCAL_FILE_ROOTS_KEY,
  LOCAL_MIRROR_HIDDEN_KEY,
  LocalFilesError,
  MAX_UPLOAD_FILE_BYTES,
  parseWatchedRoots,
  readLocalFileBytes,
  readLocalFilePreview,
  resolveAllowedPath,
} from './local-files';
import { readCachedMailAttachment } from './mail/imap';
import { applyRuleRetroactively } from './mail/rules';
import {
  defaultSkillFolderPresets,
  defaultSkillsDir,
  expandHomeDir,
  normalizeSkillsDirs,
} from './skills-sync';

const MAX_LIST_LIMIT = 500;
const MAX_SKILLS_DIRS = 10;
const WORKSPACE_PATH_KEY = 'workspacePath';
const GMAIL_CLIENT_ID_KEY = 'gmailClientId';
const VALID_TRIAGE_STATUSES = new Set<string>(['pending', 'approved', 'dismissed']);
const VALID_TRIAGE_RESOLUTIONS = new Set<string>(['approved', 'dismissed']);
const VALID_THREAD_TRIAGE_STATUSES = new Set<string>(['new', 'queued', 'triaged', 'ignored']);
const VALID_MAIL_LINK_COLLECTIONS = new Set<string>(['jobs', 'projects', 'tasks', 'people', 'accounts']);
const VALID_MAIL_RULE_MATCH_TYPES = new Set<string>([
  'sender_email',
  'sender_domain',
  'subject_contains',
  'list_unsubscribe',
]);
const VALID_MAIL_RULE_ACTIONS = new Set<string>(['ignore', 'keep', 'auto_link']);
const VALID_MAIL_PROVIDER_PRESETS = new Set<string>(['gmail', 'fastmail', 'icloud', 'custom']);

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

export interface FetchMailAttachmentHookParams {
  message: LocalMailMessage;
  attachment: LocalMailAttachment;
  attachmentIndex: number;
  maxBytes: number;
}

export interface CreateIpcOptions {
  onSendReply?: SendReplyHandler;
  mailAttachmentCacheDir?: string;
  onFetchMailAttachmentBytes?: (
    params: FetchMailAttachmentHookParams,
  ) => Promise<LocalFileBytesResult>;
  onListCandidateThreadsForRecord?: (
    input: ListCandidateThreadsInput,
  ) => Promise<CandidateThreadMatch[]> | CandidateThreadMatch[];
  onGetMcpInfo?: () => Promise<DesktopMcpInfo> | DesktopMcpInfo;
  onGetImapConfig?: () => Promise<DesktopImapConfig> | DesktopImapConfig;
  onTestAndConnectImap?: (input: ConnectImapInput) => Promise<ConnectImapResult>;
  onDisconnectImap?: () => Promise<{ ok: true }>;
  onSyncMailNow?: () => Promise<MailSyncNowResult>;
  onGetMailSyncProgress?: () => Promise<MailSyncProgress> | MailSyncProgress;
  onGetGmailConfig?: () => Promise<DesktopGmailConfig> | DesktopGmailConfig;
  onSetGmailConfig?: (input: SetGmailConfigInput) => Promise<SetGmailConfigResult> | SetGmailConfigResult;
  onConnectGmail?: () => Promise<{ email: string }>;
  onDisconnectGmail?: () => Promise<{ ok: true }>;
  onSyncGmailNow?: () => Promise<GmailSyncResult>;
  onSyncMirrorNow?: (snapshot: DbSnapshotInput) => Promise<MirrorSyncNowResult>;
  onPushDbSnapshot?: (snapshot: DbSnapshotInput) => Promise<{ ok: true }>;
  onGetDesktopUpdateState?: () => Promise<DesktopUpdateState> | DesktopUpdateState;
  onCheckDesktopUpdate?: () => Promise<DesktopUpdateState>;
  onInstallDesktopUpdate?: () => Promise<DesktopUpdateState>;
  onGetLocalSettings?: () => Promise<DesktopLocalSettings> | DesktopLocalSettings;
  onSetLocalSettings?: (patch: UpdateLocalSettingsInput) => Promise<DesktopLocalSettings> | DesktopLocalSettings;
  onSyncSkillsNow?: (snapshot: DbSnapshotInput) => Promise<SkillsSyncSummary> | SkillsSyncSummary;
  onRunCrmAutoLinkNow?: () => Promise<CrmAutoLinkBackfillResult> | CrmAutoLinkBackfillResult;
  onQuitCompanion?: () => Promise<void> | void;
  onPickLocalFolder?: () => Promise<string | null>;
  onOpenLocalPath?: (resolvedPath: string) => Promise<void>;
  onRevealLocalPath?: (resolvedPath: string) => Promise<void>;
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

function assertMailLinkCollection(value: unknown, label = 'collection'): MailLinkCollection {
  if (typeof value !== 'string' || !VALID_MAIL_LINK_COLLECTIONS.has(value)) {
    throw new IpcValidationError(`${label} must be jobs, projects, tasks, people, or accounts`);
  }
  return value as MailLinkCollection;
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
  if (obj.linkedCollection !== undefined) {
    options.linkedCollection = assertMailLinkCollection(obj.linkedCollection, 'linkedCollection');
  }
  if (obj.linkedRecordId !== undefined) {
    options.linkedRecordId = assertNonEmptyString(obj.linkedRecordId, 'linkedRecordId');
  }
  if (obj.triageStatus !== undefined) {
    if (typeof obj.triageStatus !== 'string' || !VALID_THREAD_TRIAGE_STATUSES.has(obj.triageStatus)) {
      throw new IpcValidationError('triageStatus must be new, queued, triaged, or ignored');
    }
    options.triageStatus = obj.triageStatus as ThreadTriageStatus;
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

function parseSkillsDirPath(raw: unknown, label = 'skillsDir'): string {
  const rawPath = assertNonEmptyString(raw, label);
  const expanded = expandHomeDir(rawPath);
  if (!isAbsolute(expanded)) {
    throw new IpcValidationError(`${label} must be an absolute path or start with ~/`);
  }
  return normalize(expanded);
}

function parseSkillsDirs(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new IpcValidationError('skillsDirs must be an array');
  }
  if (raw.length > MAX_SKILLS_DIRS) {
    throw new IpcValidationError(`skillsDirs cannot contain more than ${MAX_SKILLS_DIRS} folders`);
  }
  const parsed: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    parsed.push(parseSkillsDirPath(raw[i], `skillsDirs[${i}]`));
  }
  return normalizeSkillsDirs(parsed);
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

function parseAddMailRuleInput(raw: unknown): AddMailRuleInput {
  const obj = assertPlainObject(raw, 'input');
  if (typeof obj.matchType !== 'string' || !VALID_MAIL_RULE_MATCH_TYPES.has(obj.matchType)) {
    throw new IpcValidationError(
      'matchType must be sender_email, sender_domain, subject_contains, or list_unsubscribe',
    );
  }
  const matchType = obj.matchType as MailRuleMatchType;

  let matchValue: string;
  if (matchType === 'list_unsubscribe') {
    if (obj.matchValue === undefined || obj.matchValue === '') {
      matchValue = '*';
    } else if (typeof obj.matchValue === 'string') {
      if (obj.matchValue.includes('\0')) {
        throw new IpcValidationError('matchValue must not contain NUL bytes');
      }
      matchValue = obj.matchValue.trim() || '*';
    } else {
      throw new IpcValidationError('matchValue must be a string');
    }
  } else {
    matchValue = assertNonEmptyString(obj.matchValue, 'matchValue');
  }

  if (typeof obj.action !== 'string' || !VALID_MAIL_RULE_ACTIONS.has(obj.action)) {
    throw new IpcValidationError('action must be ignore, keep, or auto_link');
  }
  const action = obj.action as MailRuleAction;

  let target: Record<string, unknown> = {};
  if (obj.target !== undefined) {
    target = assertPlainObject(obj.target, 'target');
  }

  if (action === 'auto_link') {
    const collection = assertMailLinkCollection(target.collection, 'target.collection');
    const recordId = assertNonEmptyString(target.recordId, 'target.recordId');
    target = { ...target, collection, recordId };
  }

  return { matchType, matchValue, action, target };
}

function parseLinkThreadRecordInput(raw: unknown): LinkThreadRecordInput {
  const obj = assertPlainObject(raw, 'input');
  return {
    threadId: assertNonEmptyString(obj.threadId, 'threadId'),
    collection: assertMailLinkCollection(obj.collection),
    recordId: assertNonEmptyString(obj.recordId, 'recordId'),
  };
}

function parseListLinkedThreadsInput(raw: unknown): ListLinkedThreadsInput {
  const obj = assertPlainObject(raw, 'input');
  const limit = parseOptionalLimit(obj.limit);
  return {
    collection: assertMailLinkCollection(obj.collection),
    recordId: assertNonEmptyString(obj.recordId, 'recordId'),
    ...(limit !== undefined ? { limit } : {}),
  };
}

function parsePort(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new IpcValidationError(`${label} must be an integer between 1 and 65535`);
  }
  return value;
}

function parseBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new IpcValidationError(`${label} must be a boolean`);
  }
  return value;
}

function parseConnectImapInput(raw: unknown): ConnectImapInput {
  const obj = assertPlainObject(raw, 'input');
  const email = assertNonEmptyString(obj.email, 'email');
  if (!email.includes('@')) {
    throw new IpcValidationError('email must be a valid email address');
  }
  const imapHost = assertNonEmptyString(obj.imapHost, 'imapHost');
  const imapPort = parsePort(obj.imapPort, 'imapPort');
  const imapSecure = parseBoolean(obj.imapSecure, 'imapSecure');
  const smtpHost = assertNonEmptyString(obj.smtpHost, 'smtpHost');
  const smtpPort = parsePort(obj.smtpPort, 'smtpPort');
  const smtpSecure = parseBoolean(obj.smtpSecure, 'smtpSecure');

  if (typeof obj.password !== 'string' || obj.password.trim().length === 0) {
    throw new IpcValidationError('password must be a non-empty string');
  }
  if (obj.password.includes('\0')) {
    throw new IpcValidationError('password must not contain NUL bytes');
  }

  let username: string | undefined;
  if (obj.username !== undefined) {
    if (typeof obj.username !== 'string') {
      throw new IpcValidationError('username must be a string');
    }
    if (obj.username.includes('\0')) {
      throw new IpcValidationError('username must not contain NUL bytes');
    }
    const trimmed = obj.username.trim();
    if (trimmed.length > 0) username = trimmed;
  }

  let preset: MailProviderPreset | undefined;
  if (obj.preset !== undefined) {
    if (typeof obj.preset !== 'string' || !VALID_MAIL_PROVIDER_PRESETS.has(obj.preset)) {
      throw new IpcValidationError('preset must be gmail, fastmail, icloud, or custom');
    }
    preset = obj.preset as MailProviderPreset;
  }

  return {
    email,
    imapHost,
    imapPort,
    imapSecure,
    smtpHost,
    smtpPort,
    smtpSecure,
    ...(username ? { username } : {}),
    password: obj.password,
    ...(preset ? { preset } : {}),
  };
}

function parseSetGmailConfigInput(raw: unknown): SetGmailConfigInput {
  const obj = assertPlainObject(raw, 'input');
  const clientId = assertNonEmptyString(obj.clientId, 'clientId');
  const parsed: SetGmailConfigInput = { clientId };
  if (obj.clientSecret !== undefined) {
    if (typeof obj.clientSecret !== 'string') {
      throw new IpcValidationError('clientSecret must be a string');
    }
    if (obj.clientSecret.includes('\0')) {
      throw new IpcValidationError('clientSecret must not contain NUL bytes');
    }
    const trimmed = obj.clientSecret.trim();
    if (trimmed.length > 0) {
      parsed.clientSecret = trimmed;
    }
  }
  return parsed;
}

function parseDbSnapshotInput(raw: unknown): DbSnapshotInput {
  const obj = assertPlainObject(raw, 'snapshot');
  assertPlainObject(obj.db, 'snapshot.db');
  return { db: obj.db };
}

export interface DesktopIpcHandlers extends DesktopBridge {
  setWorkspacePath(path: unknown): Promise<{ workspacePath: string }>;
  listTriage(options?: unknown): Promise<LocalTriageItem[]>;
  resolveTriage(id: unknown, resolution: unknown): Promise<LocalTriageItem>;
  listThreads(options?: unknown): Promise<LocalMailThread[]>;
  getThreadMessages(threadId: unknown): Promise<LocalMailMessage[]>;
  sendReply(input: unknown): Promise<SendReplyResult>;
  linkThread(threadId: unknown, link: unknown): Promise<LocalMailThread>;
  addMailRule(input: unknown): Promise<AddMailRuleResult>;
  deleteMailRule(id: unknown): Promise<{ ok: true }>;
  exportMailSyncState(): Promise<UserMailStateItem[]>;
  importMailSyncState(items: unknown): Promise<ImportMailStateResult>;
  linkThreadRecord(input: unknown): Promise<LocalThreadLink>;
  unlinkThreadRecord(input: unknown): Promise<{ ok: true }>;
  listThreadLinks(threadId: unknown): Promise<LocalThreadLink[]>;
  listLinkedThreadsForRecord(input: unknown): Promise<LocalMailThread[]>;
  listCandidateThreadsForRecord(input: unknown): Promise<CandidateThreadMatch[]>;
  markThreadTriaged(threadId: unknown): Promise<LocalMailThread>;
  testAndConnectImap(input: unknown): Promise<ConnectImapResult>;
  setGmailConfig(input: unknown): Promise<SetGmailConfigResult>;
  syncMirrorNow(snapshot: unknown): Promise<MirrorSyncNowResult>;
  pushDbSnapshot(snapshot: unknown): Promise<{ ok: true }>;
  runCrmAutoLinkNow(): Promise<CrmAutoLinkBackfillResult>;
  fetchMailAttachmentBytes(messageId: unknown, attachmentIndex: unknown): Promise<LocalFileBytesResult>;
}

export function createIpcHandlers(
  db: LocalDb,
  info: DesktopRuntimeInfo,
  hooks?: CreateIpcOptions,
): DesktopIpcHandlers {
  const platform = info.platform ?? process.platform;
  const onSendReply = hooks?.onSendReply ?? info.onSendReply;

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

    async listMailRules(): Promise<LocalMailRule[]> {
      return db.listMailRules();
    },

    async addMailRule(rawInput: unknown): Promise<AddMailRuleResult> {
      const input = parseAddMailRuleInput(rawInput);
      const rule = db.addMailRule(input);
      const { threadsIgnored, proposalsDismissed, threadsUnignored, threadsLinked } = applyRuleRetroactively(db, rule);
      return { rule, threadsIgnored, proposalsDismissed, threadsUnignored, threadsLinked };
    },

    async deleteMailRule(rawId: unknown): Promise<{ ok: true }> {
      const id = assertNonEmptyString(rawId, 'id');
      db.deleteMailRule(id);
      return { ok: true };
    },

    async exportMailSyncState(): Promise<UserMailStateItem[]> {
      return db.exportMailSyncState();
    },

    async importMailSyncState(rawItems: unknown): Promise<ImportMailStateResult> {
      if (!Array.isArray(rawItems)) {
        throw new IpcValidationError('items must be an array');
      }
      const cleanItems: UserMailStateItem[] = [];
      for (let i = 0; i < rawItems.length; i++) {
        const clean = sanitizeMailStateItem(rawItems[i]);
        if (!clean) {
          throw new IpcValidationError(`items[${i}] is not a valid mail state item`);
        }
        cleanItems.push(clean);
      }
      return db.importMailSyncState(cleanItems);
    },

    async linkThreadRecord(rawInput: unknown): Promise<LocalThreadLink> {
      const input = parseLinkThreadRecordInput(rawInput);
      return db.linkThreadRecord(input.threadId, input.collection, input.recordId);
    },

    async unlinkThreadRecord(rawInput: unknown): Promise<{ ok: true }> {
      const input = parseLinkThreadRecordInput(rawInput);
      db.unlinkThreadRecord(input.threadId, input.collection, input.recordId);
      return { ok: true };
    },

    async listThreadLinks(rawThreadId: unknown): Promise<LocalThreadLink[]> {
      const threadId = assertNonEmptyString(rawThreadId, 'threadId');
      return db.listThreadLinks(threadId);
    },

    async listLinkedThreadsForRecord(rawInput: unknown): Promise<LocalMailThread[]> {
      const input = parseListLinkedThreadsInput(rawInput);
      return db.listLinkedThreadsForRecord(input.collection, input.recordId, input.limit);
    },

    async listCandidateThreadsForRecord(rawInput: unknown): Promise<CandidateThreadMatch[]> {
      const input = parseListLinkedThreadsInput(rawInput);
      if (hooks?.onListCandidateThreadsForRecord) {
        return await hooks.onListCandidateThreadsForRecord(input);
      }
      return [];
    },

    async markThreadTriaged(rawThreadId: unknown): Promise<LocalMailThread> {
      const threadId = assertNonEmptyString(rawThreadId, 'threadId');
      return db.markThreadTriaged(threadId);
    },

    async getMcpInfo(): Promise<DesktopMcpInfo> {
      if (hooks?.onGetMcpInfo) {
        return await hooks.onGetMcpInfo();
      }
      return { running: false, url: null, token: null, port: null };
    },

    async getImapConfig(): Promise<DesktopImapConfig> {
      if (hooks?.onGetImapConfig) {
        return await hooks.onGetImapConfig();
      }
      const acct = db.listAccounts().find((a) => a.provider === 'imap') ?? null;
      return {
        connectedEmail: acct?.email ?? null,
        imapHost: 'imap.gmail.com',
        imapPort: 993,
        imapSecure: true,
        smtpHost: 'smtp.gmail.com',
        smtpPort: 465,
        smtpSecure: true,
        username: acct?.email ?? '',
        preset: 'gmail',
        hasPassword: false,
        lastSyncedAt: acct?.updatedAt ?? null,
        syncing: false,
      };
    },

    async testAndConnectImap(rawInput: unknown): Promise<ConnectImapResult> {
      const input = parseConnectImapInput(rawInput);
      if (!hooks?.onTestAndConnectImap) {
        throw new Error('IMAP connection is not configured in this desktop runtime.');
      }
      return await hooks.onTestAndConnectImap(input);
    },

    async disconnectImap(): Promise<{ ok: true }> {
      if (hooks?.onDisconnectImap) {
        return await hooks.onDisconnectImap();
      }
      for (const acct of db.listAccounts()) {
        if (acct.provider === 'imap') db.deleteAccount(acct.id);
      }
      return { ok: true };
    },

    async syncMailNow(): Promise<MailSyncNowResult> {
      if (hooks?.onSyncMailNow) {
        return await hooks.onSyncMailNow();
      }
      if (hooks?.onSyncGmailNow) {
        return await hooks.onSyncGmailNow();
      }
      throw new Error('Mail sync is not configured in this desktop runtime.');
    },

    async getMailSyncProgress(): Promise<MailSyncProgress> {
      if (hooks?.onGetMailSyncProgress) {
        return await hooks.onGetMailSyncProgress();
      }
      return {
        active: false,
        provider: null,
        phase: 'idle',
        folder: null,
        processed: 0,
        total: 0,
        messagesSynced: 0,
        threadsSynced: 0,
        ignoredSkipped: 0,
        startedAt: null,
        finishedAt: null,
        error: null,
      };
    },

    async getGmailConfig(): Promise<DesktopGmailConfig> {
      if (hooks?.onGetGmailConfig) {
        return await hooks.onGetGmailConfig();
      }
      const acct = db.listAccounts().find((a) => a.provider === 'gmail') ?? null;
      return {
        clientId: db.getSetting(GMAIL_CLIENT_ID_KEY) ?? '',
        hasClientSecret: false,
        connectedEmail: acct?.email ?? null,
        lastSyncedAt: acct?.updatedAt ?? null,
        syncing: false,
      };
    },

    async setGmailConfig(rawInput: unknown): Promise<SetGmailConfigResult> {
      const input = parseSetGmailConfigInput(rawInput);
      db.setSetting(GMAIL_CLIENT_ID_KEY, input.clientId);
      if (hooks?.onSetGmailConfig) {
        return await hooks.onSetGmailConfig(input);
      }
      return {
        clientId: input.clientId,
        hasClientSecret: Boolean(input.clientSecret),
      };
    },

    async connectGmail(): Promise<{ email: string }> {
      if (!hooks?.onConnectGmail) {
        throw new Error('Gmail OAuth is not configured in this desktop runtime.');
      }
      return await hooks.onConnectGmail();
    },

    async disconnectGmail(): Promise<{ ok: true }> {
      if (hooks?.onDisconnectGmail) {
        return await hooks.onDisconnectGmail();
      }
      for (const acct of db.listAccounts()) {
        if (acct.provider === 'gmail') db.deleteAccount(acct.id);
      }
      return { ok: true };
    },

    async syncGmailNow(): Promise<GmailSyncResult> {
      if (!hooks?.onSyncGmailNow) {
        throw new Error('Gmail sync is not configured in this desktop runtime.');
      }
      return await hooks.onSyncGmailNow();
    },

    async syncMirrorNow(rawSnapshot: unknown): Promise<MirrorSyncNowResult> {
      const snapshot = parseDbSnapshotInput(rawSnapshot);
      if (!hooks?.onSyncMirrorNow) {
        throw new Error('Mirror sync is not configured in this desktop runtime.');
      }
      return await hooks.onSyncMirrorNow(snapshot);
    },

    async pushDbSnapshot(rawSnapshot: unknown): Promise<{ ok: true }> {
      const snapshot = parseDbSnapshotInput(rawSnapshot);
      if (hooks?.onPushDbSnapshot) {
        return await hooks.onPushDbSnapshot(snapshot);
      }
      return { ok: true };
    },

    async getDesktopUpdateState(): Promise<DesktopUpdateState> {
      if (hooks?.onGetDesktopUpdateState) {
        return await hooks.onGetDesktopUpdateState();
      }
      return {
        phase: 'idle',
        currentVersion: info.version,
        latestVersion: null,
        releaseTag: null,
        releaseUrl: null,
        assetName: null,
        installMode: null,
        downloadedBytes: 0,
        totalBytes: 0,
        percent: null,
        downloadedPath: null,
        checkedAt: null,
        error: null,
      };
    },

    async checkDesktopUpdate(): Promise<DesktopUpdateState> {
      if (!hooks?.onCheckDesktopUpdate) {
        throw new Error('Desktop update checking is not configured in this desktop runtime.');
      }
      return await hooks.onCheckDesktopUpdate();
    },

    async installDesktopUpdate(): Promise<DesktopUpdateState> {
      if (!hooks?.onInstallDesktopUpdate) {
        throw new Error('Desktop update installation is not configured in this desktop runtime.');
      }
      return await hooks.onInstallDesktopUpdate();
    },

    async getLocalSettings(): Promise<DesktopLocalSettings> {
      if (hooks?.onGetLocalSettings) {
        return await hooks.onGetLocalSettings();
      }
      const fallbackDir = defaultSkillsDir();
      return {
        mirrorEnabled: false,
        skillsSyncEnabled: false,
        crmAutoLinkEnabled: db.getSetting('crmAutoLinkEnabled') !== '0',
        skillsDir: fallbackDir,
        skillsDirs: [fallbackDir],
        skillPresets: defaultSkillFolderPresets(),
        lastSkillsSync: null,
        companionUrl: null,
        runtimeMode: 'companion',
      };
    },

    async setLocalSettings(rawPatch: unknown): Promise<DesktopLocalSettings> {
      const obj = assertPlainObject(rawPatch, 'settings');
      const patch: UpdateLocalSettingsInput = {};
      if (obj.mirrorEnabled !== undefined) {
        if (typeof obj.mirrorEnabled !== 'boolean') {
          throw new IpcValidationError('mirrorEnabled must be a boolean');
        }
        patch.mirrorEnabled = obj.mirrorEnabled;
      }
      if (obj.skillsSyncEnabled !== undefined) {
        if (typeof obj.skillsSyncEnabled !== 'boolean') {
          throw new IpcValidationError('skillsSyncEnabled must be a boolean');
        }
        patch.skillsSyncEnabled = obj.skillsSyncEnabled;
      }
      if (obj.crmAutoLinkEnabled !== undefined) {
        if (typeof obj.crmAutoLinkEnabled !== 'boolean') {
          throw new IpcValidationError('crmAutoLinkEnabled must be a boolean');
        }
        patch.crmAutoLinkEnabled = obj.crmAutoLinkEnabled;
      }
      if (obj.skillsDirs !== undefined) {
        patch.skillsDirs = parseSkillsDirs(obj.skillsDirs);
      }
      if (obj.skillsDir !== undefined) {
        patch.skillsDir = parseSkillsDirPath(obj.skillsDir, 'skillsDir');
      }
      if (!hooks?.onSetLocalSettings) {
        throw new Error('Local settings are not configured in this desktop runtime.');
      }
      return await hooks.onSetLocalSettings(patch);
    },

    async syncSkillsNow(rawSnapshot: unknown): Promise<SkillsSyncSummary> {
      const snapshot = parseDbSnapshotInput(rawSnapshot);
      if (!hooks?.onSyncSkillsNow) {
        throw new Error('Skills sync is not configured in this desktop runtime.');
      }
      return await hooks.onSyncSkillsNow(snapshot);
    },

    async runCrmAutoLinkNow(): Promise<CrmAutoLinkBackfillResult> {
      if (!hooks?.onRunCrmAutoLinkNow) {
        throw new Error('CRM auto-linking is not configured in this desktop runtime.');
      }
      return await hooks.onRunCrmAutoLinkNow();
    },

    async quitCompanion(): Promise<{ ok: true }> {
      if (hooks?.onQuitCompanion) {
        await hooks.onQuitCompanion();
      }
      return { ok: true };
    },

    async listLocalRoots(): Promise<LocalFileRoot[]> {
      const watched = parseWatchedRoots(db.getSetting(LOCAL_FILE_ROOTS_KEY));
      const mirrorHidden = db.getSetting(LOCAL_MIRROR_HIDDEN_KEY) === '1';
      return buildLocalRoots(db.getSetting(WORKSPACE_PATH_KEY), watched, mirrorHidden);
    },

    async pickAndAddLocalRoot(): Promise<PickLocalRootResult> {
      const getRoots = () =>
        buildLocalRoots(
          db.getSetting(WORKSPACE_PATH_KEY),
          parseWatchedRoots(db.getSetting(LOCAL_FILE_ROOTS_KEY)),
          db.getSetting(LOCAL_MIRROR_HIDDEN_KEY) === '1',
        );
      if (!hooks?.onPickLocalFolder) {
        throw new Error('Folder picker is not available in this desktop runtime.');
      }
      const picked = await hooks.onPickLocalFolder();
      if (!picked) {
        return { canceled: true, roots: await getRoots() };
      }
      const trimmed = picked.trim();
      if (!isAbsolute(trimmed) || trimmed.includes('\0')) {
        throw new IpcValidationError('Selected folder must be an absolute path');
      }
      const { basename, resolve: resolvePath } = await import('node:path');
      const { watchedRootId } = await import('./local-files');
      const abs = resolvePath(trimmed);
      const ws = db.getSetting(WORKSPACE_PATH_KEY);
      if (ws && resolvePath(ws.trim()) === abs) {
        db.setSetting(LOCAL_MIRROR_HIDDEN_KEY, '0');
        const roots = await getRoots();
        return { canceled: false, root: roots.find((r) => r.id === 'mirror'), roots };
      }
      const existing = parseWatchedRoots(db.getSetting(LOCAL_FILE_ROOTS_KEY));
      const already = existing.find((r) => resolvePath(r.path) === abs);
      if (!already) {
        existing.push({
          id: watchedRootId(abs),
          label: basename(abs) || abs,
          path: abs,
        });
        db.setSetting(LOCAL_FILE_ROOTS_KEY, JSON.stringify(existing));
      }
      const roots = await getRoots();
      const root = roots.find((r) => resolvePath(r.path) === abs);
      return { canceled: false, root, roots };
    },

    async removeLocalRoot(rawRootId: unknown): Promise<RemoveLocalRootResult> {
      const rootId = assertNonEmptyString(rawRootId, 'rootId');
      if (rootId === 'mirror') {
        db.setSetting(LOCAL_MIRROR_HIDDEN_KEY, '1');
      } else {
        const existing = parseWatchedRoots(db.getSetting(LOCAL_FILE_ROOTS_KEY));
        const next = existing.filter((r) => r.id !== rootId);
        db.setSetting(LOCAL_FILE_ROOTS_KEY, JSON.stringify(next));
      }
      const roots = await buildLocalRoots(
        db.getSetting(WORKSPACE_PATH_KEY),
        parseWatchedRoots(db.getSetting(LOCAL_FILE_ROOTS_KEY)),
        db.getSetting(LOCAL_MIRROR_HIDDEN_KEY) === '1',
      );
      return { ok: true, roots };
    },

    async listLocalDir(rawInput: unknown): Promise<LocalDirListing> {
      if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
        throw new IpcValidationError('listLocalDir input must be an object');
      }
      const obj = rawInput as Record<string, unknown>;
      const dirPath = assertNonEmptyString(obj.dirPath, 'dirPath');
      if (obj.showHidden !== undefined && typeof obj.showHidden !== 'boolean') {
        throw new IpcValidationError('showHidden must be a boolean');
      }
      const roots = await buildLocalRoots(
        db.getSetting(WORKSPACE_PATH_KEY),
        parseWatchedRoots(db.getSetting(LOCAL_FILE_ROOTS_KEY)),
        db.getSetting(LOCAL_MIRROR_HIDDEN_KEY) === '1',
      );
      return listLocalDirectory(dirPath, roots, { showHidden: obj.showHidden === true });
    },

    async readLocalFilePreview(rawFilePath: unknown): Promise<LocalFilePreview> {
      const filePath = assertNonEmptyString(rawFilePath, 'filePath');
      const roots = await buildLocalRoots(
        db.getSetting(WORKSPACE_PATH_KEY),
        parseWatchedRoots(db.getSetting(LOCAL_FILE_ROOTS_KEY)),
        db.getSetting(LOCAL_MIRROR_HIDDEN_KEY) === '1',
      );
      return readLocalFilePreview(filePath, roots);
    },

    async readLocalFileBytes(rawFilePath: unknown): Promise<LocalFileBytesResult> {
      const filePath = assertNonEmptyString(rawFilePath, 'filePath');
      const roots = await buildLocalRoots(
        db.getSetting(WORKSPACE_PATH_KEY),
        parseWatchedRoots(db.getSetting(LOCAL_FILE_ROOTS_KEY)),
        db.getSetting(LOCAL_MIRROR_HIDDEN_KEY) === '1',
      );
      return readLocalFileBytes(filePath, roots);
    },

    async fetchMailAttachmentBytes(
      rawMessageId: unknown,
      rawAttachmentIndex: unknown,
    ): Promise<LocalFileBytesResult> {
      const messageId = assertNonEmptyString(rawMessageId, 'messageId');
      if (
        typeof rawAttachmentIndex !== 'number' ||
        !Number.isInteger(rawAttachmentIndex) ||
        rawAttachmentIndex < 0
      ) {
        throw new IpcValidationError('attachmentIndex must be a non-negative integer');
      }
      const message = db.getMessage(messageId);
      if (!message) {
        throw new IpcValidationError(`Message "${messageId}" was not found in local mail storage`);
      }
      if (rawAttachmentIndex >= message.attachments.length) {
        throw new IpcValidationError(
          `attachmentIndex ${rawAttachmentIndex} is out of range for message "${messageId}"`,
        );
      }
      const attachment = message.attachments[rawAttachmentIndex];
      if (typeof attachment.size === 'number' && attachment.size > MAX_UPLOAD_FILE_BYTES) {
        const mb = Math.round(MAX_UPLOAD_FILE_BYTES / (1024 * 1024));
        throw new LocalFilesError(
          'TOO_LARGE',
          `Attachment "${attachment.name}" exceeds the ${mb} MB upload limit (${Math.ceil(attachment.size / (1024 * 1024))} MB).`,
        );
      }

      const cacheDir = hooks?.mailAttachmentCacheDir;
      if (attachment.localPath && cacheDir) {
        try {
          return await readCachedMailAttachment(
            cacheDir,
            attachment.localPath,
            attachment.name,
            attachment.contentType,
            MAX_UPLOAD_FILE_BYTES,
          );
        } catch (err) {
          // Only fall back to remote provider when the cached file is missing; always rethrow security or size errors.
          if (!(err instanceof LocalFilesError && err.code === 'NOT_FOUND')) {
            throw err;
          }
        }
      }

      if (!hooks?.onFetchMailAttachmentBytes) {
        throw new Error(
          `Attachment "${attachment.name}" is not cached locally and remote mail fetch is not configured.`,
        );
      }

      const result = await hooks.onFetchMailAttachmentBytes({
        message,
        attachment,
        attachmentIndex: rawAttachmentIndex,
        maxBytes: MAX_UPLOAD_FILE_BYTES,
      });
      if (result.size > MAX_UPLOAD_FILE_BYTES) {
        const mb = Math.round(MAX_UPLOAD_FILE_BYTES / (1024 * 1024));
        throw new LocalFilesError(
          'TOO_LARGE',
          `Attachment "${attachment.name}" exceeds the ${mb} MB upload limit (${Math.ceil(result.size / (1024 * 1024))} MB).`,
        );
      }
      return result;
    },

    async openLocalPath(rawTargetPath: unknown): Promise<{ ok: true }> {
      const targetPath = assertNonEmptyString(rawTargetPath, 'targetPath');
      const roots = await buildLocalRoots(
        db.getSetting(WORKSPACE_PATH_KEY),
        parseWatchedRoots(db.getSetting(LOCAL_FILE_ROOTS_KEY)),
        db.getSetting(LOCAL_MIRROR_HIDDEN_KEY) === '1',
      );
      const resolved = await resolveAllowedPath(targetPath, roots);
      if (!hooks?.onOpenLocalPath) {
        throw new Error('Open local path is not available in this desktop runtime.');
      }
      await hooks.onOpenLocalPath(resolved.realPath);
      return { ok: true };
    },

    async revealLocalPath(rawTargetPath: unknown): Promise<{ ok: true }> {
      const targetPath = assertNonEmptyString(rawTargetPath, 'targetPath');
      const roots = await buildLocalRoots(
        db.getSetting(WORKSPACE_PATH_KEY),
        parseWatchedRoots(db.getSetting(LOCAL_FILE_ROOTS_KEY)),
        db.getSetting(LOCAL_MIRROR_HIDDEN_KEY) === '1',
      );
      const resolved = await resolveAllowedPath(targetPath, roots);
      if (!hooks?.onRevealLocalPath) {
        throw new Error('Reveal local path is not available in this desktop runtime.');
      }
      await hooks.onRevealLocalPath(resolved.realPath);
      return { ok: true };
    },
  };
}
