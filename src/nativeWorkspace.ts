import { workspaceOrigin } from './companyLogin';
import type { ContextAction } from './components/AgentContext';
import { cloud, currentCompany } from './cloud';

const workspaceURL = workspaceOrigin(import.meta.env.VITE_WORKSPACE_URL);
export const hostedAgent = !!cloud && !!workspaceURL;
const gateway = workspaceURL + '/native/';

export class WorkspaceError extends Error {
  constructor(readonly status: number) {
    super(status===409?'This item changed. Reopen it before saving.':status===403?'Access denied. Check your workspace permissions.':status===400?'Check the fields, file size and required skill.':'Agent request failed. Check your connection and try again.');
  }
}

export async function hostedRequest(path: ToolPath | ContextAction | 'auth/handoff' | 'auth/logout' | 'auth/codex' | 'api' | 'api/send' | 'api/stop',
  user: string, body?: object, workspace = '', bearer?: string) {
  if (!hostedAgent || !user) throw Error('Invalid workspace');
  const headers = new Headers({ 'X-BuildTrack-User': user });
  if (bearer) {
    const company = currentCompany();
    if (!company) throw Error('No company');
    headers.set('Authorization', 'Bearer ' + bearer);
    headers.set('X-BuildTrack-Company', company);
  }
  if (workspace) headers.set('X-Workspace', workspace);
  if (body) headers.set('Content-Type', 'application/json');
  const response = await fetch(gateway + path, {
    method: body || bearer ? 'POST' : 'GET', headers, body: JSON.stringify(body),
    credentials: 'include', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(path === 'auth/logout' ? 3000 : path === 'api/send' ? 100000 : path === 'api' ? 20000 : 65000),
  });
  if (!response.ok && path === 'api/terminal' && response.headers.get('X-Employee')) {
    const problem: unknown = await response.json().catch(() => null);
    if (problem && typeof problem === 'object' && 'error' in problem && typeof problem.error === 'string') {
      throw Error(problem.error);
    }
  }
  if (!response.ok) throw new WorkspaceError(response.status);
  return response;
}

export async function closeNativeWorkspace() {
  if (!hostedAgent || !cloud) return;
  const { data } = await cloud.auth.getSession();
  if (data.session) await hostedRequest('auth/logout', data.session.user.id, {});
}

export type ToolPath = 'api/memory' | 'api/terminal' | 'api/skills' | 'api/action' | 'auth/me' | 'api/workflows' | 'api/reviews' | 'api/copies' | 'api/invite'
  | 'api/admin/catalog' | 'api/admin/reviews' | 'api/admin/drafts'
  | `api/admin/drafts/${string}`;
export type ToolRequest = <T>(path:ToolPath, body?:object)=>Promise<T>;


// Settings can load after workspace sign-in, even before the member connects Codex.
export async function openAgentSettings<T>(path: 'api/skills' | 'api/memory', active: () => boolean) {
  if (!cloud) throw Error('Sign in again.');
  const { data: { session } } = await cloud.auth.getSession();
  if (!active() || !session?.user.email) throw Error('Sign in again.');
  const { id, email } = session.user;
  const request: ToolRequest = async (route, body) => {
    const response = await hostedRequest(route, id, body);
    if (response.headers.get('X-Employee')?.toLowerCase() !== email.toLowerCase())
      throw Error('Account changed. Reload Settings.');
    return response.json();
  };
  try {
    return { request, data: await request<T>(path) };
  } catch (error) {
    if (!active() || !(error instanceof WorkspaceError) || error.status !== 401) throw error;
    await hostedRequest('auth/handoff', id, undefined, '', session.access_token);
    return { request, data: await request<T>(path) };
  }
}
