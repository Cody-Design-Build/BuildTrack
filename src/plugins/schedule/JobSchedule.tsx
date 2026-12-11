// The Schedule tab on a job.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useStoreOf } from '../../store';
import type { Job } from '../../data';
import { meOf } from '../../model';
import type { ScheduleEntry, ScheduleDb } from './types';
import {
  ScheduleEntryForm,
  ScheduleLayerToggles,
  ScheduleTable,
  scheduledProjectItems,
  scheduledTaskItems,
  useScheduleLayerToggles,
} from './Schedule';

export function JobSchedule({ job }: { job: Job }) {
  const { db } = useStoreOf<ScheduleDb>();
  const [editing, setEditing] = useState<ScheduleEntry | 'new' | null>(null);
  const layers = useScheduleLayerToggles();
  const me = meOf(db);
  const entries = [
    ...db.scheduleEntries.filter((t) => t.jobId === job.id),
    ...(layers.showProjects ? scheduledProjectItems(db, job.id) : []),
    ...(layers.showTasks ? scheduledTaskItems(db, me?.id, job.id) : []),
  ].sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));
  return (
    <div>
      <div className="toolbar j-tab-bar">
        <button type="button" className="btn" onClick={() => setEditing('new')}><Plus size={14} /> Schedule Entry</button>
        <ScheduleLayerToggles {...layers} />
        <span className="grow" />
        <Link to="/schedule" className="btn">See all jobs on the schedule</Link>
      </div>
      <ScheduleTable entries={entries} onEdit={setEditing} />
      {editing && <ScheduleEntryForm entry={editing === 'new' ? undefined : editing} presetJobId={job.id} onClose={() => setEditing(null)} />}
    </div>
  );
}
