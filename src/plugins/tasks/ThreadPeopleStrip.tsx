// Clickable "People in thread" strip with one-click Add to CRM and Permanent Job Link popovers.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Briefcase,
  Building2,
  User,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { buildPerson, putPerson } from '../../contacts';
import { JOB_ROLES, type Job, type JobLink } from '../../data';
import type { MailLinkCollection } from '../../desktop';
import { putJobLink, whyNotJobLink } from '../../jobs';
import { useStoreOf } from '../../store';
import { jobHref } from '../../urls';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  dispatchTriageChanged,
  extractEmailAddress,
  splitNameFromEmail,
  type ThreadParticipantSummary,
} from './triage-helpers';
import type { TasksDb } from './types';

export interface ThreadPeopleStripProps {
  participants: readonly ThreadParticipantSummary[];
  linkedJobId?: string;
  linkedJobIds: ReadonlySet<string>;
  busy: boolean;
  onLinkRecords: (
    records: readonly { collection: MailLinkCollection; recordId: string }[],
  ) => Promise<void> | void;
  onFeedback: (message: string) => void;
}

interface ResolvedJobLinkEntry {
  id: string;
  jobId: string;
  jobName: string;
  role: string;
  direct: boolean;
  viaCompanyName?: string;
}

function JobSelectOptions({
  activeJobs,
  completedJobs,
}: {
  activeJobs: readonly Job[];
  completedJobs: readonly Job[];
}) {
  return (
    <>
      {activeJobs.length > 0 && (
        <optgroup label="Active jobs">
          {activeJobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name}
            </option>
          ))}
        </optgroup>
      )}
      {completedJobs.length > 0 && (
        <optgroup label="Completed">
          {completedJobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );
}

function UnknownParticipantChip({
  participant,
  db,
  activeJobs,
  completedJobs,
  sortedAccounts,
  roleOptions,
  linkedJobId,
  linkedJobIds,
  busy,
  onLinkRecords,
  onFeedback,
}: {
  participant: ThreadParticipantSummary;
  db: TasksDb;
  activeJobs: readonly Job[];
  completedJobs: readonly Job[];
  sortedAccounts: readonly { id: string; name: string }[];
  roleOptions: readonly string[];
  linkedJobId?: string;
  linkedJobIds: ReadonlySet<string>;
  busy: boolean;
  onLinkRecords: ThreadPeopleStripProps['onLinkRecords'];
  onFeedback: (message: string) => void;
}) {
  const { update } = useStoreOf<TasksDb>();
  const [open, setOpen] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [accountId, setAccountId] = useState('');
  const [jobId, setJobId] = useState('');
  const [role, setRole] = useState('Customer');

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      const parsed = splitNameFromEmail(participant.displayName, participant.email);
      setFirstName(parsed.firstName);
      setLastName(parsed.lastName);
      setEmail(participant.email);
      setAccountId('');
      setJobId(linkedJobId && db.jobs.some((j) => j.id === linkedJobId) ? linkedJobId : '');
      setRole('Customer');
    }
    setOpen(nextOpen);
  };

  const fullName = `${firstName} ${lastName}`.trim();
  const cleanEmail = extractEmailAddress(email);
  const dupByEmail = cleanEmail
    ? db.people.find((p) => extractEmailAddress(p.email) === cleanEmail)
    : undefined;
  const jobLinkWarn = jobId
    ? whyNotJobLink(db, { jobId, partyId: '__new__', role })
    : '';
  const canSubmit = Boolean(fullName) && !jobLinkWarn && !busy;

  const handleSubmit = () => {
    if (!canSubmit) return;
    const person = buildPerson({
      firstName,
      lastName,
      email,
    });
    update((d) => {
      let next = putPerson(
        d,
        person,
        accountId ? { accountId } : undefined,
      ) as TasksDb;
      if (jobId && role.trim()) {
        next = putJobLink(next, {
          jobId,
          partyId: person.id,
          role,
        }) as TasksDb;
      }
      return next;
    });

    const toLink: { collection: MailLinkCollection; recordId: string }[] = [
      { collection: 'people', recordId: person.id },
    ];
    if (jobId && !linkedJobIds.has(jobId)) {
      toLink.push({ collection: 'jobs', recordId: jobId });
    }
    void onLinkRecords(toLink);
    dispatchTriageChanged();

    const jobName = jobId ? db.jobs.find((j) => j.id === jobId)?.name : undefined;
    onFeedback(
      jobName
        ? `Added ${fullName} to CRM and linked to ${jobName} (${role.trim()}).`
        : `Added ${fullName} to CRM and linked to this thread.`,
    );
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={`${participant.email} — Click to add to BuildTrack CRM`}
          className="inline-flex max-w-64 cursor-pointer items-center gap-1 rounded-full border border-dashed border-border bg-transparent px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-foreground"
        >
          <UserPlus className="size-3 shrink-0 text-primary" />
          <span className="truncate">+ {participant.displayName}</span>
          <span className="shrink-0 text-[10px] text-muted-foreground/80">· Not in CRM</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold text-foreground">Add to CRM</div>
          <button
            type="button"
            aria-label="Close Add to CRM"
            onClick={() => setOpen(false)}
            className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              First name
            </label>
            <Input
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              placeholder="First"
              className="h-8 text-xs"
              autoFocus
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Last name
            </label>
            <Input
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              placeholder="Last"
              className="h-8 text-xs"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
            Email
          </label>
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            className="h-8 text-xs"
          />
          {dupByEmail && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              Note: {`${dupByEmail.firstName} ${dupByEmail.lastName}`.trim() || dupByEmail.email}{' '}
              already uses this email.
            </p>
          )}
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
            Company (optional)
          </label>
          <select
            aria-label="Company (optional)"
            className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-ring"
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
          >
            <option value="">None</option>
            {sortedAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
            Permanently link to job (optional)
          </label>
          <select
            aria-label="Permanently link to job"
            className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-ring"
            value={jobId}
            onChange={(e) => setJobId(e.target.value)}
          >
            <option value="">None</option>
            <JobSelectOptions activeJobs={activeJobs} completedJobs={completedJobs} />
          </select>
        </div>

        {jobId && (
          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Role on job
            </label>
            <select
              aria-label="Role on job"
              className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-ring"
              value={role}
              onChange={(e) => setRole(e.target.value)}
            >
              {roleOptions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
        )}

        {jobLinkWarn && <p className="text-xs text-destructive">{jobLinkWarn}</p>}

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => setOpen(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-7 text-xs"
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            {jobId ? 'Add & link to job' : 'Add to CRM'}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function KnownContactChip({
  participant,
  db,
  activeJobs,
  completedJobs,
  roleOptions,
  linkedJobId,
  linkedJobIds,
  busy,
  onLinkRecords,
  onFeedback,
}: {
  participant: ThreadParticipantSummary;
  db: TasksDb;
  activeJobs: readonly Job[];
  completedJobs: readonly Job[];
  roleOptions: readonly string[];
  linkedJobId?: string;
  linkedJobIds: ReadonlySet<string>;
  busy: boolean;
  onLinkRecords: ThreadPeopleStripProps['onLinkRecords'];
  onFeedback: (message: string) => void;
}) {
  const { update } = useStoreOf<TasksDb>();
  const [open, setOpen] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState('');
  const [role, setRole] = useState('Customer');

  const partyId = participant.recordId!;

  const jobById = useMemo(
    () => new Map(db.jobs.map((j) => [j.id, j] as const)),
    [db.jobs],
  );
  const accountById = useMemo(
    () => new Map(db.accounts.map((a) => [a.id, a] as const)),
    [db.accounts],
  );

  const permanentLinks = useMemo<ResolvedJobLinkEntry[]>(() => {
    const entries: ResolvedJobLinkEntry[] = [];
    const directLinks = db.jobLinks.filter((l) => l.partyId === partyId);
    for (const l of directLinks) {
      const job = jobById.get(l.jobId);
      if (!job) continue;
      entries.push({
        id: l.id,
        jobId: l.jobId,
        jobName: job.name,
        role: l.role,
        direct: true,
      });
    }

    if (participant.kind === 'person') {
      const memberAccounts = db.memberships.filter((m) => m.personId === partyId);
      for (const m of memberAccounts) {
        const company = accountById.get(m.accountId);
        const companyLinks = db.jobLinks.filter((l) => l.partyId === m.accountId);
        for (const l of companyLinks) {
          const job = jobById.get(l.jobId);
          if (!job) continue;
          entries.push({
            id: `${l.id}:via:${m.accountId}`,
            jobId: l.jobId,
            jobName: job.name,
            role: l.role,
            direct: false,
            viaCompanyName: company?.name ?? 'Company',
          });
        }
      }
    }

    return entries;
  }, [db.jobLinks, db.memberships, partyId, participant.kind, jobById, accountById]);

  const directJobIds = useMemo(
    () => new Set(permanentLinks.filter((l) => l.direct).map((l) => l.jobId)),
    [permanentLinks],
  );

  const threadJobRole = useMemo(() => {
    if (!linkedJobId) return undefined;
    const direct = permanentLinks.find((l) => l.direct && l.jobId === linkedJobId);
    if (direct) return direct.role;
    const indirect = permanentLinks.find((l) => l.jobId === linkedJobId);
    return indirect?.role;
  }, [permanentLinks, linkedJobId]);

  const chipTooltip = useMemo(() => {
    const base = `${participant.displayName} <${participant.email}>`;
    if (permanentLinks.length === 0) return `${base} — Click to link to a job`;
    const summary = permanentLinks
      .slice(0, 3)
      .map((l) => `${l.jobName} (${l.role}${l.viaCompanyName ? ` via ${l.viaCompanyName}` : ''})`)
      .join(', ');
    return `${base} · On ${summary}`;
  }, [participant.displayName, participant.email, permanentLinks]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      const defaultJob =
        linkedJobId &&
        db.jobs.some((j) => j.id === linkedJobId) &&
        !directJobIds.has(linkedJobId)
          ? linkedJobId
          : '';
      setSelectedJobId(defaultJob);
      setRole('Customer');
    }
    setOpen(nextOpen);
  };

  const why = selectedJobId
    ? whyNotJobLink(db, { jobId: selectedJobId, partyId, role })
    : '';
  const canLink = Boolean(selectedJobId) && !why && !busy;

  const handleAddJobLink = () => {
    if (!canLink) return;
    update((d) =>
      putJobLink(d, {
        jobId: selectedJobId,
        partyId,
        role,
      }) as TasksDb,
    );
    if (!linkedJobIds.has(selectedJobId)) {
      void onLinkRecords([{ collection: 'jobs', recordId: selectedJobId }]);
    }
    dispatchTriageChanged();
    const jobName = jobById.get(selectedJobId)?.name ?? 'job';
    onFeedback(`Linked ${participant.displayName} to ${jobName} (${role.trim()}).`);
    setOpen(false);
  };

  const handleRemoveDirectLink = (linkId: string, jobName: string) => {
    update((d) => ({
      ...d,
      jobLinks: d.jobLinks.filter((l: JobLink) => l.id !== linkId),
    }));
    dispatchTriageChanged();
    onFeedback(`Removed ${participant.displayName} from ${jobName}.`);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={chipTooltip}
          className="inline-flex max-w-64 cursor-pointer items-center gap-1 rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-xs text-foreground transition-colors hover:border-primary/40 hover:text-primary"
        >
          {participant.kind === 'person' ? (
            <User className="size-3 shrink-0 text-primary" />
          ) : (
            <Building2 className="size-3 shrink-0 text-primary" />
          )}
          <span className="truncate font-medium">{participant.displayName}</span>
          {threadJobRole ? (
            <span className="shrink-0 rounded bg-primary/10 px-1 py-0 text-[10px] font-medium text-primary">
              {threadJobRole}
            </span>
          ) : (
            participant.subtitle && (
              <span className="truncate text-[11px] text-muted-foreground">
                · {participant.subtitle}
              </span>
            )
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-semibold text-foreground">
              {participant.displayName}
            </div>
            <div className="truncate text-[11px] text-muted-foreground">
              {participant.email}
            </div>
            {participant.subtitle && (
              <div className="truncate text-[11px] text-muted-foreground">
                {participant.subtitle}
              </div>
            )}
          </div>
          {participant.href && (
            <Button
              asChild
              type="button"
              size="sm"
              variant="outline"
              className="h-7 shrink-0 gap-1 px-2 text-xs"
              onClick={() => setOpen(false)}
            >
              <Link to={participant.href}>
                <span>Open contact</span>
                <ArrowRight className="size-3" />
              </Link>
            </Button>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Permanent job links
          </div>
          {permanentLinks.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Not permanently linked to any job yet.
            </p>
          ) : (
            <ul className="space-y-1">
              {permanentLinks.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-center justify-between gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2 py-1 text-xs"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <Briefcase className="size-3 shrink-0 text-muted-foreground" />
                    <Link
                      to={jobHref(entry.jobId)}
                      onClick={() => setOpen(false)}
                      className="truncate font-medium text-foreground hover:text-primary hover:underline"
                    >
                      {entry.jobName}
                    </Link>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {entry.role}
                      {entry.viaCompanyName ? ` · via ${entry.viaCompanyName}` : ''}
                    </span>
                    {entry.direct && (
                      <button
                        type="button"
                        aria-label={`Remove ${entry.jobName} link`}
                        onClick={() => handleRemoveDirectLink(entry.id, entry.jobName)}
                        className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-2 border-t border-border pt-2.5">
          <div className="text-[11px] font-medium text-foreground">
            Add to job permanently
          </div>
          <div className="grid grid-cols-1 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-muted-foreground">Job</label>
              <select
                aria-label="Job"
                className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-ring"
                value={selectedJobId}
                onChange={(e) => setSelectedJobId(e.target.value)}
              >
                <option value="">Choose a job…</option>
                <JobSelectOptions activeJobs={activeJobs} completedJobs={completedJobs} />
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-muted-foreground">Role</label>
              <select
                aria-label="Role on job"
                className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-ring"
                value={role}
                onChange={(e) => setRole(e.target.value)}
              >
                {roleOptions.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {selectedJobId && why && (
            <p className="text-xs text-destructive">{why}</p>
          )}

          <p className="text-[11px] leading-snug text-muted-foreground">
            Permanent job contacts automatically link future emails to that job.
          </p>

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              disabled={!canLink}
              onClick={handleAddJobLink}
            >
              Link to job
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function ThreadPeopleStrip({
  participants,
  linkedJobId,
  linkedJobIds,
  busy,
  onLinkRecords,
  onFeedback,
}: ThreadPeopleStripProps) {
  const { db } = useStoreOf<TasksDb>();

  const { activeJobs, completedJobs } = useMemo(() => {
    const active = db.jobs
      .filter((j) => j.status !== 'Completed')
      .sort((a, b) => a.name.localeCompare(b.name));
    const completed = db.jobs
      .filter((j) => j.status === 'Completed')
      .sort((a, b) => a.name.localeCompare(b.name));
    return { activeJobs: active, completedJobs: completed };
  }, [db.jobs]);

  const sortedAccounts = useMemo(
    () => [...db.accounts].sort((a, b) => a.name.localeCompare(b.name)),
    [db.accounts],
  );

  const roleOptions = useMemo(
    () => [...new Set([...JOB_ROLES, ...db.jobLinks.map((l) => l.role).filter(Boolean)])],
    [db.jobLinks],
  );

  if (participants.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
        <Users className="size-3 shrink-0" />
        People:
      </span>
      {participants.map((p) => {
        if ((p.kind === 'person' || p.kind === 'account') && p.recordId) {
          return (
            <KnownContactChip
              key={`${p.kind}:${p.recordId}:${p.email}`}
              participant={p}
              db={db}
              activeJobs={activeJobs}
              completedJobs={completedJobs}
              roleOptions={roleOptions}
              linkedJobId={linkedJobId}
              linkedJobIds={linkedJobIds}
              busy={busy}
              onLinkRecords={onLinkRecords}
              onFeedback={onFeedback}
            />
          );
        }

        if (p.kind === 'self') {
          return (
            <span
              key={p.email}
              title={p.email}
              className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground"
            >
              <span>You</span>
            </span>
          );
        }

        if (p.kind === 'team') {
          return (
            <span
              key={p.email}
              title={`${p.displayName} <${p.email}> · Team`}
              className="inline-flex max-w-52 items-center gap-1 rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 text-xs text-foreground/80"
            >
              <span className="truncate">{p.displayName}</span>
              <span className="text-[10px] text-muted-foreground">Team</span>
            </span>
          );
        }

        return (
          <UnknownParticipantChip
            key={p.email}
            participant={p}
            db={db}
            activeJobs={activeJobs}
            completedJobs={completedJobs}
            sortedAccounts={sortedAccounts}
            roleOptions={roleOptions}
            linkedJobId={linkedJobId}
            linkedJobIds={linkedJobIds}
            busy={busy}
            onLinkRecords={onLinkRecords}
            onFeedback={onFeedback}
          />
        );
      })}
    </div>
  );
}
