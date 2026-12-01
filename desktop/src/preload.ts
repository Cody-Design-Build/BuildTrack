import { contextBridge, ipcRenderer } from 'electron';
import {
  DESKTOP_CHANNELS,
  type DesktopBridge,
  type LinkThreadInput,
  type ListThreadsOptions,
  type ListTriageOptions,
  type SendReplyInput,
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
};

contextBridge.exposeInMainWorld('buildtrackDesktop', bridge);
