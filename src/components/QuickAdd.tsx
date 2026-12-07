import { useState } from 'react';
import { Wrench, User, Building2, Users } from 'lucide-react';
import { Modal } from './Layout';
import { JobForm } from './Forms';
import { ContactCreatorModal } from './ContactCreatorModal';
import { useSlot } from '../plugins/registry';
import type { QuickAddItem } from '../plugins/sdk';

const QuickPerson = ({ onClose }: { onClose: () => void }) => (
  <ContactCreatorModal defaultKind="person" onClose={onClose} />
);
const QuickCompany = ({ onClose }: { onClose: () => void }) => (
  <ContactCreatorModal defaultKind="company" onClose={onClose} />
);
const QuickTeam = ({ onClose }: { onClose: () => void }) => (
  <ContactCreatorModal defaultKind="team" onClose={onClose} />
);

const BUILT_IN: QuickAddItem[] = [
  { id: 'job', label: 'Job', icon: Wrench, order: 10, component: JobForm },
  { id: 'person', label: 'Person', icon: User, order: 30, component: QuickPerson },
  { id: 'account', label: 'Company', icon: Building2, order: 40, component: QuickCompany },
  { id: 'team', label: 'Team', icon: Users, order: 45, component: QuickTeam },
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
