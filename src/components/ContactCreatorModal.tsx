import { useId, useMemo, useState } from 'react';
import { Building2, Plus, User, Users } from 'lucide-react';
import {
  COMMON_TRADES,
  buildAccount,
  buildPerson,
  buildTeamMember,
  putAccount,
  putPerson,
  putTeamMember,
  splitName,
  whyNotAccountName,
  whyNotTeamMember,
} from '../contacts';
import {
  ACCOUNT_TYPES,
  JOB_ROLES,
  type Job,
  type TeamMember,
} from '../data';
import { putJobLink } from '../jobs';
import { personName } from '../lookups';
import { useStore } from '../store';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Actions } from './Forms';
import { Field, Modal } from './Page';

export type ContactCreatorKind = 'person' | 'company' | 'team';

export type CreatedContactResult =
  | { kind: 'person'; personId: string; accountId?: string; jobId?: string; label: string }
  | { kind: 'account'; accountId: string; personId?: string; jobId?: string; label: string }
  | { kind: 'team'; teamMemberId: string; label: string };

export interface ContactCreatorModalProps {
  onClose: () => void;
  defaultKind?: ContactCreatorKind;
  presetName?: string;
  presetFirstName?: string;
  presetLastName?: string;
  presetEmail?: string;
  presetJobId?: string;
  presetCompanyTypes?: string[];
  editingTeamMember?: TeamMember;
  onCreated?: (result: CreatedContactResult) => void;
}

function defaultJobRoleForTypes(types: readonly string[]): string {
  const lower = new Set(types.map((t) => t.trim().toLowerCase()));
  if (lower.has('subcontractor')) return 'Subcontractor';
  if (lower.has('architect')) return 'Architect';
  if (lower.has('designer')) return 'Designer';
  if (lower.has('engineer')) return 'Engineer';
  if (lower.has('supplier')) return 'Supplier';
  return 'Customer';
}

