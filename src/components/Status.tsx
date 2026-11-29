// Status labels shared by every list and record page.
import { JOB_STATUSES, type JobStatus } from '../data';
import { tone } from '../colors';
import { cn } from '@/lib/utils';

/** A coloured status label, e.g. "Approved" or "Paid". */
export function Pill({ label, color: c }: { label: string; color: string }) {
  return (
    <span
      className="inline-flex min-w-0 max-w-full items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium"
      style={{ background: `color-mix(in oklab, ${tone(c)} 15%, transparent)`, color: `color-mix(in oklab, ${tone(c)} 78%, var(--foreground))` }}
    >
      <span className="size-1.5 shrink-0 rounded-full" style={{ background: tone(c) }} />
      <span className="truncate">{label}</span>
    </span>
  );
}

/** A job's status as a coloured dot. */
export function StatusDot({ status, className }: { status: JobStatus; className?: string }) {
  return <span className={cn('size-2 shrink-0 rounded-full', className)} style={{ background: tone(JOB_STATUSES.find((s) => s.name === status)?.color) }} />;
}
