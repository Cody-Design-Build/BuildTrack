import { contextBridge, ipcRenderer } from 'electron';
import {
  DESKTOP_CHANNELS,
  type DbSnapshotInput,
  type DesktopBridge,
  type LinkThreadInput,
  type ListThreadsOptions,
  type ListTriageOptions,
  type SendReplyInput,
  type SetGmailConfigInput,
  type TriageResolution,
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
  getMcpInfo: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getMcpInfo),
  getGmailConfig: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getGmailConfig),
  setGmailConfig: (input: SetGmailConfigInput) => ipcRenderer.invoke(DESKTOP_CHANNELS.setGmailConfig, input),
  connectGmail: () => ipcRenderer.invoke(DESKTOP_CHANNELS.connectGmail),
  disconnectGmail: () => ipcRenderer.invoke(DESKTOP_CHANNELS.disconnectGmail),
  syncGmailNow: () => ipcRenderer.invoke(DESKTOP_CHANNELS.syncGmailNow),
  syncMirrorNow: (snapshot: DbSnapshotInput) => ipcRenderer.invoke(DESKTOP_CHANNELS.syncMirrorNow, snapshot),
  pushDbSnapshot: (snapshot: DbSnapshotInput) => ipcRenderer.invoke(DESKTOP_CHANNELS.pushDbSnapshot, snapshot),
};

contextBridge.exposeInMainWorld('buildtrackDesktop', bridge);
