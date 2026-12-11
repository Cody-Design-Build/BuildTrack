// The Schedule tab on a job.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useStoreOf } from '../../store';
import type { Job } from '../../data';
import type { ScheduleEntry, ScheduleDb } from './types';
import { ScheduleEntryForm, ScheduleTable, scheduledProjectItems } from './Schedule';

export function JobSchedule({ job }: { job: Job }) {
  const { db } = useStoreOf<ScheduleDb>();
  const [editing, setEditing] = useState<ScheduleEntry | 'new' | null>(null);
  const entries = [
    ...db.scheduleEntries.filter((t) => t.jobId === job.id),
    ...scheduledProjectItems(db).filter((t) => t.jobId === job.id),
  ].sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));
  return (
    <div>
      <div className="toolbar j-tab-bar">
        <button type="button" className="btn" onClick={() => setEditing('new')}><Plus size={14} /> Schedule Entry</button>
        <span className="grow" />
        <Link to="/schedule" className="btn">See all jobs on the schedule</Link>
      </div>
      <ScheduleTable entries={entries} onEdit={setEditing} />
      {editing && <ScheduleEntryForm entry={editing === 'new' ? undefined : editing} presetJobId={job.id} onClose={() => setEditing(null)} />}
    </div>
  );
}
