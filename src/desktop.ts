export type TriageResolution = 'approved' | 'dismissed';
export type TriageStatus = 'pending' | TriageResolution;

export type TriageActionKind =
  | 'create_task'
  | 'update_task'
  | 'link_thread'
  | 'log_note'
  | 'create_bill'
  | 'flag_change_order'
  | 'attach_file'
  | 'other';

export type MailDirection = 'inbound' | 'outbound';

export interface LocalMailAttachment {
  name: string;
  contentType?: string;
  size?: number;
  sha256?: string;
  localPath?: string;
}

export interface LocalMailAccount {
  id: string;
  provider: string;
  email: string;
  syncCursor: string | null;
  updatedAt: string;
}

export interface LocalMailThread {
  threadId: string;
  accountId: string;
  subject: string;
  lastDate: string;
  linkedProjectId: string | null;
  linkedJobId: string | null;
  ignored: boolean;
}

export interface LocalMailMessage {
  messageId: string;
  sourceRef: string;
  threadId: string;
  accountId: string;
  fromAddr: string;
  toAddrs: string[];
  ccAddrs: string[];
  date: string;
  direction: MailDirection;
  snippet: string;
  bodyText: string;
  attachments: LocalMailAttachment[];
}

export interface LocalTriageItem {
  id: string;
  status: TriageStatus;
  proposedBy: string;
  messageId: string;
  sourceRef: string;
  kind: TriageActionKind;
  target: Record<string, unknown>;
  payload: Record<string, unknown>;
  rationale: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ListTriageOptions {
  status?: TriageStatus;
  limit?: number;
}

export interface ListThreadsOptions {
  accountId?: string;
  linkedJobId?: string;
  linkedProjectId?: string;
  includeIgnored?: boolean;
  limit?: number;
}

export interface DesktopStatus {
  desktop: true;
  version: string;
  platform: string;
  dbPath: string;
  workspacePath: string | null;
  pendingTriageCount: number;
}

export interface SendReplyInput {
  threadId: string;
  bodyText: string;
  inReplyTo?: string;
}

export interface SendReplyResult {
  messageId: string;
  threadId: string;
}

export interface LinkThreadInput {
  projectId?: string | null;
  jobId?: string | null;
  ignored?: boolean;
}

export interface DesktopMcpInfo {
  running: boolean;
  url: string | null;
  token: string | null;
  port: number | null;
}

export interface DesktopGmailConfig {
  clientId: string;
  hasClientSecret: boolean;
  connectedEmail: string | null;
  lastSyncedAt: string | null;
  syncing: boolean;
}

export interface SetGmailConfigInput {
  clientId: string;
  clientSecret?: string;
}

export interface SetGmailConfigResult {
  clientId: string;
  hasClientSecret: boolean;
}

export interface GmailSyncResult {
  messagesSynced: number;
  threadsSynced: number;
  cursor: string;
}

export interface DbSnapshotInput {
  db: unknown;
}

export interface MirrorSyncNowResult {
  written: number;
  removed: number;
  unchanged: number;
  workspacePath: string;
}

export interface DesktopBridge {
  ping(): Promise<{ ok: true; version: string }>;
  getStatus(): Promise<DesktopStatus>;
  getWorkspacePath(): Promise<string | null>;
  setWorkspacePath(path: string): Promise<{ workspacePath: string }>;
  listTriage(options?: ListTriageOptions): Promise<LocalTriageItem[]>;
  resolveTriage(id: string, resolution: TriageResolution): Promise<LocalTriageItem>;
  listThreads(options?: ListThreadsOptions): Promise<LocalMailThread[]>;
  getThreadMessages(threadId: string): Promise<LocalMailMessage[]>;
  sendReply(input: SendReplyInput): Promise<SendReplyResult>;
  linkThread(threadId: string, link: LinkThreadInput): Promise<LocalMailThread>;
  getMcpInfo(): Promise<DesktopMcpInfo>;
  getGmailConfig(): Promise<DesktopGmailConfig>;
  setGmailConfig(input: SetGmailConfigInput): Promise<SetGmailConfigResult>;
  connectGmail(): Promise<{ email: string }>;
  disconnectGmail(): Promise<{ ok: true }>;
  syncGmailNow(): Promise<GmailSyncResult>;
  syncMirrorNow(snapshot: DbSnapshotInput): Promise<MirrorSyncNowResult>;
  pushDbSnapshot(snapshot: DbSnapshotInput): Promise<{ ok: true }>;
}

export const DESKTOP_CHANNELS = {
  ping: 'buildtrack:ping',
  getStatus: 'buildtrack:get-status',
  getWorkspacePath: 'buildtrack:get-workspace-path',
  setWorkspacePath: 'buildtrack:set-workspace-path',
  listTriage: 'buildtrack:list-triage',
  resolveTriage: 'buildtrack:resolve-triage',
  listThreads: 'buildtrack:list-threads',
  getThreadMessages: 'buildtrack:get-thread-messages',
  sendReply: 'buildtrack:send-reply',
  linkThread: 'buildtrack:link-thread',
  getMcpInfo: 'buildtrack:get-mcp-info',
  getGmailConfig: 'buildtrack:get-gmail-config',
  setGmailConfig: 'buildtrack:set-gmail-config',
  connectGmail: 'buildtrack:connect-gmail',
  disconnectGmail: 'buildtrack:disconnect-gmail',
  syncGmailNow: 'buildtrack:sync-gmail-now',
  syncMirrorNow: 'buildtrack:sync-mirror-now',
  pushDbSnapshot: 'buildtrack:push-db-snapshot',
} as const;

export function desktop(): DesktopBridge | undefined {
  const bridge = (globalThis as { buildtrackDesktop?: unknown }).buildtrackDesktop;
  if (!bridge || typeof bridge !== 'object') return undefined;
  return bridge as DesktopBridge;
}

export function isDesktop(): boolean {
  return desktop() !== undefined;
}
