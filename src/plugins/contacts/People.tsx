import { useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { Mail, MapPin, Pencil, Phone, Plus, StickyNote, Star, Building2, Wrench } from 'lucide-react';
import { Page, PageHeader } from '../../components/Layout';
import { JobLinkForm, MembershipForm, PersonForm } from '../../components/Forms';
import { PartyAvatar, PartyLink, RoleBadge } from '../../components/Party';
import { Empty, InfoLine, Row, Section } from '../../components/Detail';
import { Breadcrumb, SmartBack } from '../../navigation';
import { contactHref, jobHref } from '../../urls';
import { useSlot } from '../registry';
import { PartyDocuments } from './PartyDocuments';
import { useLookups, personName } from '../../lookups';
import type { JobLink, Membership, Person } from '../../data';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { StatusDot } from '../../components/Status';

export function PersonDetail({ person }: { person: Person }) {
  const L = useLookups();
  const party = L.party.get(person.id)!;
  const [editing, setEditing] = useState(false);
  const [membership, setMembership] = useState<Membership | 'new' | null>(null);
  const [jobLink, setJobLink] = useState<JobLink | 'new' | null>(null);
  const memberships = L.accountsOf.get(person.id) ?? [];
  const links = L.linksByParty.get(person.id) ?? [];
  const actions = useSlot('partyActions');
  const sections = useSlot('partySections');
  const fullName = personName(person);

  return (
    <div className="page scroll">
      <PageHeader
        crumb={
          <Breadcrumb
            items={[
              { label: 'Contacts', to: '/contacts' },
              { label: 'People', to: '/contacts?tab=people' },
              { label: fullName },
            ]}
          />
        }
        title={fullName}
        record={{ collection: 'people', id: person.id }}
        actions={
          <>
            <Button variant="outline" onClick={() => setJobLink('new')}><Wrench /> Add to job</Button>
            <Button variant="outline" onClick={() => setMembership('new')}><Building2 /> Add to company</Button>
            {actions.map(({ id, component: C }) => <C key={id} partyId={person.id} />)}
            <Button onClick={() => setEditing(true)}><Pencil /> Edit</Button>
          </>
        }
      />
      <div className="detail">
        <SmartBack fallback={{ to: '/contacts?tab=people', label: 'Contacts · People' }} className="mb-4" />
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-4">
            <Card className="items-center gap-3 px-5 py-6 text-center">
              <PartyAvatar party={party} size={64} />
              <div>
                <div className="text-lg font-semibold text-foreground">{fullName}</div>
                {person.isEmployee && <RoleBadge role="Employee" />}
                {person.isEmployee && person.employeeTitle && <span>{person.employeeTitle}</span>}
                {person.teamMemberId && <Link to="/settings?section=members" className="text-primary">Team profile</Link>}
                <div className="text-sm text-muted-foreground">
                  {memberships.length ? memberships.map((m) => [m.title, L.account.get(m.accountId)?.name].filter(Boolean).join(' at ')).join(' · ') : person.isEmployee ? null : 'Not part of any company'}
                </div>
              </div>
              {[...new Set(links.map((l) => l.role))].length > 0 && (
                <div className="flex flex-wrap justify-center gap-1.5">
                  {[...new Set(links.map((l) => l.role))].map((r) => <RoleBadge key={r} role={r} />)}
                </div>
              )}
            </Card>
            <Section title="Contact details">
              <InfoLine icon={Mail} empty="No email">{person.email && <a className="hover:text-primary" href={`mailto:${person.email}`}>{person.email}</a>}</InfoLine>
              <InfoLine icon={Phone} empty="No phone">{person.phone && <a className="hover:text-primary" href={`tel:${person.phone}`}>{person.phone}</a>}</InfoLine>
              <InfoLine icon={MapPin} empty="No address">{person.address}</InfoLine>
              {person.notes && <InfoLine icon={StickyNote} empty="">{<span className="whitespace-pre-wrap">{person.notes}</span>}</InfoLine>}
            </Section>
          </div>

          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4">
            <Section
              title="Companies"
              count={memberships.length}
              action={<Button size="sm" variant="ghost" onClick={() => setMembership('new')}><Plus /> Add</Button>}
            >
              {memberships.length === 0 && <Empty>Not linked to any company. Add them to a household, company or vendor.</Empty>}
              {memberships.map((m) => {
                const acct = L.account.get(m.accountId);
                return (
                  <Row key={m.id}>
                    <PartyLink id={m.accountId} size={28} />
                    <span className="truncate text-sm text-muted-foreground">{m.title}</span>
                    {m.primary && <Badge variant="secondary" className="gap-1"><Star className="size-3" /> Main contact</Badge>}
                    <span className="ml-auto hidden gap-1 sm:flex">{acct?.types.map((t) => <RoleBadge key={t} role={t} />)}</span>
                    <Button size="icon" variant="ghost" className="size-8 text-muted-foreground" aria-label="Edit" onClick={() => setMembership(m)}><Pencil /></Button>
                  </Row>
                );
              })}
            </Section>

            <Section title="Jobs" count={links.length} action={<Button size="sm" variant="ghost" onClick={() => setJobLink('new')}><Plus /> Add</Button>}>
              {links.length === 0 && <Empty>Not on any jobs yet.</Empty>}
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
            </Section>

            <div className={cn('grid grid-cols-[minmax(0,1fr)] gap-4', sections.length > 0 && 'md:grid-cols-[repeat(2,minmax(0,1fr))]')}>
              <PartyDocuments partyId={person.id} />
              {sections.map(({ id, component: C }) => <C key={id} partyId={person.id} />)}
            </div>
          </div>
        </div>
      </div>
      {editing && <PersonForm person={person} onClose={() => setEditing(false)} />}
      {membership && <MembershipForm personId={person.id} membership={membership === 'new' ? undefined : membership} onClose={() => setMembership(null)} />}
      {jobLink && <JobLinkForm partyId={person.id} link={jobLink === 'new' ? undefined : jobLink} onClose={() => setJobLink(null)} />}
    </div>
  );
}

/** Route /contacts/people/:id */
export function PersonPage() {
  const { id = '' } = useParams();
  const L = useLookups();
  const person = L.person.get(id);
  if (!person) {
    return (
      <Page title="Person not found" plain>
        <p className="muted">This person doesn't exist. They may have been deleted. <Link to="/contacts?tab=people" className="text-primary hover:underline">See all people</Link></p>
      </Page>
    );
  }
  return <PersonDetail key={person.id} person={person} />;
}

/** Redirects legacy /people (?id=… or ?new=1) to Contacts. */
export default function LegacyPeopleRedirect() {
  const [params] = useSearchParams();
  const id = params.get('id');
  if (id) return <Navigate to={contactHref('person', id)} replace />;
  const next = new URLSearchParams({ tab: 'people' });
  if (params.get('new')) next.set('new', 'person');
  return <Navigate to={`/contacts?${next.toString()}`} replace />;
}
