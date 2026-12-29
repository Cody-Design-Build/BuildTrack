import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useStore } from '../store';

export function employeeRequest(text: string) {
  return /\b(add|mark|make|designate|set|flag|list|register)\b/i.test(text) && /\bemployees?\b/i.test(text);
}

function words(text: string) {
  return (
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

export function EmployeeContacts({ prompt, close }: { prompt: string; close: () => void }) {
  const { db, update } = useStore();
  const [query, search] = useState('');
  const [selected, select] = useState<string[]>([]);
  const [changed, setChanged] = useState<string[]>([]);
  const terms = words(query);
  const mentioned = new Set(words(prompt));
  const matches = db.people.filter((p) => {
    const name = p.firstName + ' ' + p.lastName;
    if (terms.length) {
      const fields = words(name + ' ' + (p.email || ''));
      return terms.every((term) => fields.some((word) => word.startsWith(term)));
    }
    return !prompt || words(name).some((word) => word.length > 1 && mentioned.has(word));
  });
  const chosen = db.people.filter((p) => selected.includes(p.id) && !p.isEmployee);
  function mark() {
    const ids = new Set(chosen.map((p) => p.id));
    update(
      (current) => ({
        ...current,
        people: current.people.map((p) => (ids.has(p.id) && !p.isEmployee ? { ...p, isEmployee: true } : p)),
      }),
      { label: 'Mark contacts as employees', toast: true },
    );
    setChanged([...ids]);
    select([]);
  }
  return (
    <section aria-label="Employee contacts" className="w-full min-w-0 max-h-[52dvh] overflow-auto space-y-2 text-sm">
      <div className="flex items-center justify-between">
        <strong>Employee contacts</strong>
        <button type="button" className="btn" onClick={close}>
          Close
        </button>
      </div>
      <p>Choose existing contacts. This only changes the Employee checkbox. No invitations or payroll changes.</p>
      <input
        className="w-full rounded-md border bg-background px-3 py-2"
        aria-label="Search contacts"
        placeholder="Search all contacts by name or email"
        value={query}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault();
        }}
        onChange={(e) => search(e.target.value)}
      />
      <div className="max-h-[28dvh] overflow-auto">
        {matches.slice(0, 50).map((p) => (
          <label key={p.id} className="flex items-center gap-2 border-b py-2">
            {!p.isEmployee && (
              <input
                type="checkbox"
                checked={selected.includes(p.id)}
                onChange={(e) => select(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))}
              />
            )}
            <span className="min-w-0 break-words">
              <span>
                {p.firstName} {p.lastName}
              </span>
              <small className="block text-muted-foreground">{p.email || p.phone || p.id}</small>
            </span>
            {p.isEmployee && <small className="ml-auto">Already an employee</small>}
          </label>
        ))}
        {!matches.length && (
          <p>
            No matches. Try another spelling or{' '}
            <Link to="/contacts?tab=people" className="underline">
              open People
            </Link>
            .
          </p>
        )}
        {matches.length > 50 && <p>Showing the first 50. Refine your search.</p>}
      </div>
      {!!chosen.length && (
        <p>Selected: {chosen.map((p) => [p.firstName, p.lastName, p.email || p.phone || p.id].join(' ')).join(', ')}</p>
      )}
      {!!changed.length && (
        <p role="status">
          {db.people.filter((p) => changed.includes(p.id) && p.isEmployee).length} marked as employees in Contacts.
        </p>
      )}
      <button type="button" className="btn primary" disabled={!chosen.length} onClick={mark}>
        Mark {chosen.length} as {chosen.length === 1 ? 'employee' : 'employees'}
      </button>
    </section>
  );
}
