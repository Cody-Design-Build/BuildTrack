export type TriageResolution = 'approved' | 'dismissed';
export type TriageStatus = 'pending' | TriageResolution;

export type TriageActionKind =
  | 'create_task'
  | 'update_task'
  | 'update_waiting_on'
  | 'link_thread'
  | 'log_note'
  | 'create_bill'
  | 'flag_change_order'
  | 'attach_file'
  | 'other';

export type MailDirection = 'inbound' | 'outbound';

export type MailRuleMatchType =
  | 'sender_email'
  | 'sender_domain'
  | 'subject_contains'
  | 'list_unsubscribe';

export type MailRuleAction = 'ignore' | 'auto_link';

export interface LocalMailRule {
  id: string;
  matchType: MailRuleMatchType;
  matchValue: string;
  action: MailRuleAction;
  target: Record<string, unknown>;
  createdAt: string;
}

export interface AddMailRuleInput {
  matchType: MailRuleMatchType;
  matchValue: string;
  action: MailRuleAction;
  target?: Record<string, unknown>;
}

export interface AddMailRuleResult {
  rule: LocalMailRule;
  threadsIgnored: number;
  proposalsDismissed: number;
}

export type ThreadTriageStatus = 'new' | 'queued' | 'triaged' | 'ignored';

export type TriageBucket = 'decision' | 'action' | 'fyi' | 'unmatched';

export type MailLinkCollection = 'jobs' | 'projects' | 'tasks' | 'people' | 'accounts';

export interface LocalThreadLink {
  threadId: string;
  collection: MailLinkCollection;
  recordId: string;
  linkedAt: string;
}

export interface LinkThreadRecordInput {
  threadId: string;
  collection: MailLinkCollection;
  recordId: string;
}

export interface ListLinkedThreadsInput {
  collection: MailLinkCollection;
  recordId: string;
  limit?: number;
}

export interface ListCandidateThreadsInput {
  collection: MailLinkCollection;
  recordId: string;
  limit?: number;
}

export interface CandidateThreadMatch {
  thread: LocalMailThread;
  matchedEmails: string[];
  candidate: true;
}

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
  triageStatus: ThreadTriageStatus;
  lastTriagedDate: string | null;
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
  rfcMessageId?: string | null;
  listUnsubscribe?: string | null;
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
  bucket: TriageBucket;
  summary: string;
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
  linkedCollection?: MailLinkCollection;
  linkedRecordId?: string;
  triageStatus?: ThreadTriageStatus;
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

export type MailProviderPreset = 'gmail' | 'fastmail' | 'icloud' | 'custom';

export interface DesktopImapConfig {
  connectedEmail: string | null;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  username: string;
  preset: MailProviderPreset;
  hasPassword: boolean;
  lastSyncedAt: string | null;
  syncing: boolean;
}

export interface ConnectImapInput {
  email: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  username?: string;
  password: string;
  preset?: MailProviderPreset;
}

export interface ConnectImapResult {
  email: string;
  sentFolder: string | null;
}

export interface MailSyncNowResult {
  messagesSynced: number;
  threadsSynced: number;
  cursor: string;
}

export type MailSyncPhase =
  | 'idle'
  | 'testing'
  | 'connecting'
  | 'scanning'
  | 'downloading'
  | 'saving'
  | 'done'
  | 'error';

export interface MailSyncProgress {
  active: boolean;
  provider: 'imap' | 'gmail' | null;
  phase: MailSyncPhase;
  folder: string | null;
  processed: number;
  total: number;
  messagesSynced: number;
  threadsSynced: number;
  ignoredSkipped: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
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
  healed?: number;
  healedPaths?: string[];
  workspacePath: string;
}

export interface DesktopAuthHandoffStart {
  port: number;
  nonce: string;
}

export interface DesktopAuthHandoffInput {
  authUrl: string;
  nonce: string;
}

export interface DesktopAuthHandoffResult {
  accessToken: string;
  refreshToken: string;
}

export type DesktopUpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'downloaded'
  | 'error';

export type DesktopUpdateInstallMode =
  | 'self-replace'
  | 'download-and-run'
  | 'download-and-open';

export interface DesktopUpdateState {
  phase: DesktopUpdatePhase;
  currentVersion: string;
  latestVersion: string | null;
  releaseTag: string | null;
  releaseUrl: string | null;
  assetName: string | null;
  installMode: DesktopUpdateInstallMode | null;
  downloadedBytes: number;
  totalBytes: number;
  percent: number | null;
  downloadedPath: string | null;
  checkedAt: string | null;
  error: string | null;
}

export interface SyncedCompanySkill {
  name: string;
  dirName: string;
  hash: string;
  path: string;
}

export interface SkillsSyncSummary {
  skillsDir: string;
  written: number;
  unchanged: number;
  removed: number;
  healed?: number;
  healedSkills?: string[];
  skippedConflicts: string[];
  skills: SyncedCompanySkill[];
  syncedAt: string;
}

