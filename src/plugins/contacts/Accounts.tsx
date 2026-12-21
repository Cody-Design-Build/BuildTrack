import { useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { BadgeCheck, Ban, Building2, CreditCard, FileCheck2, Landmark, Mail, MapPin, Pencil, Phone, Plus, ShieldCheck, StickyNote, Star, UserPlus, Wrench } from 'lucide-react';
import { Page, PageHeader } from '../../components/Layout';
import { AccountForm, JobForm, JobLinkForm, MembershipForm } from '../../components/Forms';
import { PartyAvatar, PartyLink, RoleBadge, VendorStandingBadge } from '../../components/Party';
import { Empty, InfoLine, Row, Section } from '../../components/Detail';
import { Breadcrumb, SmartBack } from '../../navigation';
import { contactHref, jobHref } from '../../urls';
import { useSlot } from '../registry';
import { PartyDocuments } from './PartyDocuments';
import { useStore } from '../../store';
import { useLookups, personName } from '../../lookups';
import { buildAccount, hasAccountComplianceData, isDoNotUseVendor, isVendorAccount, putAccount } from '../../contacts';
import { fmtDate } from '../../model';
import type { Account, JobLink, Membership, VendorStanding } from '../../data';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { StatusDot } from '../../components/Status';

function insuranceStatus(expiry: string | undefined): { label: string; tone: 'ok' | 'warn' | 'expired' } | null {
  if (!expiry) return null;
  const ms = Date.parse(`${expiry}T00:00:00`);
  if (Number.isNaN(ms)) return null;
  const days = Math.ceil((ms - Date.now()) / (24 * 60 * 60 * 1000));
  if (days < 0) return { label: 'Expired', tone: 'expired' };
  if (days <= 30) return { label: `Expiring in ${days}d`, tone: 'warn' };
  return { label: 'Active', tone: 'ok' };
}

function PaymentComplianceSection({ account, onEdit }: { account: Account; onEdit: () => void }) {
  const coi = insuranceStatus(account.insuranceExpiry);

  return (
    <Section
      title="Payment & Compliance"
      action={
        <Button size="sm" variant="ghost" onClick={onEdit}>
          <Pencil className="size-3.5" /> Edit
        </Button>
      }
    >
      <InfoLine icon={CreditCard} empty="Preferred payment type not set">
        {account.preferredPaymentMethod && (
          <span>
            <span className="text-muted-foreground">Preferred: </span>
            <span className="font-medium text-foreground">{account.preferredPaymentMethod}</span>
          </span>
        )}
      </InfoLine>
      {(account.bankRoutingNumber || account.bankAccountNumber) && (
        <InfoLine icon={Landmark} empty="">
          <div className="space-y-0.5 font-mono text-xs select-all">
            {account.bankRoutingNumber && (
              <div><span className="font-sans text-muted-foreground">Routing #: </span>{account.bankRoutingNumber}</div>
            )}
            {account.bankAccountNumber && (
              <div><span className="font-sans text-muted-foreground">Account #: </span>{account.bankAccountNumber}</div>
            )}
          </div>
        </InfoLine>
      )}
      <InfoLine icon={BadgeCheck} empty="No license # on file">
        {account.licenseNumber && <span className="font-mono text-xs">{account.licenseNumber}</span>}
      </InfoLine>
      <InfoLine icon={FileCheck2} empty="W-9 status not set">
        {typeof account.w9OnFile === 'boolean' && (
          <Badge variant={account.w9OnFile ? 'secondary' : 'outline'}>
            {account.w9OnFile ? 'W-9 on file' : 'W-9 missing'}
          </Badge>
        )}
      </InfoLine>
      <InfoLine icon={ShieldCheck} empty="No COI expiry set">
        {account.insuranceExpiry && (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span>COI {fmtDate(account.insuranceExpiry)}</span>
            {coi && (
              <Badge
                variant={coi.tone === 'expired' ? 'destructive' : 'secondary'}
                className={cn(
                  coi.tone === 'warn' && 'border-transparent bg-[var(--warning-soft)] text-[var(--warning-strong)]',
                  coi.tone === 'ok' && 'border-transparent bg-[var(--success-soft)] text-[var(--success-strong)]',
                )}
              >
                {coi.label}
              </Badge>
            )}
          </span>
        )}
      </InfoLine>
      {(account.taxId || account.taxIdType) && (
        <InfoLine icon={Building2} empty="">
          <span className="font-mono text-xs select-all">
            {account.taxIdType ? `${account.taxIdType}: ` : ''}
            {account.taxId || 'Not set'}
          </span>
        </InfoLine>
      )}
    </Section>
  );
}

export function CompanyDetail({ account }: { account: Account }) {
  const { update } = useStore();
  const L = useLookups();
  const party = L.party.get(account.id)!;
  const [editing, setEditing] = useState(false);
  const [membership, setMembership] = useState<Membership | 'new' | null>(null);
  const [jobLink, setJobLink] = useState<JobLink | 'new' | null>(null);
  const [newJob, setNewJob] = useState(false);
  const members = [...(L.membersOf.get(account.id) ?? [])].sort((a, b) => Number(b.primary) - Number(a.primary));
  const links = L.linksByParty.get(account.id) ?? [];
  // jobs its people are on without the company itself being linked, e.g. a vendor's estimator
  const linkedJobs = new Set(links.map((l) => l.jobId));
  const viaPeople = members.flatMap((m) => (L.linksByParty.get(m.personId) ?? []).filter((l) => !linkedJobs.has(l.jobId)));
  const actions = useSlot('partyActions');
  const partySections = useSlot('partySections');
  const sections = useSlot('accountSections');
  const showStanding = isVendorAccount(account) || Boolean(account.vendorStanding);
  const setStanding = (next: VendorStanding | '') => {
    if ((account.vendorStanding ?? '') === next) return;
    update((d) =>
      putAccount(
        d,
        buildAccount(d, { name: account.name, types: account.types, vendorStanding: next }, account),
      ),
    );
  };

  return (
    <div className="page scroll">
      <PageHeader
        crumb={
          <Breadcrumb
            items={[
              { label: 'Contacts', to: '/contacts' },
              { label: 'Companies', to: '/contacts?tab=companies' },
              { label: account.name },
            ]}
          />
        }
        title={account.name}
        record={{ collection: 'accounts', id: account.id }}
        actions={
          <>
            <Button variant="outline" onClick={() => setMembership('new')}><UserPlus /> Add person</Button>
            <Button variant="outline" onClick={() => setJobLink('new')}><Wrench /> Add to job</Button>
            {account.types.includes('Customer') && <Button variant="outline" onClick={() => setNewJob(true)}><Plus /> New job</Button>}
            {actions.map(({ id, component: C }) => <C key={id} partyId={account.id} />)}
            <Button onClick={() => setEditing(true)}><Pencil /> Edit</Button>
          </>
        }
      />
      <div className="detail">
        <SmartBack fallback={{ to: '/contacts?tab=companies', label: 'Contacts · Companies' }} className="mb-4" />
        {isDoNotUseVendor(account) && (
          <div
            role="status"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm"
          >
            <div className="flex items-start gap-2.5">
              <Ban className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div>
                <div className="font-semibold text-destructive">Do Not Use</div>
                <p className="text-xs text-muted-foreground">
                  This vendor is on your Do Not Use list — blocked from bid invites and hidden from active vendor pickers.
                </p>
              </div>
            </div>
            <Button size="sm" variant="outline" onClick={() => setStanding('')}>
              Remove from Do Not Use
            </Button>
          </div>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-4">
            <Card className="items-center gap-3 px-5 py-6 text-center">
              <PartyAvatar party={party} size={64} />
              <div>
                <div className="text-lg font-semibold text-foreground">{account.name}</div>
                {account.trade && <div className="text-sm text-muted-foreground">{account.trade}</div>}
              </div>
              <div className="flex flex-wrap justify-center gap-1.5">
                {account.types.length === 0 && <span className="text-sm text-muted-foreground">No type set</span>}
                {account.types.map((t) => <RoleBadge key={t} role={t} />)}
                <VendorStandingBadge standing={account.vendorStanding} />
              </div>
              {showStanding && (
                <div className="mt-1 w-full border-t border-border pt-3">
                  <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    Vendor standing
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-md border border-border bg-muted/40 p-1" role="group" aria-label="Vendor standing">
                    {(
                      [
                        { value: '', label: 'Standard' },
                        { value: 'Preferred', label: 'Preferred' },
                        { value: 'Do Not Use', label: 'Do Not Use' },
                      ] as const
                    ).map((opt) => {
                      const active = (account.vendorStanding ?? '') === opt.value;
                      return (
                        <button
                          key={opt.label}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setStanding(opt.value)}
                          className={cn(
                            'rounded px-2 py-1 text-xs font-medium transition-colors',
                            active && opt.value === 'Do Not Use'
                              ? 'bg-destructive text-destructive-foreground shadow-xs'
                              : active && opt.value === 'Preferred'
                                ? 'bg-[var(--warning-soft)] text-[var(--warning-strong)] shadow-xs'
                                : active
                                  ? 'bg-background text-foreground shadow-xs'
                                  : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </Card>
            <Section title="Details">
              <InfoLine icon={Phone} empty="No phone">{account.phone && <a className="hover:text-primary" href={`tel:${account.phone}`}>{account.phone}</a>}</InfoLine>
              <InfoLine icon={Mail} empty="No email">{account.email && <a className="hover:text-primary" href={`mailto:${account.email}`}>{account.email}</a>}</InfoLine>
              <InfoLine icon={MapPin} empty="No address">{account.address}</InfoLine>
              {account.notes && <InfoLine icon={StickyNote} empty="">{<span className="whitespace-pre-wrap">{account.notes}</span>}</InfoLine>}
            </Section>
            {(isVendorAccount(account) || hasAccountComplianceData(account)) && (
              <PaymentComplianceSection account={account} onEdit={() => setEditing(true)} />
            )}
          </div>

          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4">
            <Section title="People" count={members.length} action={<Button size="sm" variant="ghost" onClick={() => setMembership('new')}><Plus /> Add</Button>}>
              {members.length === 0 && <Empty>Nobody linked yet.</Empty>}
              {members.map((m) => {
                const p = L.person.get(m.personId);
                if (!p) return null;
                const elsewhere = (L.accountsOf.get(p.id) ?? []).filter((x) => x.accountId !== account.id);
                return (
                  <Row key={m.id}>
                    <PartyLink id={p.id} size={28} />
                    {m.primary && <Badge variant="secondary" className="gap-1"><Star className="size-3" /> Main</Badge>}
                    <span className="min-w-0 truncate text-sm text-muted-foreground">
                      {[m.title, p.email || p.phone].filter(Boolean).join(' · ')}
                      {elsewhere.length > 0 && <> · also at {elsewhere.map((x) => L.account.get(x.accountId)?.name).join(', ')}</>}
                    </span>
                    <Button size="icon" variant="ghost" className="ml-auto size-8 shrink-0 text-muted-foreground" aria-label={`Edit ${personName(p)}'s role`} onClick={() => setMembership(m)}><Pencil /></Button>
                  </Row>
                );
              })}
            </Section>

            <Section title="Jobs" count={links.length} action={<Button size="sm" variant="ghost" onClick={() => setJobLink('new')}><Plus /> Add</Button>}>
              {links.length === 0 && viaPeople.length === 0 && <Empty>Not on any jobs yet.</Empty>}
              {links.map((l) => {
                const job = L.job.get(l.jobId);
                if (!job) return null;
                return (
                  <Row key={l.id}>
                    <StatusDot status={job.status} />
                    <Link to={jobHref(job.id)} className="min-w-0 truncate text-sm font-medium text-foreground hover:text-primary">{job.name}</Link>
                    <span className="hidden truncate text-sm text-muted-foreground sm:inline">{job.status}</span>
                    <RoleBadge role={l.role} className="ml-auto" />
                    <Button size="icon" variant="ghost" className="size-8 text-muted-foreground" aria-label="Edit role" onClick={() => setJobLink(l)}><Pencil /></Button>
                  </Row>
                );
              })}
              {viaPeople.length > 0 && (
                <>
                  <div className="px-3 pb-1 pt-3 text-xs font-medium text-muted-foreground">Through its people</div>
                  {viaPeople.map((l) => {
                    const job = L.job.get(l.jobId);
                    if (!job) return null;
                    return (
                      <Row key={l.id}>
                        <StatusDot status={job.status} />
                        <Link to={jobHref(job.id)} className="min-w-0 truncate text-sm text-foreground hover:text-primary">{job.name}</Link>
                        <span className="ml-auto truncate text-xs text-muted-foreground">{L.party.get(l.partyId)?.name} · {l.role}</span>
                      </Row>
                    );
                  })}
                </>
              )}
            </Section>

            <div className={cn('grid grid-cols-[minmax(0,1fr)] gap-4', partySections.length > 0 && 'md:grid-cols-[repeat(2,minmax(0,1fr))]')}>
              <PartyDocuments partyId={account.id} />
              {partySections.map(({ id, component: C }) => <C key={id} partyId={account.id} />)}
            </div>

            {sections.map(({ id, component: C }) => <C key={id} account={account} />)}
          </div>
        </div>
      </div>
      {editing && <AccountForm account={account} onClose={() => setEditing(false)} />}
      {membership && <MembershipForm accountId={account.id} membership={membership === 'new' ? undefined : membership} onClose={() => setMembership(null)} />}
      {jobLink && <JobLinkForm partyId={account.id} link={jobLink === 'new' ? undefined : jobLink} onClose={() => setJobLink(null)} />}
      {newJob && <JobForm presetCustomerId={account.id} onClose={() => setNewJob(false)} />}
    </div>
  );
}

/** Route /contacts/companies/:id */
export function CompanyPage() {
  const { id = '' } = useParams();
  const L = useLookups();
  const account = L.account.get(id);
  if (!account) {
    return (
      <Page title="Company not found" plain>
        <p className="muted">This company doesn't exist. It may have been deleted. <Link to="/contacts?tab=companies" className="text-primary hover:underline">See all companies</Link></p>
      </Page>
    );
  }
  return <CompanyDetail key={account.id} account={account} />;
}

/** Redirects legacy /accounts (?id=…, ?type=…, ?new=1) to Contacts. */
export default function LegacyAccountsRedirect() {
  const [params] = useSearchParams();
  const id = params.get('id');
  if (id) return <Navigate to={contactHref('account', id)} replace />;
  const next = new URLSearchParams({ tab: 'companies' });
  const type = params.get('type');
  if (type) next.set('type', type);
  if (params.get('new')) next.set('new', 'company');
  return <Navigate to={`/contacts?${next.toString()}`} replace />;
}
