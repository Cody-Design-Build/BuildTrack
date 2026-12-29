import { useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Building2,
  Check,
  ChevronsUpDown,
  Link2,
  Sparkles,
  User,
  UserPlus,
  X,
} from 'lucide-react';
import {
  COMMON_TRADES,
  buildAccount,
  buildPerson,
  findContactMatchesForEmail,
  isVendorAccount,
  putAccount,
  putPerson,
  splitName,
  whyNotAccountName,
} from '../contacts';
import {
  ACCOUNT_TYPES,
  JOB_ROLES,
  PAYMENT_METHODS,
  VENDOR_STANDINGS,
  type Account,
  type PaymentMethod,
  type Job,
  type Person,
  type VendorStanding,
} from '../data';
import { isJobActive, isJobOpen, putJobLink, whyNotJobLink } from '../jobs';
import { personName } from '../lookups';
import { useStore } from '../store';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Field } from './Page';

export type ContactKind = 'person' | 'company';

export type SavedContactResult =
  | {
      kind: 'person';
      personId: string;
      accountId?: string;
      jobId?: string;
      label: string;
      existed?: boolean;
    }
  | {
      kind: 'account';
      accountId: string;
      jobId?: string;
      label: string;
      existed?: boolean;
    };

export interface ContactSheetProps {
  onClose: () => void;
  defaultKind?: ContactKind;
  presetName?: string;
  presetFirstName?: string;
  presetLastName?: string;
  presetEmail?: string;
  presetJobId?: string;
  presetCompanyTypes?: string[];
  onSaved?: (result: SavedContactResult) => void;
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

function CompanyCombobox({
  accounts,
  value,
  onChange,
}: {
  accounts: readonly Account[];
  value: string;
  onChange: (accountId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = accounts.find((a) => a.id === value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label="Company"
          className="h-9 w-full justify-between px-3 font-normal"
        >
          {selected ? (
            <span className="flex min-w-0 items-center gap-2">
              <Building2 className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate text-foreground">{selected.name}</span>
            </span>
          ) : (
            <span className="text-muted-foreground">None</span>
          )}
          <span className="ml-2 flex shrink-0 items-center gap-1">
            {selected && (
              <span
                role="button"
                tabIndex={0}
                aria-label="Clear company"
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={(e) => {
                  e.stopPropagation();
                  onChange('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    onChange('');
                  }
                }}
              >
                <X className="size-3.5" />
              </span>
            )}
            <ChevronsUpDown className="size-4 opacity-50" />
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search companies…" />
          <CommandList>
            <CommandEmpty>No companies found.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="__none None"
                onSelect={() => {
                  onChange('');
                  setOpen(false);
                }}
              >
                <span className="text-muted-foreground">None</span>
                <Check className={cn('ml-auto size-4', !value ? 'opacity-100' : 'opacity-0')} />
              </CommandItem>
              {accounts.map((a) => {
                const sub = [...a.types, a.trade].filter(Boolean).join(' · ');
                return (
                  <CommandItem
                    key={a.id}
                    value={`${a.name} ${a.types.join(' ')} ${a.trade ?? ''} ${a.id}`}
                    onSelect={() => {
                      onChange(a.id);
                      setOpen(false);
                    }}
                  >
                    <Building2 className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{a.name}</span>
                    {sub && <span className="truncate text-xs text-muted-foreground">{sub}</span>}
                    <Check
                      className={cn('ml-auto size-4', value === a.id ? 'opacity-100' : 'opacity-0')}
                    />
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

const MODE_TABS: readonly { kind: ContactKind; label: string; icon: typeof User }[] = [
  { kind: 'person', label: 'Person', icon: User },
  { kind: 'company', label: 'Company', icon: Building2 },
];

export function ContactSheet({
  onClose,
  defaultKind = 'person',
  presetName,
  presetFirstName,
  presetLastName,
  presetEmail,
  presetJobId,
  presetCompanyTypes,
  onSaved,
}: ContactSheetProps) {
  const { db, update } = useStore();
  const tradesListId = useId();
  const firstNameRef = useRef<HTMLInputElement>(null);

  const cleanPresetEmail = (presetEmail ?? '').trim();
  const initialCleanName = cleanPresetLabel(presetName, presetEmail);
  const initialSplit =
    presetFirstName !== undefined || presetLastName !== undefined
      ? { firstName: presetFirstName ?? '', lastName: presetLastName ?? '' }
      : splitName(initialCleanName);

  const [kind, setKind] = useState<ContactKind>(defaultKind);
  const [attachPickerOpen, setAttachPickerOpen] = useState(false);

  // Shared fields preserved across tab switches
  const [email, setEmail] = useState(cleanPresetEmail);
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [jobId, setJobId] = useState(
    presetJobId && db.jobs.some((j) => j.id === presetJobId) ? presetJobId : '',
  );
  const [jobRole, setJobRole] = useState('Customer');
  const [jobRoleManual, setJobRoleManual] = useState(false);

  // Person tab state
  const [firstName, setFirstName] = useState(initialSplit.firstName);
  const [lastName, setLastName] = useState(initialSplit.lastName);
  const [employeeTitle, setEmployeeTitle] = useState('');
  const [isEmployee, setIsEmployee] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [titleAtCompany, setTitleAtCompany] = useState('');

  // Company tab state
  const [companyName, setCompanyName] = useState(initialCleanName);
  const [companyTypes, setCompanyTypes] = useState<string[]>(presetCompanyTypes ?? []);
  const [companyTrade, setCompanyTrade] = useState('');
  const [vendorStanding, setVendorStanding] = useState<VendorStanding | ''>('');
  const [companyAddress, setCompanyAddress] = useState('');
  const [preferredPaymentMethod, setPreferredPaymentMethod] = useState<PaymentMethod | ''>('');
  const [bankRoutingNumber, setBankRoutingNumber] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [showPaymentFields, setShowPaymentFields] = useState(() =>
    isVendorAccount({ types: presetCompanyTypes ?? [] }),
  );
  const paymentFieldsVisible = showPaymentFields || isVendorAccount({ types: companyTypes });

  const showMatchSection = Boolean(cleanPresetEmail || (presetName ?? '').trim());

  const matches = useMemo(
    () =>
      showMatchSection ? findContactMatchesForEmail(db, cleanPresetEmail, presetName) : [],
    [showMatchSection, db, cleanPresetEmail, presetName],
  );

  const switchKind = (next: ContactKind) => {
    if (next === kind) return;
    const currentPersonFull = `${firstName} ${lastName}`.trim();
    if (next === 'company' && !companyName.trim() && currentPersonFull) {
      setCompanyName(currentPersonFull);
    } else if (next === 'person' && !currentPersonFull && companyName.trim()) {
      const s = splitName(companyName.trim());
      setFirstName(s.firstName);
      setLastName(s.lastName);
    }
    setKind(next);
  };

  const { activeJobs, completedJobs } = useMemo(() => {
    const active = db.jobs
      .filter((j) => isJobActive(j))
      .sort((a, b) => a.name.localeCompare(b.name));
    const completed = db.jobs
      .filter((j) => (isJobOpen(j) && j.status === 'Completed') || (j.id === jobId && !isJobActive(j)))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { activeJobs: active, completedJobs: completed };
  }, [db.jobs, jobId]);

  const sortedAccounts = useMemo(
    () => [...db.accounts].sort((a, b) => a.name.localeCompare(b.name)),
    [db.accounts],
  );

  const sortedPeople = useMemo(
    () => [...db.people].sort((a, b) => personName(a).localeCompare(personName(b))),
    [db.people],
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
        ...companyTypes,
      ]),
    ],
    [db.accounts, companyTypes],
  );

  const selectedAccountTypes = useMemo(() => {
    if (kind === 'company') return companyTypes;
    if (selectedAccountId) {
      return db.accounts.find((a) => a.id === selectedAccountId)?.types ?? [];
    }
    return [];
  }, [kind, companyTypes, selectedAccountId, db.accounts]);

  const effectiveJobRole = jobRoleManual ? jobRole : defaultJobRoleForTypes(selectedAccountTypes);

  const personFullName = `${firstName} ${lastName}`.trim();
  const normalizedEmail = email.trim().toLowerCase();
  const dupPersonByName = personFullName
    ? db.people.find((p) => personName(p).toLowerCase() === personFullName.toLowerCase())
    : undefined;
  const dupPersonByEmail = normalizedEmail
    ? db.people.find((p) => p.email.trim().toLowerCase() === normalizedEmail)
    : undefined;

  const dupAccount = companyName.trim()
    ? db.accounts.find((a) => a.name.trim().toLowerCase() === companyName.trim().toLowerCase())
    : undefined;
  const companyWhy = whyNotAccountName(db, companyName);

  const canSave =
    kind === 'person'
      ? Boolean(personFullName) && (!jobId || Boolean(effectiveJobRole.trim()))
      : !companyWhy && (!jobId || Boolean(effectiveJobRole.trim()));

  const attachToExistingAccount = (account: Account, opts?: { includeJobLink?: boolean }) => {
    const emailToSave = (cleanPresetEmail || email.trim()).trim();
    const shouldWriteEmail = !account.email.trim() && Boolean(emailToSave);
    const linkJob = Boolean(opts?.includeJobLink && jobId && effectiveJobRole.trim());

    if (shouldWriteEmail || linkJob) {
      update((d) => {
        let next = d;
        if (shouldWriteEmail) {
          const current = next.accounts.find((a) => a.id === account.id);
          if (current && !current.email.trim()) {
            next = putAccount(next, { ...current, email: emailToSave });
          }
        }
        if (linkJob && !whyNotJobLink(next, { jobId, partyId: account.id, role: effectiveJobRole })) {
          next = putJobLink(next, { jobId, partyId: account.id, role: effectiveJobRole });
        }
        return next;
      });
    }

    onSaved?.({
      kind: 'account',
      accountId: account.id,
      ...(linkJob ? { jobId } : {}),
      label: account.name,
      existed: true,
    });
    onClose();
  };

  const attachToExistingPerson = (person: Person) => {
    const emailToSave = (cleanPresetEmail || email.trim()).trim();
    const shouldWriteEmail = !person.email.trim() && Boolean(emailToSave);
    const label = personName(person) || person.email || 'Contact';

    if (shouldWriteEmail) {
      update((d) => {
        const current = d.people.find((p) => p.id === person.id);
        if (!current || current.email.trim()) return d;
        return putPerson(d, { ...current, email: emailToSave });
      });
    }

    onSaved?.({
      kind: 'person',
      personId: person.id,
      label,
      existed: true,
    });
    onClose();
  };

  const startPersonAtAccount = (account: Account) => {
    setKind('person');
    setSelectedAccountId(account.id);
    if (personFullName.toLowerCase() === account.name.trim().toLowerCase()) {
      setFirstName('');
      setLastName('');
    }
    window.setTimeout(() => firstNameRef.current?.focus(), 0);
  };

  const handleSave = () => {
    if (!canSave) return;

    if (kind === 'person') {
      const targetAccountId = selectedAccountId || undefined;
      const person = buildPerson({
        isEmployee, employeeTitle: isEmployee ? employeeTitle : undefined,
        firstName,
        lastName,
        email,
        phone,
        notes,
      });

      update((d) => {
        let next = putPerson(
          d,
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

      onSaved?.({
        kind: 'person',
        personId: person.id,
        ...(targetAccountId ? { accountId: targetAccountId } : {}),
        ...(jobId ? { jobId } : {}),
        label: personFullName,
      });
      onClose();
      return;
    }

    const account = buildAccount(db, {
      name: companyName,
      types: companyTypes,
      trade: companyTrade,
      ...(isVendorAccount({ types: companyTypes }) || vendorStanding ? { vendorStanding } : {}),
      email,
      phone,
      address: companyAddress,
      notes,
      ...(paymentFieldsVisible
        ? {
            preferredPaymentMethod,
            bankRoutingNumber,
            bankAccountNumber,
          }
        : {}),
    });

    update((d) => {
      let next = putAccount(d, account);
      if (jobId && effectiveJobRole.trim()) {
        next = putJobLink(next, {
          jobId,
          partyId: account.id,
          role: effectiveJobRole,
        });
      }
      return next;
    });

    onSaved?.({
      kind: 'account',
      accountId: account.id,
      ...(jobId ? { jobId } : {}),
      label: account.name,
    });
    onClose();
  };

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
        <SheetHeader className="shrink-0 border-b border-border bg-card px-5 py-4 pr-12">
          <SheetTitle>{cleanPresetEmail ? 'Add or match contact' : 'New contact'}</SheetTitle>
          <SheetDescription>
            {cleanPresetEmail
              ? cleanPresetEmail
              : 'Add a person or company to BuildTrack CRM.'}
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <datalist id={tradesListId}>
            {tradeOptions.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>

          {showMatchSection && (matches.length > 0 || Boolean(cleanPresetEmail)) && (
            <div className="space-y-2.5">
              {matches.length > 0 && (
                <div className="space-y-2.5 rounded-lg border border-primary/30 bg-primary/5 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Sparkles className="size-3.5 text-primary" />
                    <span>Matches in BuildTrack</span>
                  </div>
                  <div className="space-y-2">
                    {matches.map((match) => {
                      if (match.kind === 'account') {
                        const account = db.accounts.find((a) => a.id === match.id);
                        if (!account) return null;
                        const willSaveEmail = !account.email.trim() && Boolean(cleanPresetEmail);
                        return (
                          <div
                            key={`account:${account.id}`}
                            className="space-y-2 rounded-md border border-border bg-card p-2.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                                  <Building2 className="size-3.5 shrink-0 text-primary" />
                                  <span className="truncate">{account.name}</span>
                                </div>
                                {match.subtitle && (
                                  <div className="truncate text-xs text-muted-foreground">
                                    {match.subtitle}
                                  </div>
                                )}
                                {account.email.trim() && (
                                  <div className="truncate text-xs text-muted-foreground">
                                    {account.email.trim()}
                                  </div>
                                )}
                              </div>
                              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                                {match.reason}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                className="h-7 text-xs"
                                onClick={() => attachToExistingAccount(account)}
                              >
                                <Link2 className="size-3.5" />
                                {willSaveEmail
                                  ? `Save email to ${account.name}`
                                  : `Link to ${account.name}`}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                onClick={() => startPersonAtAccount(account)}
                              >
                                <UserPlus className="size-3.5" />
                                Add person at {account.name}
                              </Button>
                            </div>
                          </div>
                        );
                      }

                      const person = db.people.find((p) => p.id === match.id);
                      if (!person) return null;
                      const willSaveEmail = !person.email.trim() && Boolean(cleanPresetEmail);
                      return (
                        <div
                          key={`person:${person.id}`}
                          className="space-y-2 rounded-md border border-border bg-card p-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                                <User className="size-3.5 shrink-0 text-primary" />
                                <span className="truncate">{match.label}</span>
                              </div>
                              {match.subtitle && (
                                <div className="truncate text-xs text-muted-foreground">
                                  {match.subtitle}
                                </div>
                              )}
                              {person.email.trim() && (
                                <div className="truncate text-xs text-muted-foreground">
                                  {person.email.trim()}
                                </div>
                              )}
                            </div>
                            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                              {match.reason}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              className="h-7 text-xs"
                              onClick={() => attachToExistingPerson(person)}
                            >
                              <Link2 className="size-3.5" />
                              {willSaveEmail
                                ? `Save email to ${match.label}`
                                : `Link to ${match.label}`}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {cleanPresetEmail && (
                <Popover open={attachPickerOpen} onOpenChange={setAttachPickerOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full justify-between text-xs font-normal text-muted-foreground"
                    >
                      <span>Or attach to another existing contact…</span>
                      <ChevronsUpDown className="size-3.5 opacity-60" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    className="w-(--radix-popover-trigger-width) min-w-72 p-0"
                    align="start"
                  >
                    <Command>
                      <CommandInput placeholder="Search existing companies and people…" />
                      <CommandList>
                        <CommandEmpty>No matching contacts.</CommandEmpty>
                        {sortedAccounts.length > 0 && (
                          <CommandGroup heading="Companies">
                            {sortedAccounts.map((a) => {
                              const sub = [...a.types, a.trade].filter(Boolean).join(' · ');
                              return (
                                <CommandItem
                                  key={a.id}
                                  value={`${a.name} ${a.types.join(' ')} ${a.trade ?? ''} ${a.email} ${a.id}`}
                                  onSelect={() => {
                                    setAttachPickerOpen(false);
                                    attachToExistingAccount(a);
                                  }}
                                >
                                  <Building2 className="size-3.5 shrink-0 text-muted-foreground" />
                                  <span className="truncate">{a.name}</span>
                                  {sub && (
                                    <span className="truncate text-xs text-muted-foreground">
                                      {sub}
                                    </span>
                                  )}
                                </CommandItem>
                              );
                            })}
                          </CommandGroup>
                        )}
                        {sortedAccounts.length > 0 && sortedPeople.length > 0 && (
                          <CommandSeparator />
                        )}
                        {sortedPeople.length > 0 && (
                          <CommandGroup heading="People">
                            {sortedPeople.map((p) => {
                              const label = personName(p) || p.email;
                              return (
                                <CommandItem
                                  key={p.id}
                                  value={`${label} ${p.email} ${p.id}`}
                                  onSelect={() => {
                                    setAttachPickerOpen(false);
                                    attachToExistingPerson(p);
                                  }}
                                >
                                  <User className="size-3.5 shrink-0 text-muted-foreground" />
                                  <span className="truncate">{label}</span>
                                  {p.email && (
                                    <span className="truncate text-xs text-muted-foreground">
                                      {p.email}
                                    </span>
                                  )}
                                </CommandItem>
                              );
                            })}
                          </CommandGroup>
                        )}
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              )}
            </div>
          )}

          <div className="space-y-4">
            {showMatchSection && (
              <div className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                Create new
              </div>
            )}

            <div
              role="tablist"
              aria-label="Contact type"
              className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted/50 p-1"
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

            {kind === 'person' && (
              <div className="space-y-3.5">
                <div className="field-row">
                  <Field label="First name">
                    <input
                      ref={firstNameRef}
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

                <label className="check">
                  <input type="checkbox" checked={isEmployee} onChange={(e) => setIsEmployee(e.target.checked)} /> Employee of our company
                </label>
                {isEmployee && <Field label="Job title"><input value={employeeTitle} onChange={e => setEmployeeTitle(e.target.value)} /></Field>}
                {dupPersonByName && (
                  <p className="form-note small">
                    There&apos;s already a person called {personName(dupPersonByName)}.
                  </p>
                )}
                {!dupPersonByName && dupPersonByEmail && (
                  <p className="form-note small">
                    Note: {personName(dupPersonByEmail) || dupPersonByEmail.email} already uses this
                    email.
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

                <div className="field">
                  <span className="field-label">Company (optional)</span>
                  <CompanyCombobox
                    accounts={sortedAccounts}
                    value={selectedAccountId}
                    onChange={setSelectedAccountId}
                  />
                </div>

                {selectedAccountId && (
                  <Field label="Title at company">
                    <input
                      value={titleAtCompany}
                      onChange={(e) => setTitleAtCompany(e.target.value)}
                      placeholder="e.g. Owner, Estimator, Project Manager"
                    />
                  </Field>
                )}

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
              </div>
            )}

            {kind === 'company' && (
              <div className="space-y-3.5">
                <Field label="Company name">
                  <input
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="e.g. SF Paperhanger, Stoneworks Tile Co."
                    autoFocus
                  />
                </Field>

                {dupAccount && (
                  <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
                    <p className="text-sm font-medium text-foreground">
                      &ldquo;{dupAccount.name}&rdquo; already exists in BuildTrack
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Use the existing company record or add a new person who works there.
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() =>
                          attachToExistingAccount(dupAccount, {
                            includeJobLink: Boolean(jobId && !cleanPresetEmail),
                          })
                        }
                      >
                        <Link2 className="size-3.5" />
                        Use {dupAccount.name}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => startPersonAtAccount(dupAccount)}
                      >
                        <UserPlus className="size-3.5" />
                        Add person at {dupAccount.name}
                      </Button>
                    </div>
                  </div>
                )}

                <div className="field">
                  <span className="field-label">Type</span>
                  <TypeChips
                    allTypes={allAccountTypes}
                    selected={companyTypes}
                    onToggle={(t) =>
                      setCompanyTypes((prev) =>
                        prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t],
                      )
                    }
                    onAddCustom={(t) =>
                      setCompanyTypes((prev) => (prev.includes(t) ? prev : [...prev, t]))
                    }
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

                {(isVendorAccount({ types: companyTypes }) || Boolean(vendorStanding)) && (
                  <Field label="Vendor standing">
                    <select
                      value={vendorStanding}
                      onChange={(e) => setVendorStanding(e.target.value as VendorStanding | '')}
                    >
                      <option value="">Standard</option>
                      {VENDOR_STANDINGS.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </Field>
                )}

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

                {paymentFieldsVisible ? (
                  <div className="space-y-3 rounded-lg border border-border bg-muted/25 p-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Payment &amp; Banking
                    </div>
                    <Field label="Preferred payment type">
                      <select
                        value={preferredPaymentMethod}
                        onChange={(e) => setPreferredPaymentMethod(e.target.value as PaymentMethod | '')}
                      >
                        <option value="">Not set</option>
                        {PAYMENT_METHODS.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    </Field>
                    <div className="field-row">
                      <Field label="Bank routing number">
                        <input
                          value={bankRoutingNumber}
                          onChange={(e) => setBankRoutingNumber(e.target.value)}
                          placeholder="9-digit routing #"
                          autoComplete="off"
                        />
                      </Field>
                      <Field label="Bank account number">
                        <input
                          value={bankAccountNumber}
                          onChange={(e) => setBankAccountNumber(e.target.value)}
                          placeholder="Account number"
                          autoComplete="off"
                        />
                      </Field>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="text-left text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
                    onClick={() => setShowPaymentFields(true)}
                  >
                    + Add payment &amp; banking details
                  </button>
                )}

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
              </div>
            )}
          </div>
        </div>

        <div className="shrink-0 space-y-2 border-t border-border bg-card px-5 py-3">
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" onClick={handleSave} disabled={!canSave}>
              {kind === 'person' ? 'Save person' : 'Save company'}
            </Button>
          </div>
          {cleanPresetEmail && (
            <p className="text-center text-xs text-muted-foreground">
              Internal teammate?{' '}
              <Link
                to="/settings?section=members"
                onClick={onClose}
                className="underline underline-offset-2 hover:text-foreground"
              >
                Manage in Settings → Team &amp; Members
              </Link>
            </p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
