import { submitReport } from './report';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cloud, currentCompany } from '../../cloud';
import { entry, crewState, type Command, type CrewState, type CrewAction } from './types';
import { applySample, emptyCrew, previewKey as key } from './sample';

async function request(command: Command, revision: number): Promise<CrewState> {
  if (!cloud) {
    const raw = localStorage.getItem(key);
    const state = raw ? crewState.parse(JSON.parse(raw)) : emptyCrew();
    if (command.type === 'read') return state;
    if (state.revision !== revision) throw Error('Crew changed. Refresh and check your entries.');
    const next = applySample(state, command);
    localStorage.setItem(key, JSON.stringify(next));
    return next;
  }
  const company = currentCompany();
  if (!company) throw Error('Select a company first.');
  const { data, error } = await cloud.rpc('crew', {
    p_company: company,
    p_command: command.type === 'read' ? command : { ...command, revision, requestId: crypto.randomUUID() },
  });
  if (error)
    throw Error(
      error.code === 'P0001' ? error.message : 'Could not load or save Crew. Refresh to verify any pending changes.',
    );
  const result = crewState.safeParse(data);
  if (!result.success) throw Error('Unexpected Crew response. Refresh before continuing.');
  return result.data;
}

export function useCrew() {
  const [state, setState] = useState<CrewState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const send = useCallback(
    async (command: CrewAction) => {
      if (pending.current) return false;
      pending.current = true;
      setBusy(true);
      setError('');
      try {
        if (command.type === 'correct') {
          if (!state) return false;
          const { id, reason, replacement } = command;
          const draft = await request({ type: 'transition', ids: [id], status: 'draft', reason }, state.revision);
          try {
            setState(
              replacement
                ? await submitReport(draft, [replacement.row], replacement.source, request, id)
                : await request({ type: 'transition', ids: [id], status: 'cancelled', reason }, draft.revision),
            );
          } catch (error) {
            throw Error(
              'Hours were reopened. Check Board for a draft before retrying. ' +
                (error instanceof Error ? error.message : ''),
            );
          }
        } else if (command.type === 'report') {
          if (!state) return false;
          setState(await submitReport(state, command.rows, command.source, request));
        } else setState(await request(command, state?.revision ?? 0));
        return true;
      } catch (e) {
        if (command.type === 'read') setState(undefined);
        else {
          try {
            setState(await request({ type: 'read' }, 0));
          } catch {
            setState(undefined);
          }
        }
        setError(e instanceof Error ? e.message : 'Crew unavailable');
        return false;
      } finally {
        pending.current = false;
        setBusy(false);
      }
    },
    [state],
  );
  useEffect(() => {
    const refresh = () => void send({ type: 'read' });
    if (!state && !error) refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [state, error, send]);
  return { state, busy, send, error, clearError: () => setError('') };
}

export async function listPlans() {
  if (!cloud) return (await request({ type: 'read' }, 0)).entries.filter((e) => e.status === 'planned');
  const { data, error } = await cloud.rpc('crew', { p_company: currentCompany(), p_command: { type: 'plans' } });
  if (error) throw Error('Crew plans unavailable');
  return entry.array().parse(data);
}
