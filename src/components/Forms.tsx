import { jobFinancialAccess } from '../cloud';
import { useIsAdmin } from '../lib/useIsAdmin';
import { useState } from 'react';
import { partyRemoved } from '../plugins/registry';
import { Field, Modal } from './Page';
import { PartyPicker } from './Party';
import { useStore } from '../store';
import { useLookups, personName } from '../lookups';
import { uid } from '../model';
import { ACCOUNT_TYPES, JOB_ROLES, JOB_STATUSES, PAYMENT_METHODS, TAX_ID_TYPES, VENDOR_STANDINGS, type Account, type Db, type Job, type JobLink, type JobStatus, type Membership, type PaymentMethod, type Person, type TaxIdType, type VendorStanding } from '../data';
import { buildJob, isJobActive, isJobOpen, putJob, putJobLink, setJobCustomer, whyNotJobLink, whyNotJobName } from '../jobs';
import { buildAccount, buildPerson, hasAccountComplianceData, isVendorAccount, newPerson, putAccount, putPerson, whyNotAccountName } from '../contacts';
import { Button } from '@/components/ui/button';

export { Field };

/** A form's Delete, Cancel and Save buttons. */
export function Actions({ onClose, onSave, canSave, onDelete, deleteLabel = 'Delete' }: { onClose: () => void; onSave: () => void; canSave: boolean; onDelete?: () => void; deleteLabel?: string }) {
  return (
    <div className="row-end">
      {onDelete && (
        <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={onDelete}>
          {deleteLabel}
        </Button>
      )}
      <span style={{ flex: 1 }} />
      <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
      <Button type="button" onClick={onSave} disabled={!canSave}>Save</Button>
    </div>
  );
}

/** Removes a person or account and everything that pointed at it. */
export function removeParty(d: Db, id: string): Db {
  const kept: Db = {
    ...d,
    people: d.people.filter((p) => p.id !== id),
    accounts: d.accounts.filter((a) => a.id !== id),
    memberships: d.memberships.filter((m) => m.personId !== id && m.accountId !== id),
    jobLinks: d.jobLinks.filter((l) => l.partyId !== id),
  };
  // each plugin tidies its own records (tasks, budgets, bills, bids…)
  return partyRemoved(kept, id);
}

/** A role box that suggests the usual roles but accepts anything typed. */
function RoleInput({ value, onChange, options, listId, placeholder }: { value: string; onChange: (v: string) => void; options: string[]; listId: string; placeholder?: string }) {
  return (
    <>
      <input value={value} onChange={(e) => onChange(e.target.value)} list={listId} placeholder={placeholder} />
      <datalist id={listId}>
        {options.map((o) => <option key={o} value={o} />)}
      </datalist>
    </>
  );
}

