import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { StatusDot } from '../../components/Status';
import { JOB_STATUSES, type Job, type JobStatus } from '../../data';
import { useStore } from '../../store';

export function JobStatusSelect({ job }: { job: Job }) {
  const { update } = useStore();
  const changeStatus = (status: JobStatus) => {
    if (status === job.status) return;
    update(
      (d) => ({ ...d, jobs: d.jobs.map((j) => j.id === job.id ? { ...j, status } : j) }),
      { label: `Moved ${job.name} to ${status}`, toast: true },
    );
  };

  return (
    <Select value={job.status} onValueChange={(v) => changeStatus(v as JobStatus)}>
      <SelectTrigger
        className="h-7 w-auto gap-1.5 rounded-full border-border/80 bg-background px-2.5 text-xs font-medium shadow-none hover:bg-muted/60"
        aria-label={`Status for ${job.name}`}
      >
        <SelectValue>
          <span className="inline-flex items-center gap-1.5">
            <StatusDot status={job.status} className="size-1.5" />
            <span>{job.status}</span>
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {JOB_STATUSES.map((st) => (
          <SelectItem key={st.name} value={st.name}>
            <StatusDot status={st.name} /> {st.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
