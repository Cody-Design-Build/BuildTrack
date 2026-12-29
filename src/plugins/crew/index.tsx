import { lazy, Suspense } from 'react';
import { UsersRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useStore } from '../../store';
import { definePlugin } from '../sdk';
import base from './base';
import { previewKey } from './sample';

const Crew = lazy(() => import('./Crew'));
const Plans = lazy(() => import('./Plans'));
function EmployeeCrew({ partyId }: { partyId: string }) {
  const { db } = useStore();
  if (!db.people.find((p) => p.id === partyId)?.isEmployee) return null;
  return (
    <Link className="btn" to={'/crew?person=' + encodeURIComponent(partyId)}>
      <UsersRound size={15} />
      Crew profile
    </Link>
  );
}
export default definePlugin({
  ...base,
  resetPreview: () => localStorage.removeItem(previewKey),
  nav: [{ to: '/crew', label: 'Crew', icon: UsersRound, group: 'operations', order: 51 }],
  routes: [
    {
      path: '/crew',
      component: () => (
        <Suspense fallback="Loading crew…">
          <Crew />
        </Suspense>
      ),
    },
  ],
  jobTabs: [
    {
      id: 'crew',
      label: 'Crew',
      order: 71,
      component: ({ job }) => (
        <Suspense fallback="Loading crew…">
          <Crew jobId={job.id} />
        </Suspense>
      ),
    },
  ],
  partyActions: [{ id: 'crew', order: 42, component: EmployeeCrew }],
  scheduleActions: [
    {
      id: 'crew',
      order: 10,
      component: () => (
        <Suspense fallback={null}>
          <Plans />
        </Suspense>
      ),
    },
  ],
});
