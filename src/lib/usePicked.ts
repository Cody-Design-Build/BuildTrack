import { useState } from 'react';

/** Ids ticked in a checkbox list, and a function that ticks or unticks one. */
export function usePicked(initial: () => Iterable<string> = () => []): [Set<string>, (id: string) => void] {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(initial()));
  const toggle = (id: string) => setPicked((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  return [picked, toggle];
}
