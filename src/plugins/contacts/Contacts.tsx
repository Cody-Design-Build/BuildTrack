import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Building2, Plus, User } from 'lucide-react';
import { PageHeader } from '../../components/Layout';
import { ContactSheet, type ContactKind } from '../../components/ContactSheet';
import { PartyLink, RoleBadge, VendorStandingBadge } from '../../components/Party';
import { Empty, SearchInput } from '../../components/Detail';
import { useStore } from '../../store';
import { useLookups, personName, partyHref } from '../../lookups';
import { isDoNotUseVendor, isPreferredVendor } from '../../contacts';
import { plural } from '../../model';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type ContactsTab = 'people' | 'companies';

export default function Contacts() {
  const { db } = useStore();
  const L = useLookups();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState<ContactKind | null>(null);

  const rawTab = params.get('tab');
  const tab: ContactsTab = rawTab === 'companies' ? 'companies' : 'people';
  const q = params.get('q') ?? '';
  const role = params.get('role') ?? 'all';
  const type = params.get('type') ?? 'all';
  const standing = params.get('standing') ?? 'all';

  useEffect(() => {
    const n = params.get('new');
    if (n === 'person' || n === 'company') {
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
      if (next !== 'companies') {
        p.delete('type');
        p.delete('standing');
      }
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
      return [personName(p), p.email, p.phone, p.isEmployee ? p.employeeTitle : null, orgs, p.isEmployee ? 'Employee' : ''].join(' ').toLowerCase().includes(needle);
    })
    .sort((a, b) => personName(a).localeCompare(personName(b)));

  // Companies data
  const counts = new Map<string, number>();
  for (const a of db.accounts) for (const t of a.types) counts.set(t, (counts.get(t) ?? 0) + 1);
  const typeTabs = [...counts.keys()].sort((a, b) => (counts.get(b)! - counts.get(a)!) || a.localeCompare(b)).slice(0, 5);
  const preferredCount = db.accounts.filter(isPreferredVendor).length;
  const doNotUseCount = db.accounts.filter(isDoNotUseVendor).length;
  const companies = db.accounts
    .filter((a) => type === 'all' || a.types.includes(type))
    .filter((a) => {
      if (standing === 'preferred') return isPreferredVendor(a);
      if (standing === 'do-not-use') return isDoNotUseVendor(a);
      return true;
    })
    .filter((a) => {
      if (!needle) return true;
      const members = (L.membersOf.get(a.id) ?? []).map((m) => L.party.get(m.personId)?.name).join(' ');
      return [a.name, a.email, a.phone, a.trade, a.vendorStanding ?? '', a.types.join(' '), members].join(' ').toLowerCase().includes(needle);
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const defaultCreateKind: ContactKind = tab === 'companies' ? 'company' : 'person';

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
            <>
              <Tabs value={type} onValueChange={(v) => setParam('type', v === 'all' ? '' : v)}>
                <TabsList>
                  <TabsTrigger value="all">All</TabsTrigger>
                  {typeTabs.map((t) => <TabsTrigger key={t} value={t}>{t}</TabsTrigger>)}
                </TabsList>
              </Tabs>
              {(preferredCount > 0 || doNotUseCount > 0 || standing !== 'all') && (
                <Tabs value={standing} onValueChange={(v) => setParam('standing', v === 'all' ? '' : v)}>
                  <TabsList>
                    <TabsTrigger value="all">Any standing</TabsTrigger>
                    <TabsTrigger value="preferred">
                      Preferred <span className="ml-1 text-xs text-muted-foreground tabular-nums">{preferredCount}</span>
                    </TabsTrigger>
                    <TabsTrigger value="do-not-use">
                      Do Not Use <span className="ml-1 text-xs text-muted-foreground tabular-nums">{doNotUseCount}</span>
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              )}
            </>
          )}

          <SearchInput
            value={q}
            onChange={(v) => setParam('q', v)}
            placeholder={
              tab === 'people'
                ? 'Search people, companies, titles'
                : 'Search companies, specialties, people'
            }
          />

          <div className="flex items-center gap-3 sm:ml-auto">
            <span className="text-sm text-muted-foreground">
              {tab === 'people'
                ? plural(people.length, 'person', 'people')
                : plural(companies.length, 'company', 'companies')}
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
                        <TableCell className="pl-5">
                          <div className="flex flex-wrap items-center gap-2">
                            <PartyLink id={p.id} size={28} />
                            {p.isEmployee && <RoleBadge role="Employee" />}
                            {p.isEmployee && p.employeeTitle && <span className="text-muted-foreground">{p.employeeTitle}</span>}
                          </div>
                        </TableCell>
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
          ) : (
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
                      <TableRow
                        key={a.id}
                        className={cn('cursor-pointer', isDoNotUseVendor(a) && 'bg-destructive/5')}
                        onClick={() => nav(partyHref('account', a.id))}
                      >
                        <TableCell className="pl-5">
                          <div className="flex flex-col">
                            <div className="flex flex-wrap items-center gap-2">
                              <PartyLink id={a.id} size={28} />
                              <VendorStandingBadge standing={a.vendorStanding} />
                            </div>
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
          )}
        </Card>
      </div>

      {creating && (
        <ContactSheet
          defaultKind={creating}
          presetCompanyTypes={creating === 'company' && type !== 'all' ? [type] : undefined}
          onClose={() => setCreating(null)}
          onSaved={(res) => {
            if (res.kind === 'person') setTab('people');
            else setTab('companies');
          }}
        />
      )}
    </div>
  );
}