export interface DesktopLocalSettings {
  mirrorEnabled: boolean;
  skillsSyncEnabled: boolean;
  skillsDir: string;
  lastSkillsSync: SkillsSyncSummary | null;
  companionUrl: string | null;
  runtimeMode: 'companion' | 'electron';
}

export interface UpdateLocalSettingsInput {
  mirrorEnabled?: boolean;
  skillsSyncEnabled?: boolean;
  skillsDir?: string;
}

export type LocalFileKind = 'dir' | 'markdown' | 'image' | 'pdf' | 'text' | 'binary';

export interface LocalFileRoot {
  id: string;
  label: string;
  path: string;
  kind: 'mirror' | 'watched';
  exists: boolean;
}

export interface LocalFileEntry {
  name: string;
  path: string;
  relativePath: string;
  isDir: boolean;
  size: number;
  modifiedAt: string;
  ext: string;
  kind: LocalFileKind;
}

export interface LocalDirListing {
  rootPath: string;
  dirPath: string;
  relativePath: string;
  entries: LocalFileEntry[];
}

export interface LocalMirrorRecordRef {
  collection: 'jobs' | 'projects';
  id: string;
}

export interface LocalFilePreview {
  kind: Exclude<LocalFileKind, 'dir'>;
  name: string;
  path: string;
  size: number;
  modifiedAt: string;
  mimeType: string;
  text?: string;
  dataUrl?: string;
  truncated?: boolean;
  mirrorRecord?: LocalMirrorRecordRef | null;
}

export interface LocalFileBytesResult {
  name: string;
  mimeType: string;
  size: number;
  base64: string;
}

export interface ListLocalDirInput {
  dirPath: string;
  showHidden?: boolean;
}

export interface PickLocalRootResult {
  canceled: boolean;
  root?: LocalFileRoot;
  roots: LocalFileRoot[];
}

