import { useState } from 'react';
import { Wrench, User, Building2 } from 'lucide-react';
import { Modal } from './Layout';
import { AccountForm, JobForm, PersonForm } from './Forms';
import { useSlot } from '../plugins/registry';
import type { QuickAddItem } from '../plugins/sdk';

const BUILT_IN: QuickAddItem[] = [
  { id: 'job', label: 'Job', icon: Wrench, order: 10, component: JobForm },
  { id: 'person', label: 'Person', icon: User, order: 30, component: PersonForm },
  { id: 'account', label: 'Account', icon: Building2, order: 40, component: AccountForm },
];

/** Home's New menu: the core records, and whatever plugins that are on add (`quickAdd`). */
export function QuickAdd({ onClose }: { onClose: () => void }) {
  const [what, setWhat] = useState('');
  const entries = [...BUILT_IN, ...useSlot('quickAdd')].sort((a, b) => a.order - b.order);
  const chosen = entries.find((e) => e.id === what);
  if (chosen) return <chosen.component onClose={onClose} />;
  return (
    <Modal title="Add new" onClose={onClose}>
      <div className="quick-grid">
        {entries.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" className="quick" onClick={() => setWhat(id)}><Icon size={20} /> {label}</button>
        ))}
      </div>
    </Modal>
  );
}