export function JobForm({
  onClose,
  job,
  defaultStatus,
  presetName,
  presetCustomerId,
  presentation,
  onSaved,
}: {
  onClose: () => void;
  job?: Job;
  defaultStatus?: JobStatus;
  presetName?: string;
  presetCustomerId?: string;
  presentation?: 'modal' | 'sheet' | 'inline';
  onSaved?: (id: string) => void;
}) {
  const { db, update } = useStore();
  const L = useLookups();
  const currentCustomer = job ? L.customers(job.id)[0]?.id ?? '' : '';
  const [name, setName] = useState(job?.name ?? presetName ?? '');
  const [customerId, setCustomerId] = useState(job ? currentCustomer : presetCustomerId ?? '');
  const [pendingPerson, setPendingPerson] = useState<Person | null>(null);
  const [address, setAddress] = useState(job?.address ?? '');
  const [status, setStatus] = useState<JobStatus>(job?.status ?? defaultStatus ?? 'Lead');
  const canEditTotal = jobFinancialAccess() === 'edit' && (!job || job.total !== undefined);
  const [total, setTotal] = useState(String(job?.total ?? ''));
  const [start, setStart] = useState(job?.start ?? '');
  const [end, setEnd] = useState(job?.end ?? '');
  const why = whyNotJobName(db, name, job?.id);

  const save = () => {
    if (why) return;
    const next = buildJob({ name, address, status, total: canEditTotal ? Number(total) || 0 : undefined, start, end }, job);
    if (!job && !canEditTotal) {
      delete next.total;
      delete next.projectedCost;
    }
    update((d) => {
      const withPerson = pendingPerson && pendingPerson.id === customerId ? putPerson(d, pendingPerson) : d;
      return setJobCustomer(putJob(withPerson, next), next.id, customerId, currentCustomer);
    });
    onSaved?.(next.id);
    onClose();
  };

  const fields = (
    <>
      <Field label="Job name">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. 12 Main St - Kitchen" autoFocus />
      </Field>
      {name.trim() && why && <p className="form-warn">{why}</p>}
      <div className="field">
        <span className="field-label">Customer</span>
        <PartyPicker
          value={customerId}
          onChange={setCustomerId}
          placeholder="Choose or add the customer"
          allowClear
          onCreatePerson={(n) => {
            const p = newPerson(n);
            setPendingPerson(p);
            setCustomerId(p.id);
          }}
        />
        {pendingPerson && pendingPerson.id === customerId && (
          <span className="form-note small">{personName(pendingPerson)} will be added to People when you save.</span>
        )}
      </div>
      <Field label="Job site address">
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street address" />
      </Field>
      <div className="field-row">
        <Field label="Status">
          <select value={status} onChange={(e) => setStatus(e.target.value as JobStatus)}>
            {JOB_STATUSES.map((s) => (
              <option key={s.name}>{s.name}</option>
            ))}
          </select>
        </Field>
        {canEditTotal && <Field label="Contract total ($)">
          <input inputMode="numeric" value={total} onChange={(e) => setTotal(e.target.value.replace(/[^0-9.]/g, ''))} />
        </Field>}
      </div>
      <div className="field-row">
        <Field label="Start">
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Finish">
          <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
      </div>
      <Actions
        onClose={onClose}
        onSave={save}
        canSave={!why}
        onDelete={
          job
            ? () => {
                if (!confirm('Delete this job?')) return;
                update((d) => ({ ...d, jobs: d.jobs.filter((j) => j.id !== job.id), jobLinks: d.jobLinks.filter((l) => l.jobId !== job.id) }));
                onClose();
              }
            : undefined
        }
      />
    </>
  );

  if (presentation === 'inline') {
    return <div className="job-fields">{fields}</div>;
  }
  return (
    <Modal title={job ? 'Edit Job' : 'New Job'} onClose={onClose} presentation={presentation}>
      {fields}
    </Modal>
  );
}