export interface RemoveLocalRootResult {
  ok: true;
  roots: LocalFileRoot[];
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
  listMailRules(): Promise<LocalMailRule[]>;
  addMailRule(input: AddMailRuleInput): Promise<AddMailRuleResult>;
  deleteMailRule(id: string): Promise<{ ok: true }>;
  linkThreadRecord(input: LinkThreadRecordInput): Promise<LocalThreadLink>;
  unlinkThreadRecord(input: LinkThreadRecordInput): Promise<{ ok: true }>;
  listThreadLinks(threadId: string): Promise<LocalThreadLink[]>;
  listLinkedThreadsForRecord(input: ListLinkedThreadsInput): Promise<LocalMailThread[]>;
  listCandidateThreadsForRecord(input: ListCandidateThreadsInput): Promise<CandidateThreadMatch[]>;
  markThreadTriaged(threadId: string): Promise<LocalMailThread>;
  getMcpInfo(): Promise<DesktopMcpInfo>;
  getImapConfig(): Promise<DesktopImapConfig>;
  testAndConnectImap(input: ConnectImapInput): Promise<ConnectImapResult>;
  disconnectImap(): Promise<{ ok: true }>;
  syncMailNow(): Promise<MailSyncNowResult>;
  getMailSyncProgress(): Promise<MailSyncProgress>;
  onMailSyncProgress?: (listener: (progress: MailSyncProgress) => void) => () => void;
  getGmailConfig(): Promise<DesktopGmailConfig>;
  setGmailConfig(input: SetGmailConfigInput): Promise<SetGmailConfigResult>;
  connectGmail(): Promise<{ email: string }>;
  disconnectGmail(): Promise<{ ok: true }>;
  syncGmailNow(): Promise<GmailSyncResult>;
  syncMirrorNow(snapshot: DbSnapshotInput): Promise<MirrorSyncNowResult>;
  pushDbSnapshot(snapshot: DbSnapshotInput): Promise<{ ok: true }>;
  beginAuthHandoff(): Promise<DesktopAuthHandoffStart>;
  finishAuthHandoff(input: DesktopAuthHandoffInput): Promise<DesktopAuthHandoffResult>;
  cancelAuthHandoff?: () => Promise<{ ok: true }>;
  authStorageGet?: (key: string) => Promise<string | null>;
  authStorageSet?: (key: string, value: string) => Promise<{ ok: true }>;
  authStorageRemove?: (key: string) => Promise<{ ok: true }>;
  getDesktopUpdateState?: () => Promise<DesktopUpdateState>;
  checkDesktopUpdate?: () => Promise<DesktopUpdateState>;
  installDesktopUpdate?: () => Promise<DesktopUpdateState>;
  onDesktopUpdateState?: (listener: (state: DesktopUpdateState) => void) => () => void;
  getLocalSettings?: () => Promise<DesktopLocalSettings>;
  setLocalSettings?: (patch: UpdateLocalSettingsInput) => Promise<DesktopLocalSettings>;
  syncSkillsNow?: (snapshot: DbSnapshotInput) => Promise<SkillsSyncSummary>;
  quitCompanion?: () => Promise<{ ok: true }>;
  openInBrowser?: (path?: string) => Promise<{ ok: true }>;
  openDesktopWindow?: (path?: string) => Promise<{ ok: true }>;
  listLocalRoots(): Promise<LocalFileRoot[]>;
  pickAndAddLocalRoot(): Promise<PickLocalRootResult>;
  removeLocalRoot(rootId: string): Promise<RemoveLocalRootResult>;
  listLocalDir(input: ListLocalDirInput): Promise<LocalDirListing>;
  readLocalFilePreview(filePath: string): Promise<LocalFilePreview>;
  readLocalFileBytes(filePath: string): Promise<LocalFileBytesResult>;
  openLocalPath(targetPath: string): Promise<{ ok: true }>;
  revealLocalPath(targetPath: string): Promise<{ ok: true }>;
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
  listMailRules: 'buildtrack:list-mail-rules',
  addMailRule: 'buildtrack:add-mail-rule',
  deleteMailRule: 'buildtrack:delete-mail-rule',
  linkThreadRecord: 'buildtrack:link-thread-record',
  unlinkThreadRecord: 'buildtrack:unlink-thread-record',
  listThreadLinks: 'buildtrack:list-thread-links',
  listLinkedThreadsForRecord: 'buildtrack:list-linked-threads-for-record',
  listCandidateThreadsForRecord: 'buildtrack:list-candidate-threads-for-record',
  markThreadTriaged: 'buildtrack:mark-thread-triaged',
  getMcpInfo: 'buildtrack:get-mcp-info',
  getImapConfig: 'buildtrack:get-imap-config',
  testAndConnectImap: 'buildtrack:test-and-connect-imap',
  disconnectImap: 'buildtrack:disconnect-imap',
  syncMailNow: 'buildtrack:sync-mail-now',
  getMailSyncProgress: 'buildtrack:get-mail-sync-progress',
  getGmailConfig: 'buildtrack:get-gmail-config',
  setGmailConfig: 'buildtrack:set-gmail-config',
  connectGmail: 'buildtrack:connect-gmail',
  disconnectGmail: 'buildtrack:disconnect-gmail',
  syncGmailNow: 'buildtrack:sync-gmail-now',
  syncMirrorNow: 'buildtrack:sync-mirror-now',
  pushDbSnapshot: 'buildtrack:push-db-snapshot',
  beginAuthHandoff: 'buildtrack:begin-auth-handoff',
  finishAuthHandoff: 'buildtrack:finish-auth-handoff',
  cancelAuthHandoff: 'buildtrack:cancel-auth-handoff',
  authStorageGet: 'buildtrack:auth-storage-get',
  authStorageSet: 'buildtrack:auth-storage-set',
  authStorageRemove: 'buildtrack:auth-storage-remove',
  getDesktopUpdateState: 'buildtrack:get-desktop-update-state',
  checkDesktopUpdate: 'buildtrack:check-desktop-update',
  installDesktopUpdate: 'buildtrack:install-desktop-update',
  getLocalSettings: 'buildtrack:get-local-settings',
  setLocalSettings: 'buildtrack:set-local-settings',
  syncSkillsNow: 'buildtrack:sync-skills-now',
  quitCompanion: 'buildtrack:quit-companion',
  openInBrowser: 'buildtrack:open-in-browser',
  openDesktopWindow: 'buildtrack:open-desktop-window',
  listLocalRoots: 'buildtrack:list-local-roots',
  pickAndAddLocalRoot: 'buildtrack:pick-and-add-local-root',
  removeLocalRoot: 'buildtrack:remove-local-root',
  listLocalDir: 'buildtrack:list-local-dir',
  readLocalFilePreview: 'buildtrack:read-local-file-preview',
  readLocalFileBytes: 'buildtrack:read-local-file-bytes',
  openLocalPath: 'buildtrack:open-local-path',
  revealLocalPath: 'buildtrack:reveal-local-path',
} as const;

let activeCompanionBridge: DesktopBridge | undefined;
const bridgeListeners = new Set<() => void>();

export function setCompanionBridge(bridge: DesktopBridge | undefined): void {
  if (activeCompanionBridge === bridge) return;
  activeCompanionBridge = bridge;
  for (const listener of bridgeListeners) {
    try {
      listener();
    } catch {
      /* ignore subscriber errors */
    }
  }
}

export function subscribeDesktopBridge(listener: () => void): () => void {
  bridgeListeners.add(listener);
  return () => {
    bridgeListeners.delete(listener);
  };
}

export function hasElectronPreloadBridge(): boolean {
  const bridge = (globalThis as { buildtrackDesktop?: unknown }).buildtrackDesktop;
  return Boolean(bridge && typeof bridge === 'object');
}

export function isCompanionMode(): boolean {
  return !hasElectronPreloadBridge() && activeCompanionBridge !== undefined;
}

export function desktop(): DesktopBridge | undefined {
  const preload = (globalThis as { buildtrackDesktop?: unknown }).buildtrackDesktop;
  if (preload && typeof preload === 'object') return preload as DesktopBridge;
  return activeCompanionBridge;
}

export function isDesktop(): boolean {
  return desktop() !== undefined;
}
