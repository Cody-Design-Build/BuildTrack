-- Stage company business roles independently of membership and existing record policies.
create schema permissions;
revoke all on schema permissions from public, anon, authenticated, service_role;

create table permissions.actions (
  resource text not null,
  action text not null,
  primary key (resource, action)
);

-- Register capabilities explicitly. A catalog entry never grants access.
insert into permissions.actions
select resource, 'read' from unnest(array[
  'jobs','jobLinks','accounts','people','memberships','team','budgets','budgetLines',
  'costCodes','bids','bidPackages','selections','orders','expenses','bills','invoices',
  'payments','projects','projectLinks','tasks','scheduleEntries','notes','abouts',
  'activity','links','packages','packageParts','libraryFiles','documentBundles',
  'bundleFiles','preferences','backupCheckpoints','crew.hours','crew.rates',
  'files','history','surface.views','banking.accounts','banking.transactions'
]) resource;

insert into permissions.actions values
  ('jobs','create'), ('jobs','update'), ('tasks','create'), ('tasks','update'),
  ('budgets','edit_draft'), ('budgets','approve'), ('bills','edit_draft'),
  ('invoices','edit_draft'), ('invoices','issue'), ('invoices','send'),
  ('payments','record'), ('surface.views','publish'), ('files','export');

create table permissions.roles (
  company_id uuid references public.companies on delete cascade,
  id uuid default gen_random_uuid(),
  name text not null check (name = btrim(name) and length(name) between 1 and 100),
  primary key (company_id, id)
);
create unique index role_names on permissions.roles(company_id, lower(name));

create table permissions.assignments (
  company_id uuid,
  role_id uuid,
  user_id uuid,
  primary key (company_id, role_id, user_id),
  foreign key (company_id, role_id) references permissions.roles on delete cascade,
  foreign key (company_id, user_id) references public.company_members on delete cascade
);
create index member_roles on permissions.assignments(company_id, user_id);

-- Enum order defines precedence when grants overlap. The strictest mode wins.
create type permissions.agent_mode as enum ('disabled', 'review', 'automatic');
create table permissions.grants (
  company_id uuid,
  role_id uuid,
  resource text,
  action text,
  agent permissions.agent_mode not null default 'disabled',
  primary key (company_id, role_id, resource, action),
  foreign key (company_id, role_id) references permissions.roles on delete cascade,
  foreign key (resource, action) references permissions.actions
);

create table permissions.audit (
  seq bigint generated always as identity primary key,
  company_id uuid not null,
  changed_at timestamptz not null default clock_timestamp(),
  actor uuid,
  login name not null,
  entity text not null,
  operation text not null,
  previous jsonb,
  replacement jsonb
);

create function permissions.log_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into permissions.audit(company_id, actor, login, entity, operation, previous, replacement)
  values (coalesce(new.company_id, old.company_id), auth.uid(), session_user,
          tg_table_name, tg_op, to_jsonb(old), to_jsonb(new));
  return null;
end;
$$;
create trigger audit_roles after insert or update or delete on permissions.roles
  for each row execute function permissions.log_change();
create trigger audit_assignments after insert or update or delete on permissions.assignments
  for each row execute function permissions.log_change();
create trigger audit_grants after insert or update or delete on permissions.grants
  for each row execute function permissions.log_change();

revoke all on all tables in schema permissions from public, anon, authenticated, service_role;
revoke all on function permissions.log_change() from public, anon, authenticated, service_role;

-- Self lookup only. Callers still need domain, scope, session and provider checks.
create function public.business_access(company uuid, resource text, action text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('allowed', count(*) > 0, 'agent', coalesce(min(g.agent), 'disabled'))
  from permissions.assignments a
  join permissions.grants g using (company_id, role_id)
  where a.company_id = $1 and a.user_id = auth.uid()
    and g.resource = $2 and g.action = $3
$$;
revoke all on function public.business_access(uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.business_access(uuid,text,text) to authenticated;