function cleanPresetLabel(presetName?: string, presetEmail?: string): string {
  const raw = (presetName ?? '').trim();
  const cleanEmail = (presetEmail ?? '').trim().toLowerCase();
  if (raw && !raw.includes('@') && raw.toLowerCase() !== cleanEmail) {
    return raw;
  }
  const source = raw.includes('@') ? raw : cleanEmail;
  if (!source) return '';
  const at = source.indexOf('@');
  const local = at > 0 ? source.slice(0, at) : source;
  return local
    .split(/[._\-+]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function TypeChips({
  allTypes,
  selected,
  onToggle,
  onAddCustom,
}: {
  allTypes: readonly string[];
  selected: readonly string[];
  onToggle: (type: string) => void;
  onAddCustom: (type: string) => void;
}) {
  const [custom, setCustom] = useState('');
  const commitCustom = () => {
    const trimmed = custom.trim();
    if (!trimmed) return;
    onAddCustom(trimmed);
    setCustom('');
  };

  return (
    <div className="chips">
      {allTypes.map((t) => (
        <button
          key={t}
          type="button"
          className={'chip' + (selected.includes(t) ? ' on' : '')}
          onClick={() => onToggle(t)}
        >
          {t}
        </button>
      ))}
      <input
        className="chip-input"
        value={custom}
        onChange={(e) => setCustom(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && custom.trim()) {
            e.preventDefault();
            commitCustom();
          }
        }}
        placeholder="+ Other type"
        aria-label="Add another type"
      />
    </div>
  );
}

function JobLinkFields({
  jobId,
  onJobChange,
  role,
  onRoleChange,
  activeJobs,
  completedJobs,
  roleOptions,
}: {
  jobId: string;
  onJobChange: (id: string) => void;
  role: string;
  onRoleChange: (role: string) => void;
  activeJobs: readonly Job[];
  completedJobs: readonly Job[];
  roleOptions: readonly string[];
}) {
  return (
    <div className="field-row">
      <Field label="Permanently link to job (optional)">
        <select
          aria-label="Permanently link to job"
          value={jobId}
          onChange={(e) => onJobChange(e.target.value)}
        >
          <option value="">None</option>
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
        </select>
      </Field>
      {jobId && (
        <Field label="Role on job">
          <select
            aria-label="Role on job"
            value={role}
            onChange={(e) => onRoleChange(e.target.value)}
          >
            {roleOptions.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </Field>
      )}
    </div>
  );
}

const MODE_TABS: readonly { kind: ContactCreatorKind; label: string; icon: typeof User }[] = [
  { kind: 'person', label: 'Person', icon: User },
  { kind: 'company', label: 'Company', icon: Building2 },
  { kind: 'team', label: 'Team', icon: Users },
];

export function ContactCreatorModal({
  onClose,
  defaultKind = 'person',
  presetName,
  presetFirstName,
  presetLastName,
  presetEmail,
  presetJobId,
  presetCompanyTypes,
  editingTeamMember,
  onCreated,
}: ContactCreatorModalProps) {
  const { db, update } = useStore();
  const tradesListId = useId();

  const initialCleanName = cleanPresetLabel(presetName, presetEmail);
  const initialSplit =
    presetFirstName !== undefined || presetLastName !== undefined
      ? { firstName: presetFirstName ?? '', lastName: presetLastName ?? '' }
      : splitName(initialCleanName);

  const [kind, setKind] = useState<ContactCreatorKind>(
    editingTeamMember ? 'team' : defaultKind,
  );

  // Shared fields preserved smoothly across tab switches
  const [email, setEmail] = useState(editingTeamMember?.email ?? presetEmail ?? '');
  const [phone, setPhone] = useState(editingTeamMember?.phone ?? '');
  const [notes, setNotes] = useState('');
  const [jobId, setJobId] = useState(
    presetJobId && db.jobs.some((j) => j.id === presetJobId) ? presetJobId : '',
  );
  const [jobRole, setJobRole] = useState('Customer');
  const [jobRoleManual, setJobRoleManual] = useState(false);

  // Person tab state
  const [firstName, setFirstName] = useState(initialSplit.firstName);
  const [lastName, setLastName] = useState(initialSplit.lastName);
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [creatingInlineCompany, setCreatingInlineCompany] = useState(false);
  const [inlineCompanyName, setInlineCompanyName] = useState('');
  const [inlineCompanyTypes, setInlineCompanyTypes] = useState<string[]>([]);
  const [inlineCompanyTrade, setInlineCompanyTrade] = useState('');
  const [titleAtCompany, setTitleAtCompany] = useState('');

  // Company tab state
  const [companyName, setCompanyName] = useState(initialCleanName);
  const [companyTypes, setCompanyTypes] = useState<string[]>(presetCompanyTypes ?? []);
  const [companyTrade, setCompanyTrade] = useState('');
  const [companyAddress, setCompanyAddress] = useState('');
  const [addPrimaryPerson, setAddPrimaryPerson] = useState(false);
  const [primaryFirst, setPrimaryFirst] = useState('');
  const [primaryLast, setPrimaryLast] = useState('');
  const [primaryTitle, setPrimaryTitle] = useState('');

  // Team tab state
  const [teamName, setTeamName] = useState(editingTeamMember?.name ?? initialCleanName);
  const [teamTitle, setTeamTitle] = useState(editingTeamMember?.title ?? '');

  const switchKind = (next: ContactCreatorKind) => {
    if (next === kind) return;
    const currentPersonFull = `${firstName} ${lastName}`.trim();
    if (next === 'company' && !companyName.trim()) {
      const carry =
        kind === 'person'
          ? inlineCompanyName.trim() || currentPersonFull
          : teamName.trim();
      if (carry) setCompanyName(carry);
    } else if (next === 'team' && !teamName.trim()) {
      const carry = kind === 'person' ? currentPersonFull : companyName.trim();
      if (carry) setTeamName(carry);
    } else if (next === 'person' && !currentPersonFull) {
      const carry =
        kind === 'team'
          ? teamName.trim()
          : `${primaryFirst} ${primaryLast}`.trim() || companyName.trim();
      if (carry) {
        const s = splitName(carry);
        setFirstName(s.firstName);
        setLastName(s.lastName);
      }
    }
    setKind(next);
  };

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

  const tradeOptions = useMemo(() => {
    const set = new Set<string>(COMMON_TRADES);
    for (const a of db.accounts) {
      const t = a.trade?.trim();
      if (t) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [db.accounts]);

  const roleOptions = useMemo(
    () => [...new Set([...JOB_ROLES, ...db.jobLinks.map((l) => l.role).filter(Boolean)])],
    [db.jobLinks],
  );

  const allAccountTypes = useMemo(
    () => [
      ...new Set([
        ...ACCOUNT_TYPES,
        ...db.accounts.flatMap((a) => a.types),
        ...inlineCompanyTypes,
        ...companyTypes,
      ]),
    ],
    [db.accounts, inlineCompanyTypes, companyTypes],
  );

  // Smart default job role based on company types
  const selectedAccountTypes = useMemo(() => {
    if (kind === 'company') return companyTypes;
    if (creatingInlineCompany) return inlineCompanyTypes;
    if (selectedAccountId) {
      return db.accounts.find((a) => a.id === selectedAccountId)?.types ?? [];
    }
    return [];
  }, [kind, companyTypes, creatingInlineCompany, inlineCompanyTypes, selectedAccountId, db.accounts]);

  const effectiveJobRole = jobRoleManual ? jobRole : defaultJobRoleForTypes(selectedAccountTypes);

  // Validations
  const personFullName = `${firstName} ${lastName}`.trim();
  const normalizedEmail = email.trim().toLowerCase();
  const dupPersonByName = personFullName
    ? db.people.find((p) => personName(p).toLowerCase() === personFullName.toLowerCase())
    : undefined;
  const dupPersonByEmail = normalizedEmail
    ? db.people.find((p) => p.email.trim().toLowerCase() === normalizedEmail)
    : undefined;
  const inlineCompanyWhy = creatingInlineCompany
    ? whyNotAccountName(db, inlineCompanyName)
    : '';

  const companyWhy = whyNotAccountName(db, companyName);
  const teamWhy = whyNotTeamMember(db, { name: teamName, email }, editingTeamMember?.id);

  const canSave =
    kind === 'person'
      ? Boolean(personFullName) && !inlineCompanyWhy && (!jobId || Boolean(effectiveJobRole.trim()))
      : kind === 'company'
        ? !companyWhy && (!jobId || Boolean(effectiveJobRole.trim()))
        : !teamWhy;

  const toggleType = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    t: string,
  ) => {
    setter((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  };

  const addCustomType = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    t: string,
  ) => {
    setter((prev) => (prev.includes(t) ? prev : [...prev, t]));
  };

  const handleSave = () => {
    if (!canSave) return;

    if (kind === 'person') {
      const newAccount = creatingInlineCompany
        ? buildAccount(db, {
            name: inlineCompanyName,
            types: inlineCompanyTypes,
            trade: inlineCompanyTrade,
          })
        : undefined;
      const targetAccountId = newAccount?.id ?? (selectedAccountId || undefined);
      const person = buildPerson({
        firstName,
        lastName,
        email,
        phone,
        notes,
      });

      update((d) => {
        let next = newAccount ? putAccount(d, newAccount) : d;
        next = putPerson(
          next,
          person,
          targetAccountId ? { accountId: targetAccountId, title: titleAtCompany } : undefined,
        );
        if (jobId && effectiveJobRole.trim()) {
          next = putJobLink(next, {
            jobId,
            partyId: person.id,
            role: effectiveJobRole,
          });
        }
        return next;
      });

      onCreated?.({
        kind: 'person',
        personId: person.id,
        ...(targetAccountId ? { accountId: targetAccountId } : {}),
        ...(jobId ? { jobId } : {}),
        label: personFullName,
      });
      onClose();
      return;
    }

    if (kind === 'company') {
      const account = buildAccount(db, {
        name: companyName,
        types: companyTypes,
        trade: companyTrade,
        email,
        phone,
        address: companyAddress,
        notes,
      });
      const hasPrimaryName = addPrimaryPerson && Boolean(primaryFirst.trim() || primaryLast.trim());
      const primaryPerson = hasPrimaryName
        ? buildPerson({
            firstName: primaryFirst.trim() || primaryLast.trim(),
            lastName: primaryFirst.trim() ? primaryLast.trim() : '',
          })
        : undefined;

      update((d) => {
        let next = putAccount(d, account);
        if (primaryPerson) {
          next = putPerson(next, primaryPerson, {
            accountId: account.id,
            title: primaryTitle,
          });
        }
        if (jobId && effectiveJobRole.trim()) {
          next = putJobLink(next, {
            jobId,
            partyId: account.id,
            role: effectiveJobRole,
          });
        }
        return next;
      });

      onCreated?.({
        kind: 'account',
        accountId: account.id,
        ...(primaryPerson ? { personId: primaryPerson.id } : {}),
        ...(jobId ? { jobId } : {}),
        label: account.name,
      });
      onClose();
      return;
    }

    // Team mode
    const member = buildTeamMember(
      {
        name: teamName,
        email,
        title: teamTitle,
        phone,
      },
      editingTeamMember,
    );
    update((d) => putTeamMember(d, member));
    onCreated?.({
      kind: 'team',
      teamMemberId: member.id,
      label: member.name,
    });
    onClose();
  };

  const handleDeleteTeamMember =
    editingTeamMember && db.team.length > 1
      ? () => {
          if (!confirm(`Remove ${editingTeamMember.name} from the team?`)) return;
          update((d) => ({
            ...d,
            team: d.team.filter((t) => t.id !== editingTeamMember.id),
          }));
          onClose();
        }
      : undefined;

  const modalTitle = editingTeamMember ? 'Edit Team Member' : 'New Contact';

  return (
    <Modal title={modalTitle} onClose={onClose}>
      <datalist id={tradesListId}>
        {tradeOptions.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>

      {!editingTeamMember && (
        <div
          role="tablist"
          aria-label="Contact type"
          className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-muted/50 p-1"
        >
          {MODE_TABS.map(({ kind: k, label, icon: Icon }) => {
            const active = kind === k;
            return (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => switchKind(k)}
                className={cn(
                  'inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                  active
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon className="size-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      )}

      {kind === 'person' && (
        <>
          <div className="field-row">
            <Field label="First name">
              <input
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder="First"
                autoFocus
              />
            </Field>
            <Field label="Last name">
              <input
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="Last"
              />
            </Field>
          </div>

          {dupPersonByName && (
            <p className="form-note small">
              There&apos;s already a person called {personName(dupPersonByName)}.
            </p>
          )}
          {!dupPersonByName && dupPersonByEmail && (
            <p className="form-note small">
              Note: {personName(dupPersonByEmail) || dupPersonByEmail.email} already uses this email.
            </p>
          )}

          <div className="field-row">
            <Field label="Email">
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
              />
            </Field>
            <Field label="Phone">
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="(415) 555-0100"
              />
            </Field>
          </div>

          <div className="space-y-2.5">
            <div className="field">
              <span className="field-label">Company (optional)</span>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Company"
                  className="min-w-0 flex-1"
                  value={creatingInlineCompany ? '' : selectedAccountId}
                  disabled={creatingInlineCompany}
                  onChange={(e) => setSelectedAccountId(e.target.value)}
                >
                  <option value="">None</option>
                  {sortedAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant={creatingInlineCompany ? 'secondary' : 'outline'}
                  className="shrink-0"
                  onClick={() => {
                    setCreatingInlineCompany((v) => {
                      const next = !v;
                      if (next) setSelectedAccountId('');
                      return next;
                    });
                  }}
                >
                  {creatingInlineCompany ? (
                    'Use existing'
                  ) : (
                    <>
                      <Plus className="size-3.5" /> New company
                    </>
                  )}
                </Button>
              </div>
            </div>

            {creatingInlineCompany && (
              <div className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3">
                <Field label="Company name">
                  <input
                    value={inlineCompanyName}
                    onChange={(e) => setInlineCompanyName(e.target.value)}
                    placeholder="e.g. SF Paperhanger, Acme Plumbing"
                  />
                </Field>
                {inlineCompanyName.trim() && inlineCompanyWhy && (
                  <p className="form-warn">{inlineCompanyWhy}</p>
                )}
                <div className="field">
                  <span className="field-label">Type</span>
                  <TypeChips
                    allTypes={allAccountTypes}
                    selected={inlineCompanyTypes}
                    onToggle={(t) => toggleType(setInlineCompanyTypes, t)}
                    onAddCustom={(t) => addCustomType(setInlineCompanyTypes, t)}
                  />
                </div>
                <Field label="Specialty / Trade">
                  <input
                    value={inlineCompanyTrade}
                    onChange={(e) => setInlineCompanyTrade(e.target.value)}
                    list={tradesListId}
                    placeholder="e.g. Wallpaper, Tile, Plumbing, Architecture"
                  />
                </Field>
              </div>
            )}

            {(Boolean(selectedAccountId) || creatingInlineCompany) && (
              <Field label="Title at company">
                <input
                  value={titleAtCompany}
                  onChange={(e) => setTitleAtCompany(e.target.value)}
                  placeholder="e.g. Owner, Estimator, Project Manager"
                />
              </Field>
            )}
          </div>

          <JobLinkFields
            jobId={jobId}
            onJobChange={setJobId}
            role={effectiveJobRole}
            onRoleChange={(r) => {
              setJobRole(r);
              setJobRoleManual(true);
            }}
            activeJobs={activeJobs}
            completedJobs={completedJobs}
            roleOptions={roleOptions}
          />

          <Field label="Notes">
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </>
      )}

      {kind === 'company' && (
        <>
          <Field label="Company name">
            <input
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="e.g. SF Paperhanger, Stoneworks Tile Co."
              autoFocus
            />
          </Field>
          {companyName.trim() && companyWhy && <p className="form-warn">{companyWhy}</p>}

          <div className="field">
            <span className="field-label">Type</span>
            <TypeChips
              allTypes={allAccountTypes}
              selected={companyTypes}
              onToggle={(t) => toggleType(setCompanyTypes, t)}
              onAddCustom={(t) => addCustomType(setCompanyTypes, t)}
            />
          </div>

          <Field label="Specialty / Trade">
            <input
              value={companyTrade}
              onChange={(e) => setCompanyTrade(e.target.value)}
              list={tradesListId}
              placeholder="e.g. Wallpaper, Tile, Plumbing, Architecture"
            />
          </Field>

          <div className="field-row">
            <Field label="Email">
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="office@company.com"
              />
            </Field>
            <Field label="Phone">
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="(415) 555-0100"
              />
            </Field>
          </div>

          <Field label="Address">
            <input
              value={companyAddress}
              onChange={(e) => setCompanyAddress(e.target.value)}
              placeholder="Street address"
            />
          </Field>

          <div className="space-y-2.5">
            <label className="check">
              <input
                type="checkbox"
                checked={addPrimaryPerson}
                onChange={(e) => setAddPrimaryPerson(e.target.checked)}
              />
              <span>Also add a contact person at this company</span>
            </label>

            {addPrimaryPerson && (
              <div className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3">
                <div className="field-row">
                  <Field label="First name">
                    <input
                      value={primaryFirst}
                      onChange={(e) => setPrimaryFirst(e.target.value)}
                      placeholder="First"
                    />
                  </Field>
                  <Field label="Last name">
                    <input
                      value={primaryLast}
                      onChange={(e) => setPrimaryLast(e.target.value)}
                      placeholder="Last"
                    />
                  </Field>
                </div>
                <Field label="Title">
                  <input
                    value={primaryTitle}
                    onChange={(e) => setPrimaryTitle(e.target.value)}
                    placeholder="e.g. Owner, Estimator, Project Manager"
                  />
                </Field>
              </div>
            )}
          </div>

          <JobLinkFields
            jobId={jobId}
            onJobChange={setJobId}
            role={effectiveJobRole}
            onRoleChange={(r) => {
              setJobRole(r);
              setJobRoleManual(true);
            }}
            activeJobs={activeJobs}
            completedJobs={completedJobs}
            roleOptions={roleOptions}
          />

          <Field label="Notes">
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </>
      )}

      {kind === 'team' && (
        <>
          <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            Internal company staff. Assign them to tasks, projects, and schedules now. When you
            invite their email in Settings &rarr; Members and they sign in, BuildTrack links their
            account automatically.
          </div>

          <Field label="Full name">
            <input
              value={teamName}
              onChange={(e) => setTeamName(e.target.value)}
              placeholder="e.g. Sam Rivera"
              autoFocus
            />
          </Field>

          <Field label="Email">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@yourcompany.com"
            />
          </Field>

          {(teamName.trim() || email.trim()) && teamWhy && (
            <p className="form-warn">{teamWhy}</p>
          )}

          <div className="field-row">
            <Field label="Role / Title">
              <input
                value={teamTitle}
                onChange={(e) => setTeamTitle(e.target.value)}
                placeholder="e.g. Project Manager, Superintendent"
              />
            </Field>
            <Field label="Phone">
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="(415) 555-0100"
              />
            </Field>
          </div>
        </>
      )}

      <Actions
        onClose={onClose}
        onSave={handleSave}
        canSave={canSave}
        onDelete={handleDeleteTeamMember}
      />
    </Modal>
  );
}