export function PersonForm({ person, presetAccountId, onClose, onSaved }: { person?: Person; presetAccountId?: string; onClose: () => void; onSaved?: (id: string) => void }) {
  const { db, update } = useStore();
  const [firstName, setFirst] = useState(person?.firstName ?? '');
  const [lastName, setLast] = useState(person?.lastName ?? '');
  const [email, setEmail] = useState(person?.email ?? '');
  const [phone, setPhone] = useState(person?.phone ?? '');
  const [address, setAddress] = useState(person?.address ?? '');
  const admin = useIsAdmin();
  const [employeeTitle, setEmployeeTitle] = useState(person?.employeeTitle ?? '');
  const [teamMemberId, setTeamMemberId] = useState(person?.teamMemberId ?? '');
  const matches = db.team.filter(t => t.email?.trim() && t.email.trim().toLowerCase() === email.trim().toLowerCase()
    && !db.people.some(p => p.id !== person?.id && p.teamMemberId === t.id));
  const [isEmployee, setIsEmployee] = useState(person?.isEmployee ?? false);
  const [notes, setNotes] = useState(person?.notes ?? '');
  // a new person can be placed in an account straight away
  const [accountId, setAccountId] = useState(presetAccountId ?? '');
  const [title, setTitle] = useState('');
  const full = `${firstName} ${lastName}`.trim();
  const dup = full ? db.people.find((p) => p.id !== person?.id && personName(p).toLowerCase() === full.toLowerCase()) : undefined;

  const save = () => {
    if (!full || (person?.teamMemberId && !admin)) return;
    const next = buildPerson({ firstName, lastName, email, phone, address, notes, isEmployee, employeeTitle, teamMemberId }, person);
    update((d) => putPerson(d, next, !person && accountId ? { accountId, title } : undefined));
    onSaved?.(next.id);
    onClose();
  };

  return (
    <Modal title={person ? 'Edit Person' : 'New Person'} onClose={onClose}>
      {person?.teamMemberId && !admin && <p role="alert">Only admins can edit linked team profiles.</p>}
      <div className="field-row">
        <Field label="First name">
          <input value={firstName} onChange={(e) => setFirst(e.target.value)} autoFocus />
        </Field>
        <Field label="Last name">
          <input value={lastName} onChange={(e) => setLast(e.target.value)} />
        </Field>
      </div>
      {dup && <p className="form-note small">There's already a person called {personName(dup)}. If this is the same person, open their record instead of adding a second one.</p>}
      <div className="field-row">
        <Field label="Email">
          <input type="email" disabled={isEmployee && !!teamMemberId} value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Phone">
          <input value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
      </div>
      <Field label="Address">
        <input value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <label className="check">
        <input type="checkbox" checked={isEmployee} onChange={(e) => { setIsEmployee(e.target.checked); if (!e.target.checked) setTeamMemberId(''); }} /> Employee of our company
      </label>
      {isEmployee && <>
        <Field label="Job title"><input value={employeeTitle} onChange={e => setEmployeeTitle(e.target.value)} /></Field>
        <Field label="Team profile">
          <select disabled={!admin} value={teamMemberId} onChange={e => {
            const member = matches.find(t => t.id === e.target.value);
            setTeamMemberId(e.target.value);
            if (member) {
              if (!employeeTitle) setEmployeeTitle(member.title ?? '');
              if (!phone) setPhone(member.phone ?? '');
            }
          }}>
            <option value="">No connection</option>
            {matches.map(t => <option key={t.id} value={t.id}>{t.name} · {t.email}</option>)}
          </select>
        </Field>
        <p className="form-note small">{teamMemberId ? 'Saving updates the name, phone and title on both profiles. Disconnect to change email.' : 'Use a matching work email to connect an existing teammate. No invitation is sent.'}</p>
      </>}
      {!person && (
        <div className="field-row">
          <div className="field">
            <span className="field-label">Account (optional)</span>
            <PartyPicker kinds={['account']} value={accountId} onChange={setAccountId} placeholder="Not part of an account" allowClear />
          </div>
          <Field label="Title there">
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Owner, Estimator" disabled={!accountId} />
          </Field>
        </div>
      )}
      <Field label="Notes">
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <Actions
        onClose={onClose}
        onSave={save}
        canSave={!!full && (!person?.teamMemberId || admin)}
        onDelete={
          person && (!person.teamMemberId || admin)
            ? () => {
                if (!confirm(`Delete ${personName(person)}? They'll be removed from their accounts and jobs.`)) return;
                update((d) => removeParty(d, person.id));
                onClose();
              }
            : undefined
        }
      />
    </Modal>
  );
}

export function AccountForm({ account, presetTypes, onClose, onSaved }: { account?: Account; presetTypes?: string[]; onClose: () => void; onSaved?: (id: string) => void }) {
  const { db, update } = useStore();
  const [name, setName] = useState(account?.name ?? '');
  const [types, setTypes] = useState<string[]>(account?.types ?? presetTypes ?? []);
  const [custom, setCustom] = useState('');
  const [trade, setTrade] = useState(account?.trade ?? '');
  const [phone, setPhone] = useState(account?.phone ?? '');
  const [email, setEmail] = useState(account?.email ?? '');
  const [address, setAddress] = useState(account?.address ?? '');
  const [notes, setNotes] = useState(account?.notes ?? '');
  const [vendorStanding, setVendorStanding] = useState<VendorStanding | ''>(account?.vendorStanding ?? '');
  const [licenseNumber, setLicenseNumber] = useState(account?.licenseNumber ?? '');
  const [preferredPaymentMethod, setPreferredPaymentMethod] = useState<PaymentMethod | ''>(account?.preferredPaymentMethod ?? '');
  const [taxIdType, setTaxIdType] = useState<TaxIdType | ''>(account?.taxIdType ?? '');
  const [taxId, setTaxId] = useState(account?.taxId ?? '');
  const [bankRoutingNumber, setBankRoutingNumber] = useState(account?.bankRoutingNumber ?? '');
  const [bankAccountNumber, setBankAccountNumber] = useState(account?.bankAccountNumber ?? '');
  const [w9OnFile, setW9OnFile] = useState<boolean>(account?.w9OnFile ?? false);
  const [insuranceExpiry, setInsuranceExpiry] = useState(account?.insuranceExpiry ?? '');
  const [showCompliance, setShowCompliance] = useState(() =>
    isVendorAccount({ types: account?.types ?? presetTypes ?? [] }) || hasAccountComplianceData(account ?? {}),
  );
  const why = whyNotAccountName(db, name, account?.id);
  const allTypes = [...new Set([...ACCOUNT_TYPES, ...db.accounts.flatMap((a) => a.types), ...types])];
  const toggle = (t: string) =>
    setTypes((ts) => {
      const next = ts.includes(t) ? ts.filter((x) => x !== t) : [...ts, t];
      if (isVendorAccount({ types: next })) setShowCompliance(true);
      return next;
    });
  const complianceVisible = showCompliance || isVendorAccount({ types });

  const save = () => {
    if (why) return;
    const complianceFields = complianceVisible
      ? {
          licenseNumber,
          preferredPaymentMethod,
          taxIdType,
          taxId,
          bankRoutingNumber,
          bankAccountNumber,
          w9OnFile: w9OnFile || account?.w9OnFile !== undefined ? w9OnFile : undefined,
          insuranceExpiry,
        }
      : {};
    const next = buildAccount(
      db,
      { name, types, phone, email, address, notes, trade, vendorStanding, ...complianceFields },
      account,
    );
    update((d) => putAccount(d, next));
    onSaved?.(next.id);
    onClose();
  };

  return (
    <Modal title={account ? 'Edit Account' : 'New Account'} onClose={onClose}>
      <Field label="Account name">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Smith Household, Acme Plumbing" autoFocus />
      </Field>
      {name.trim() && why && <p className="form-warn">An account with this name already exists.</p>}
      <Field label="Type">
        <div className="chips">
          {allTypes.map((t) => (
            <button key={t} type="button" className={'chip' + (types.includes(t) ? ' on' : '')} onClick={() => toggle(t)}>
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
                if (!types.includes(custom.trim())) setTypes((ts) => [...ts, custom.trim()]);
                setCustom('');
              }
            }}
            placeholder="+ Other type"
            aria-label="Add another type"
          />
        </div>
      </Field>
      <Field label="Trade (optional)">
        <input value={trade} onChange={(e) => setTrade(e.target.value)} placeholder="e.g. Electrical, Tile" />
      </Field>
      {(isVendorAccount({ types }) || Boolean(vendorStanding)) && (
        <Field label="Vendor standing">
          <select value={vendorStanding} onChange={(e) => setVendorStanding(e.target.value as VendorStanding | '')}>
            <option value="">Standard</option>
            {VENDOR_STANDINGS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </Field>
      )}
      <div className="field-row">
        <Field label="Main phone">
          <input value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label="Main email">
          <input value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </div>
      <Field label="Address">
        <input value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      {complianceVisible ? (
        <div className="mt-2 space-y-3 rounded-lg border border-border bg-muted/25 p-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Payment &amp; Compliance
          </div>
          <div className="field-row">
            <Field label="License #">
              <input value={licenseNumber} onChange={(e) => setLicenseNumber(e.target.value)} placeholder="e.g. CSLB #1042876" />
            </Field>
            <Field label="Preferred payment type">
              <select value={preferredPaymentMethod} onChange={(e) => setPreferredPaymentMethod(e.target.value as PaymentMethod | '')}>
                <option value="">Not set</option>
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="field-row">
            <Field label="Tax ID type">
              <select value={taxIdType} onChange={(e) => setTaxIdType(e.target.value as TaxIdType | '')}>
                <option value="">Not set</option>
                {TAX_ID_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </Field>
            <Field label="Tax ID (EIN / SSN)">
              <input value={taxId} onChange={(e) => setTaxId(e.target.value)} placeholder="e.g. 94-1234567" autoComplete="off" />
            </Field>
          </div>
          <div className="field-row">
            <Field label="Bank routing number">
              <input value={bankRoutingNumber} onChange={(e) => setBankRoutingNumber(e.target.value)} placeholder="9-digit routing #" autoComplete="off" />
            </Field>
            <Field label="Bank account number">
              <input value={bankAccountNumber} onChange={(e) => setBankAccountNumber(e.target.value)} placeholder="Account number" autoComplete="off" />
            </Field>
          </div>
          <div className="field-row items-center">
            <Field label="Insurance / COI expiry">
              <input type="date" value={insuranceExpiry} onChange={(e) => setInsuranceExpiry(e.target.value)} />
            </Field>
            <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                checked={w9OnFile}
                onChange={(e) => setW9OnFile(e.target.checked)}
              />
              <span>W-9 on file</span>
            </label>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="text-left text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
          onClick={() => setShowCompliance(true)}
        >
          + Add payment &amp; compliance details
        </button>
      )}
      <Field label="Notes">
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <Actions
        onClose={onClose}
        onSave={save}
        canSave={!why}
        onDelete={
          account
            ? () => {
                if (!confirm(`Delete ${account.name}? Its people stay in People; they're just no longer linked to it.`)) return;
                update((d) => removeParty(d, account.id));
                onClose();
              }
            : undefined
        }
      />
    </Modal>
  );
}

/**
 * Links a person to an account with a title. Opened from an account (choose the person,
 * or type a new name) or from a person (choose the account).
 */
export function MembershipForm({ accountId, personId, membership, onClose }: { accountId?: string; personId?: string; membership?: Membership; onClose: () => void }) {
  const { db, update } = useStore();
  const L = useLookups();
  const [pid, setPid] = useState(membership?.personId ?? personId ?? '');
  const [aid, setAid] = useState(membership?.accountId ?? accountId ?? '');
  const [pendingPerson, setPendingPerson] = useState<Person | null>(null);
  const [title, setTitle] = useState(membership?.title ?? '');
  const [primary, setPrimary] = useState(membership?.primary ?? (aid ? !db.memberships.some((m) => m.accountId === aid) : false));
  const fixedAccount = !!(accountId || membership);
  const fixedPerson = !!(personId || membership);
  const already = !membership && pid && aid ? db.memberships.some((m) => m.personId === pid && m.accountId === aid) : false;
  const existingInAccount = aid ? new Set((L.membersOf.get(aid) ?? []).map((m) => m.personId)) : new Set<string>();
  const existingForPerson = pid ? new Set((L.accountsOf.get(pid) ?? []).map((m) => m.accountId)) : new Set<string>();
  const personLabel = pendingPerson && pendingPerson.id === pid ? personName(pendingPerson) : L.party.get(pid)?.name;
  const accountLabel = L.account.get(aid)?.name;

  const save = () => {
    if (!pid || !aid || already) return;
    update((d) => {
      const people = pendingPerson && pendingPerson.id === pid ? [...d.people, pendingPerson] : d.people;
      const next: Membership = { id: membership?.id ?? uid('m'), personId: pid, accountId: aid, title: title.trim(), primary };
      let memberships = membership ? d.memberships.map((m) => (m.id === next.id ? next : m)) : [...d.memberships, next];
      if (primary) memberships = memberships.map((m) => (m.accountId === aid && m.id !== next.id ? { ...m, primary: false } : m));
      return { ...d, people, memberships };
    });
    onClose();
  };

  const heading = membership ? `${personLabel} at ${accountLabel}` : fixedAccount ? `Add a person to ${accountLabel}` : `Add ${personLabel} to an account`;
  return (
    <Modal title={heading} onClose={onClose}>
      {!fixedPerson && (
        <div className="field">
          <span className="field-label">Person</span>
          <PartyPicker
            kinds={['person']}
            value={pid}
            onChange={setPid}
            exclude={[...existingInAccount]}
            placeholder="Choose someone, or type a new name"
            onCreatePerson={(n) => {
              const p = newPerson(n);
              setPendingPerson(p);
              setPid(p.id);
            }}
          />
          {pendingPerson && pendingPerson.id === pid && <span className="form-note small">{personName(pendingPerson)} will be added to People when you save.</span>}
        </div>
      )}
      {!fixedAccount && (
        <div className="field">
          <span className="field-label">Account</span>
          <PartyPicker kinds={['account']} value={aid} onChange={setAid} exclude={[...existingForPerson]} placeholder="Choose an account" />
        </div>
      )}
      {already && <p className="form-warn">They're already in this account.</p>}
      <Field label="Title / role in the account">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Owner, Project Manager, Spouse" />
      </Field>
      <label className="check">
        <input type="checkbox" checked={primary} onChange={(e) => setPrimary(e.target.checked)} /> Main contact for this account
      </label>
      <Actions
        onClose={onClose}
        onSave={save}
        canSave={!!pid && !!aid && !already}
        deleteLabel="Remove from account"
        onDelete={membership ? () => { update((d) => ({ ...d, memberships: d.memberships.filter((m) => m.id !== membership.id) })); onClose(); } : undefined}
      />
    </Modal>
  );
}

/** Links a person or account to a job with a role. Opened from a job (choose who) or from a person/account (choose the job). */
export function JobLinkForm({ jobId, partyId, link, onClose }: { jobId?: string; partyId?: string; link?: JobLink; onClose: () => void }) {
  const { db, update } = useStore();
  const L = useLookups();
  const [jid, setJid] = useState(link?.jobId ?? jobId ?? '');
  const [pid, setPid] = useState(link?.partyId ?? partyId ?? '');
  const [pendingPerson, setPendingPerson] = useState<Person | null>(null);
  const [role, setRole] = useState(link?.role ?? 'Customer');
  const fixedJob = !!(jobId || link);
  const fixedParty = !!(partyId || link);
  const why = whyNotJobLink(db, { jobId: jid, partyId: pid, role }, link?.id);
  const filled = !!jid && !!pid && !!role.trim();
  const usedRoles = [...new Set([...JOB_ROLES, ...db.jobLinks.map((l) => l.role)])];

  const save = () => {
    if (why) return;
    update((d) => putJobLink(pendingPerson && pendingPerson.id === pid ? putPerson(d, pendingPerson) : d, { id: link?.id, jobId: jid, partyId: pid, role }));
    onClose();
  };

  const who = pendingPerson && pendingPerson.id === pid ? personName(pendingPerson) : L.party.get(pid)?.name;
  const heading = link ? `${who} on ${L.job.get(jid)?.name}` : fixedJob ? 'Add someone to this job' : `Add ${who} to a job`;
  return (
    <Modal title={heading} onClose={onClose}>
      {!fixedParty && (
        <div className="field">
          <span className="field-label">Person or account</span>
          <PartyPicker
            value={pid}
            onChange={setPid}
            placeholder="Choose, or type a new person's name"
            onCreatePerson={(n) => {
              const p = newPerson(n);
              setPendingPerson(p);
              setPid(p.id);
            }}
          />
          {pendingPerson && pendingPerson.id === pid && <span className="form-note small">{personName(pendingPerson)} will be added to People when you save.</span>}
        </div>
      )}
      {!fixedJob && (
        <Field label="Job">
          <select value={jid} onChange={(e) => setJid(e.target.value)}>
            <option value="">Choose a job</option>
            {db.jobs
              .filter((j) => isJobOpen(j) || j.id === jid)
              .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name))
              .map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Role on the job">
        <RoleInput value={role} onChange={setRole} options={usedRoles} listId="job-roles" placeholder="e.g. Customer, Architect" />
      </Field>
      {filled && why && <p className="form-warn">{why}</p>}
      <Actions
        onClose={onClose}
        onSave={save}
        canSave={!why}
        deleteLabel="Remove from job"
        onDelete={link ? () => { update((d) => ({ ...d, jobLinks: d.jobLinks.filter((l) => l.id !== link.id) })); onClose(); } : undefined}
      />
    </Modal>
  );
}
