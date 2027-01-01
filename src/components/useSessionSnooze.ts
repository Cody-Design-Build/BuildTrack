import { useEffect, useState } from 'react';
import type { Session } from './SessionRail';

const day = 24 * 60 * 60 * 1000;

export function useSessionSnooze(workspace: string | undefined, sessions: Session[]) {
  const [deadlines, setDeadlines] = useState(new Map<string,number>());
  const [now, setNow] = useState(Date.now);
  const prefix = 'bt-snooze:' + workspace + ':';

  useEffect(() => {
    if (!workspace) return;
    function read() {
      const next = new Map<string,number>();
      const time = Date.now();
      try {
        for (const session of sessions) {
          const key = prefix + session.id;
          const until = Number(localStorage.getItem(key));
          if (!until) continue;
          if (until <= time || session.settled || session.running || session.error) localStorage.removeItem(key);
          else next.set(session.id,until);
        }
      } catch { return; }
      setNow(time);
      setDeadlines(next);
    }
    read();
    function onStorage(event:StorageEvent) {
      if (!event.key || event.key.startsWith(prefix)) read();
    }
    window.addEventListener('storage',onStorage);
    return () => window.removeEventListener('storage',onStorage);
  },[workspace,prefix,sessions]);

  useEffect(() => {
    if (!deadlines.size) return;
    const delay = Math.min(60_000, ...Array.from(deadlines.values(),until=>until-Date.now()));
    const timer = window.setTimeout(()=>{
      const time = Date.now();
      const next = new Map(deadlines);
      for (const [id,until] of deadlines) {
        if (until > time) continue;
        next.delete(id);
        try {
          const key = prefix+id;
          if (Number(localStorage.getItem(key)) === until) localStorage.removeItem(key);
        } catch { /* Storage may be disabled. */ }
      }
      setNow(time);
      setDeadlines(next);
    },delay);
    return ()=>window.clearTimeout(timer);
  },[deadlines,prefix]);

  function snooze(id:string, enabled:boolean) {
    const time = Date.now();
    const next = new Map(deadlines);
    if (enabled) next.set(id,time+day);
    else next.delete(id);
    try {
      if (enabled) localStorage.setItem(prefix+id,String(time+day));
      else localStorage.removeItem(prefix+id);
    } catch { /* Keep the change in memory when storage is unavailable. */ }
    setNow(time);
    setDeadlines(next);
  }
  return {snooze, remaining:(id:string)=>Math.max(0,(deadlines.get(id) ?? 0)-now)};
}
