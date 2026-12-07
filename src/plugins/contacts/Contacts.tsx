import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Building2, Pencil, Plus, User, Users } from 'lucide-react';
import { Avatar, PageHeader } from '../../components/Layout';
import { ContactCreatorModal, type ContactCreatorKind } from '../../components/ContactCreatorModal';
import { PartyLink, RoleBadge } from '../../components/Party';
import { Empty, SearchInput } from '../../components/Detail';
import { cloud } from '../../cloud';
import type { TeamMember } from '../../data';
import { useStore } from '../../store';
import { useLookups, personName, partyHref } from '../../lookups';
import { plural } from '../../model';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type ContactsTab = 'people' | 'companies' | 'team';

export default function Contacts() {
  const { db } = useStore();
  const L = useLookups();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState<ContactCreatorKind | null>(null);
  const [editingTeamMember, setEditingTeamMember] = useState<TeamMember | null>(null);

  const rawTab = params.get('tab');
  const tab: ContactsTab =
    rawTab === 'companies' ? 'companies' : rawTab === 'team' ? 'team' : 'people';
  const q = params.get('q') ?? '';
  const role = params.get('role') ?? 'all';
  const type = params.get('type') ?? 'all';

  useEffect(() => {
    const n = params.get('new');
    if (n === 'person' || n === 'company' || n === 'team') {
      setCreating(n);
      setParams((p) => {
        p.delete('new');
        return p;
      }, { replace: true });
    }
  }, [params, setParams]);

  const setParam = (key: string, value: string) => {
    setParams((p) => {
      if (value) p.set(key, value);
      else p.delete(key);
      return p;
    }, { replace: true });
  };

  const setTab = (next: ContactsTab) => {
    setParams((p) => {
      p.set('tab', next);
      if (next !== 'people') p.delete('role');
      if (next !== 'companies') p.delete('type');
      return p;
    }, { replace: true });
  };

  const needle = q.trim().toLowerCase();

  // People data
  const rolesInUse = [...new Set(db.jobLinks.filter((l) => L.person.has(l.partyId)).map((l) => l.role))];
  const roleTabs = ['Customer', ...rolesInUse.filter((r) => r !== 'Customer')].slice(0, 4);
  const people = db.people
    .filter((p) => role === 'all' || (L.linksByParty.get(p.id) ?? []).some((l) => l.role === role))
    .filter((p) => {
      if (!needle) return true;
      const orgs = (L.accountsOf.get(p.id) ?? []).map((m) => `${L.account.get(m.accountId)?.name} ${m.title}`).join(' ');
      return [personName(p), p.email, p.phone, orgs].join(' ').toLowerCase().includes(needle);
    })
    .sort((a, b) => personName(a).localeCompare(personName(b)));

  // Companies data
  const counts = new Map<string, number>();
  for (const a of db.accounts) for (const t of a.types) counts.set(t, (counts.get(t) ?? 0) + 1);
  const typeTabs = [...counts.keys()].sort((a, b) => (counts.get(b)! - counts.get(a)!) || a.localeCompare(b)).slice(0, 5);
  const companies = db.accounts
    .filter((a) => type === 'all' || a.types.includes(type))
    .filter((a) => {
      if (!needle) return true;
      const members = (L.membersOf.get(a.id) ?? []).map((m) => L.party.get(m.personId)?.name).join(' ');
      return [a.name, a.email, a.phone, a.trade, a.types.join(' '), members].join(' ').toLowerCase().includes(needle);
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  // Team data
  const teamMembers = db.team
    .filter((m) => {
      if (!needle) return true;
      return [m.name, m.title, m.email, m.phone].join(' ').toLowerCase().includes(needle);
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const defaultCreateKind: ContactCreatorKind =
    tab === 'companies' ? 'company' : tab === 'team' ? 'team' : 'person';

  return (
    <div className="page scroll">
      <PageHeader
        title="Contacts"
        actions={
          <Button onClick={() => setCreating(defaultCreateKind)}>
            <Plus /> New contact
          </Button>
        }
      />

      <div className="flex flex-col gap-3 px-4 pb-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={tab} onValueChange={(v) => setTab(v as ContactsTab)}>
            <TabsList>
              <TabsTrigger value="people">
                <User className="size-3.5" /> People <span className="ml-1 text-xs text-muted-foreground tabular-nums">{db.people.length}</span>
              </TabsTrigger>
              <TabsTrigger value="companies">
                <Building2 className="size-3.5" /> Companies <span className="ml-1 text-xs text-muted-foreground tabular-nums">{db.accounts.length}</span>
              </TabsTrigger>
              <TabsTrigger value="team">
                <Users className="size-3.5" /> Team <span className="ml-1 text-xs text-muted-foreground tabular-nums">{db.team.length}</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {tab === 'people' && (
            <Tabs value={role} onValueChange={(v) => setParam('role', v === 'all' ? '' : v)}>
              <TabsList>
                <TabsTrigger value="all">Everyone</TabsTrigger>
                {roleTabs.map((t) => <TabsTrigger key={t} value={t}>{t === 'Customer' ? 'Customers' : t}</TabsTrigger>)}
              </TabsList>
            </Tabs>
          )}

          {tab === 'companies' && (
            <Tabs value={type} onValueChange={(v) => setParam('type', v === 'all' ? '' : v)}>
              <TabsList>
                <TabsTrigger value="all">All</TabsTrigger>
                {typeTabs.map((t) => <TabsTrigger key={t} value={t}>{t}</TabsTrigger>)}
              </TabsList>
            </Tabs>
          )}

          <SearchInput
            value={q}
            onChange={(v) => setParam('q', v)}
            placeholder={
              tab === 'people'
                ? 'Search people, companies, titles'
                : tab === 'companies'
                  ? 'Search companies, specialties, people'
                  : 'Search team members, titles, emails'
            }
          />

          <div className="flex items-center gap-3 sm:ml-auto">
            {tab === 'team' && cloud && (
              <Button asChild variant="outline" size="sm">
                <Link to="/settings?section=members">
                  Invite &amp; manage logins <ArrowRight className="size-3.5" />
                </Link>
              </Button>
            )}
            <span className="text-sm text-muted-foreground">
              {tab === 'people'
                ? plural(people.length, 'person', 'people')
                : tab === 'companies'
                  ? plural(companies.length, 'company', 'companies')
                  : plural(teamMembers.length, 'team member')}
            </span>
          </div>
        </div>
      </div>

      <div className="px-4 pb-6 sm:px-6">
        <Card className="overflow-hidden py-0">
          {tab === 'people' ? (
            <>
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-5">Name</TableHead>
                    <TableHead>Companies</TableHead>
                    <TableHead className="hidden md:table-cell">Job roles</TableHead>
                    <TableHead className="hidden lg:table-cell">Email</TableHead>
                    <TableHead className="hidden lg:table-cell pr-5">Phone</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {people.map((p) => {
                    const ms = L.accountsOf.get(p.id) ?? [];
                    const roles = [...new Set((L.linksByParty.get(p.id) ?? []).map((l) => l.role))];
                    const jobs = new Set((L.linksByParty.get(p.id) ?? []).map((l) => l.jobId)).size;
                    return (
                      <TableRow key={p.id} className="cursor-pointer" onClick={() => nav(partyHref('person', p.id))}>
                        <TableCell className="pl-5"><PartyLink id={p.id} size={28} /></TableCell>
                        <TableCell className="max-w-72">
                          <div className="flex flex-col gap-0.5">
                            {ms.length === 0 && <span className="text-muted-foreground">—</span>}
                            {ms.map((m) => (
                              <span key={m.id} className="truncate text-sm">
                                <span className="text-foreground">{L.account.get(m.accountId)?.name}</span>
                                {m.title && <span className="text-muted-foreground"> · {m.title}</span>}
                              </span>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="hidden md:table-cell">
                          <div className="flex flex-wrap items-center gap-1">
                            {roles.map((r) => <RoleBadge key={r} role={r} />)}
                            {jobs > 0 && <span className="text-xs text-muted-foreground">{plural(jobs, 'job')}</span>}
                          </div>
                        </TableCell>
                        <TableCell className="hidden max-w-56 truncate text-muted-foreground lg:table-cell">{p.email}</TableCell>
                        <TableCell className="hidden pr-5 text-muted-foreground lg:table-cell">{p.phone}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {people.length === 0 && <Empty>No people found</Empty>}
            </>
          ) : tab === 'companies' ? (
            <>
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-5">Company</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="hidden md:table-cell">Main contact</TableHead>
                    <TableHead className="hidden text-right md:table-cell">People</TableHead>
                    <TableHead className="hidden text-right md:table-cell">Jobs</TableHead>
                    <TableHead className="hidden lg:table-cell pr-5">Phone</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {companies.map((a) => {
                    const ms = L.membersOf.get(a.id) ?? [];
                    const main = ms.find((m) => m.primary) ?? ms[0];
                    const jobs = new Set((L.linksByParty.get(a.id) ?? []).map((l) => l.jobId)).size;
                    return (
                      <TableRow key={a.id} className="cursor-pointer" onClick={() => nav(partyHref('account', a.id))}>
                        <TableCell className="pl-5">
                          <div className="flex flex-col">
                            <PartyLink id={a.id} size={28} />
                            {a.trade && <span className="pl-9 text-xs text-muted-foreground">{a.trade}</span>}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">{a.types.map((t) => <RoleBadge key={t} role={t} />)}</div>
                        </TableCell>
                        <TableCell className="hidden md:table-cell">{main ? <PartyLink id={main.personId} size={22} className="font-normal" /> : <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="hidden text-right tabular-nums md:table-cell">{ms.length}</TableCell>
                        <TableCell className="hidden text-right tabular-nums md:table-cell">{jobs}</TableCell>
                        <TableCell className="hidden pr-5 text-muted-foreground lg:table-cell">{a.phone}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {companies.length === 0 && <Empty>No companies found</Empty>}
            </>
          ) : (
            <>
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-5">Name</TableHead>
                    <TableHead className="hidden sm:table-cell">Title</TableHead>
                    <TableHead className="hidden md:table-cell">Email</TableHead>
                    <TableHead className="hidden lg:table-cell">Phone</TableHead>
                    <TableHead className="pr-5 text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {teamMembers.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell className="pl-5">
                        <div className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground">
                          <Avatar text={m.initials} color={m.color} size={28} />
                          <span className="truncate">{m.name}</span>
                        </div>
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground sm:table-cell">
                        {m.title || '—'}
                      </TableCell>
                      <TableCell className="hidden max-w-64 truncate text-muted-foreground md:table-cell">
                        {m.email || '—'}
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground lg:table-cell">
                        {m.phone || '—'}
                      </TableCell>
                      <TableCell className="pr-5 text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setEditingTeamMember(m)}
                        >
                          <Pencil className="size-3.5" /> Edit
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {teamMembers.length === 0 && <Empty>No team members found</Empty>}
            </>
          )}
        </Card>
      </div>

      {creating && (
        <ContactCreatorModal
          defaultKind={creating}
          presetCompanyTypes={creating === 'company' && type !== 'all' ? [type] : undefined}
          onClose={() => setCreating(null)}
          onCreated={(res) => {
            if (res.kind === 'person') setTab('people');
            else if (res.kind === 'account') setTab('companies');
            else setTab('team');
          }}
        />
      )}

      {editingTeamMember && (
        <ContactCreatorModal
          editingTeamMember={editingTeamMember}
          onClose={() => setEditingTeamMember(null)}
        />
      )}
    </div>
  );
}
