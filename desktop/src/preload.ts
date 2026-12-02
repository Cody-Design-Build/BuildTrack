import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  DESKTOP_CHANNELS,
  type AddMailRuleInput,
  type ConnectImapInput,
  type DbSnapshotInput,
  type DesktopAuthHandoffInput,
  type DesktopBridge,
  type DesktopUpdateState,
  type LinkThreadInput,
  type LinkThreadRecordInput,
  type ListCandidateThreadsInput,
  type ListLinkedThreadsInput,
  type ListLocalDirInput,
  type ListThreadsOptions,
  type ListTriageOptions,
  type MailSyncProgress,
  type SendReplyInput,
  type SetGmailConfigInput,
  type TriageResolution,
  type UpdateLocalSettingsInput,
} from '../../src/desktop';

const bridge: DesktopBridge = {
  ping: () => ipcRenderer.invoke(DESKTOP_CHANNELS.ping),
  getStatus: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getStatus),
  getWorkspacePath: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getWorkspacePath),
  setWorkspacePath: (path: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.setWorkspacePath, path),
  listTriage: (options?: ListTriageOptions) => ipcRenderer.invoke(DESKTOP_CHANNELS.listTriage, options),
  resolveTriage: (id: string, resolution: TriageResolution) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.resolveTriage, id, resolution),
  listThreads: (options?: ListThreadsOptions) => ipcRenderer.invoke(DESKTOP_CHANNELS.listThreads, options),
  getThreadMessages: (threadId: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.getThreadMessages, threadId),
  sendReply: (input: SendReplyInput) => ipcRenderer.invoke(DESKTOP_CHANNELS.sendReply, input),
  linkThread: (threadId: string, link: LinkThreadInput) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.linkThread, threadId, link),
  listMailRules: () => ipcRenderer.invoke(DESKTOP_CHANNELS.listMailRules),
  addMailRule: (input: AddMailRuleInput) => ipcRenderer.invoke(DESKTOP_CHANNELS.addMailRule, input),
  deleteMailRule: (id: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.deleteMailRule, id),
  linkThreadRecord: (input: LinkThreadRecordInput) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.linkThreadRecord, input),
  unlinkThreadRecord: (input: LinkThreadRecordInput) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.unlinkThreadRecord, input),
  listThreadLinks: (threadId: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.listThreadLinks, threadId),
  listLinkedThreadsForRecord: (input: ListLinkedThreadsInput) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.listLinkedThreadsForRecord, input),
  listCandidateThreadsForRecord: (input: ListCandidateThreadsInput) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.listCandidateThreadsForRecord, input),
  markThreadTriaged: (threadId: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.markThreadTriaged, threadId),
  getMcpInfo: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getMcpInfo),
  getImapConfig: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getImapConfig),
  testAndConnectImap: (input: ConnectImapInput) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.testAndConnectImap, input),
  disconnectImap: () => ipcRenderer.invoke(DESKTOP_CHANNELS.disconnectImap),
  syncMailNow: () => ipcRenderer.invoke(DESKTOP_CHANNELS.syncMailNow),
  getMailSyncProgress: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getMailSyncProgress),
  onMailSyncProgress: (listener: (progress: MailSyncProgress) => void) => {
    const handler = (_event: IpcRendererEvent, progress: MailSyncProgress) => {
      listener(progress);
    };
    ipcRenderer.on('desktop:mailSyncProgress', handler);
    return () => {
      ipcRenderer.removeListener('desktop:mailSyncProgress', handler);
    };
  },
  getGmailConfig: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getGmailConfig),
  setGmailConfig: (input: SetGmailConfigInput) => ipcRenderer.invoke(DESKTOP_CHANNELS.setGmailConfig, input),
  connectGmail: () => ipcRenderer.invoke(DESKTOP_CHANNELS.connectGmail),
  disconnectGmail: () => ipcRenderer.invoke(DESKTOP_CHANNELS.disconnectGmail),
  syncGmailNow: () => ipcRenderer.invoke(DESKTOP_CHANNELS.syncGmailNow),
  syncMirrorNow: (snapshot: DbSnapshotInput) => ipcRenderer.invoke(DESKTOP_CHANNELS.syncMirrorNow, snapshot),
  pushDbSnapshot: (snapshot: DbSnapshotInput) => ipcRenderer.invoke(DESKTOP_CHANNELS.pushDbSnapshot, snapshot),
  beginAuthHandoff: () => ipcRenderer.invoke(DESKTOP_CHANNELS.beginAuthHandoff),
  finishAuthHandoff: (input: DesktopAuthHandoffInput) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.finishAuthHandoff, input),
  cancelAuthHandoff: () => ipcRenderer.invoke(DESKTOP_CHANNELS.cancelAuthHandoff),
  authStorageGet: (key: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.authStorageGet, key),
  authStorageSet: (key: string, value: string) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.authStorageSet, key, value),
  authStorageRemove: (key: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.authStorageRemove, key),
  getDesktopUpdateState: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getDesktopUpdateState),
  checkDesktopUpdate: () => ipcRenderer.invoke(DESKTOP_CHANNELS.checkDesktopUpdate),
  installDesktopUpdate: () => ipcRenderer.invoke(DESKTOP_CHANNELS.installDesktopUpdate),
  onDesktopUpdateState: (listener: (state: DesktopUpdateState) => void) => {
    const handler = (_event: IpcRendererEvent, state: DesktopUpdateState) => {
      listener(state);
    };
    ipcRenderer.on('desktop:updateState', handler);
    return () => {
      ipcRenderer.removeListener('desktop:updateState', handler);
    };
  },
  getLocalSettings: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getLocalSettings),
  setLocalSettings: (patch: UpdateLocalSettingsInput) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setLocalSettings, patch),
  syncSkillsNow: (snapshot: DbSnapshotInput) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.syncSkillsNow, snapshot),
  quitCompanion: () => ipcRenderer.invoke(DESKTOP_CHANNELS.quitCompanion),
  openInBrowser: (path?: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.openInBrowser, path),
  openDesktopWindow: (path?: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.openDesktopWindow, path),
  listLocalRoots: () => ipcRenderer.invoke(DESKTOP_CHANNELS.listLocalRoots),
  pickAndAddLocalRoot: () => ipcRenderer.invoke(DESKTOP_CHANNELS.pickAndAddLocalRoot),
  removeLocalRoot: (rootId: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.removeLocalRoot, rootId),
  listLocalDir: (input: ListLocalDirInput) => ipcRenderer.invoke(DESKTOP_CHANNELS.listLocalDir, input),
  readLocalFilePreview: (filePath: string) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.readLocalFilePreview, filePath),
  readLocalFileBytes: (filePath: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.readLocalFileBytes, filePath),
  openLocalPath: (targetPath: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.openLocalPath, targetPath),
  revealLocalPath: (targetPath: string) => ipcRenderer.invoke(DESKTOP_CHANNELS.revealLocalPath, targetPath),
};

contextBridge.exposeInMainWorld('buildtrackDesktop', bridge);
